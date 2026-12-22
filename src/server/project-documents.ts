import {
  constants,
  closeSync,
  fchmodSync,
  fstatSync,
  fsyncSync,
  linkSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  realpathSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, join, posix, relative } from "node:path";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { projectDocumentFileKind } from "../shared/project-files.js";
import type {
  ProjectDocumentFolders,
  ProjectDocumentKind,
  ProjectDocumentRef,
  ProjectFolderKind,
  ProjectTree,
} from "../shared/project-files.js";
import {
  createEntryPath,
  caseInsensitiveAt,
  explorerPath,
  projectWorkPath,
} from "./project-files.js";
import { assertProjectGitIdle } from "./project-git.js";
import { hash, problem, type ProjectStore } from "./project-store.js";
import type { EditorDocument } from "../shared/agents.js";
import type { WorkspaceOperations } from "./workspace-operations.js";

const defaults: ProjectDocumentFolders = {
  query: "queries",
  board: "boards",
  presentation: "presentations",
  notebook: "notebooks",
};
const folder = z.string().trim().min(1).max(4096);
const folderSchema = z
  .object({
    query: folder,
    board: folder,
    presentation: folder,
    notebook: folder,
  })
  .strict();
const suffixes = {
  query: ".sql",
  board: ".board.json",
  presentation: ".presentation.json",
};
const contains = (parent: string, child: string) =>
  child === parent || child.startsWith(parent + "/");
const parent = (path: string) =>
  path.includes("/") ? posix.dirname(path) : "";
const changed = (path: string) =>
  problem(
    409,
    `Файл изменился на диске: ${path}. Откройте актуальную версию документа.`,
    "PROJECT_DOCUMENT_CONFLICT",
  );

interface Binding extends ProjectDocumentRef {
  path: string;
  title: string;
  checksum: string | null;
  previous_path: string | null;
  raw_text: string | null;
  source_hash: string | null;
  pending: number;
}
interface Content {
  kind: ProjectDocumentKind;
  name: string;
  content: string;
}

export class ProjectDocuments {
  private importing = new Set<string>();
  private staged = new WeakMap<object, Set<string>>();
  constructor(
    private store: ProjectStore,
    private operations: WorkspaceOperations,
  ) {}

  private get db() {
    return this.store.db;
  }
  private get context() {
    return this.store.context;
  }

  folders(): ProjectDocumentFolders {
    const row = this.db.query(
      "SELECT value FROM app_settings WHERE key='project-document-folders'",
    ).rows[0];
    return row ? folderSchema.parse(JSON.parse(row.value)) : { ...defaults };
  }

  private canonicalDirectory(path: string) {
    return relative(
      realpathSync.native(this.context.projectRoot),
      realpathSync.native(explorerPath(this.context, path, true)),
    );
  }
  private directory(path: string) {
    let directory = "";
    if (!path) return "";
    for (const name of path.split("/")) {
      const entry = createEntryPath(this.context, { directory, name }, true);
      if (!lstatSync(entry.absolute, { throwIfNoEntry: false }))
        mkdirSync(entry.absolute, { mode: 0o700 });
      explorerPath(this.context, entry.path, true);
      directory = entry.path;
    }
    return this.canonicalDirectory(directory);
  }

  ensureFolders() {
    const folders = this.folders();
    let notebookMount: string | undefined;
    for (const directory of new Set(Object.values(folders))) {
      try {
        const path = this.directory(directory);
        if (directory === folders.notebook) notebookMount = path;
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code;
        // A missing or replaced mount does not prevent browsing the rest of the project.
        if (directory !== folders.notebook ||
          !["INVALID_FILE_PATH", "ENOENT", "ENOTDIR", "EACCES", "EPERM"].includes(code ?? ""))
          throw error;
      }
    }
    return notebookMount;
  }

  private chooseDefaultFolders() {
    if (
      this.db.query(
        "SELECT 1 FROM app_settings WHERE key='project-document-folders'",
      ).rowCount
    )
      return;
    try {
      explorerPath(this.context, "", true);
    } catch {
      return;
    }
    const folders = { ...defaults };
    for (const kind of Object.keys(defaults) as ProjectFolderKind[]) {
      folders[kind] = this.availableDirectory("", defaults[kind], false);
    }
    if (
      Object.keys(defaults).some(
        (kind) =>
          folders[kind as ProjectFolderKind] !==
          defaults[kind as ProjectFolderKind],
      )
    )
      this.storeFolders(folders);
  }

  defaultQueryName() {
    const directory = this.directory(this.folders().query);
    for (let n = 1; ; n++) {
      const name = `query_${n}.sql`;
      const target = createEntryPath(this.context, { directory, name });
      if (!this.lookup(target.path) && !lstatSync(target.absolute, { throwIfNoEntry: false }))
        return name;
    }
  }

  updateQueryEditor(current: EditorDocument, next: Omit<EditorDocument, "id" | "revision" | "updatedAt">) {
    return this.operations.updateQueryFromEditor(current, next);
  }

  queryPath(id: string) {
    return this.db.query("SELECT path FROM project_documents WHERE id=?1 AND kind='query'", [id]).rows[0]?.path as string | undefined;
  }

  documentPath(id: string): string | undefined {
    return this.db.query("SELECT path FROM project_documents WHERE id=?1", [id])
      .rows[0]?.path;
  }

  private paths(): Pick<Binding, "id" | "kind" | "path" | "pending">[] {
    return this.db.query("SELECT id,kind,path,pending FROM project_documents").rows;
  }
  private binding(id: string): Binding | undefined {
    return this.db.query("SELECT * FROM project_documents WHERE id=?1", [id])
      .rows[0] as Binding | undefined;
  }
  lookup(path: string): ProjectDocumentRef | null {
    const row = this.db.query(
      "SELECT id,kind FROM project_documents WHERE path=?1",
      [path],
    ).rows[0];
    return (row as ProjectDocumentRef | undefined) ?? null;
  }

  open(path: string): ProjectDocumentRef | null {
    path = projectWorkPath(this.context, path);
    const known = this.lookup(path);
    if (known) {
      this.refresh(known.id);
      return known;
    }
    const kind = projectDocumentFileKind(path);
    if (!kind) return null;
    const source = this.read(path);
    if (!source) throw problem(404, "Файл документа не найден");
    const id = randomUUID();
    let document: unknown;
    try {
      document = JSON.parse(source.text);
    } catch {
      throw problem(
        400,
        `Файл «${path}» должен содержать JSON`,
        "INVALID_PROJECT_DOCUMENT",
      );
    }
    const name =
      basename(path).slice(0, -suffixes[kind].length).trim().slice(0, 200) ||
      (kind === "board" ? "Доска" : "Презентация");
    return this.store.atomic(() => {
      // Assign the new entity directly to the chosen file. Validation of the
      // complete graph, image assets and saved results runs before commit.
      this.db.query(
        "INSERT INTO project_documents(id,kind,title,path,checksum) VALUES(?1,?2,?3,?4,?5)",
        [id, kind, name, path, source.checksum],
      );
      this.store.work.importDocument(() => this.operations.createBoard({ kind, document, name }, id));
      this.rememberSource(id, source.text);
      this.db.query(
        "UPDATE project_documents SET pending=0,previous_path=NULL WHERE id=?1",
        [id],
      );
      return { id, kind };
    });
  }

  search(result: { files: string[]; truncated: boolean }, query: string) {
    const documents: Record<string, ProjectDocumentRef> = Object.create(null);
    const needle = query.trim().toLocaleLowerCase();
    const files = new Set(result.files);
    if (needle) {
      const rows = this.db.query(
        `SELECT d.path,q.name,q.source FROM queries q JOIN project_documents d ON d.id=q.id`,
      ).rows;
      for (const row of rows) {
        if (
          row.name.toLocaleLowerCase().includes(needle) ||
          row.source.sql.toLocaleLowerCase().includes(needle)
        ) {
          if (files.size < 40) files.add(row.path);
          else if (!files.has(row.path)) result.truncated = true;
        }
      }
    }
    for (const path of files) {
      const ref = this.lookup(path);
      if (ref) documents[path] = ref;
    }
    return {
      files: [...files],
      truncated: result.truncated,
      ...(Object.keys(documents).length ? { documents } : {}),
    };
  }

  describe(tree: ProjectTree) {
    const refs = new Map(
      this.db
        .query("SELECT id,kind,path FROM project_documents")
        .rows.map((row) => [row.path, { id: row.id, kind: row.kind }]),
    );
    const folders = this.folders();
    const paths = Object.entries(folders) as [
      ProjectFolderKind,
      string,
    ][];
    const managedFolders = [folders.query, folders.board, folders.presentation];
    if (tree.notebookFolder && managedFolders.includes(tree.notebookFolder))
      tree.notebookFolderShared = true;
    const managedBranches = new Set<string>();
    if (contains(folders.notebook, tree.path)) {
      const prefix = tree.path + "/";
      for (const path of [...refs.keys(), ...managedFolders]) {
        if (!path.startsWith(prefix)) continue;
        const end = path.indexOf("/", prefix.length);
        if (end !== -1) managedBranches.add(path.slice(0, end));
      }
    }
    for (const entry of tree.entries) {
      if (entry.kind === "directory") {
        const kinds = paths
          .filter(([, path]) => path === entry.path)
          .map(([kind]) => kind);
        if (kinds.length) entry.folderKinds = kinds;
        if (managedBranches.has(entry.path)) entry.containsManagedDocuments = true;
      } else {
        const doc = refs.get(entry.path);
        if (doc) entry.document = doc;
      }
    }
    return tree;
  }

  private content(id: string): Content | undefined {
    const q = this.db.query("SELECT name,source FROM queries WHERE id=?1", [id])
      .rows[0];
    if (q) return { kind: "query", name: q.name, content: q.source.sql };
    const board = this.db.query(
      "SELECT name,document FROM boards WHERE id=?1",
      [id],
    ).rows[0];
    if (board)
      return {
        kind: board.document.kind === "presentation" ? "presentation" : "board",
        name: board.name,
        content: JSON.stringify(board.document, null, 2) + "\n",
      };
  }
  private rememberSource(id: string, text: string) {
    const canonical = this.content(id)!.content;
    this.db.query(
      "UPDATE project_documents SET raw_text=?2,source_hash=?3 WHERE id=?1",
      [
        id,
        text === canonical ? null : text,
        text === canonical ? null : hash(canonical),
      ],
    );
  }
  private projected(row: Binding, doc: Content) {
    return row.raw_text !== null && row.source_hash === hash(doc.content)
      ? row.raw_text
      : doc.content;
  }

  private entry(path: string) {
    return createEntryPath(this.context, {
      directory: parent(path),
      name: basename(path),
    });
  }
  private read(path: string) {
    let target: ReturnType<ProjectDocuments["entry"]>;
    try {
      target = this.entry(path);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
      throw error;
    }
    if (!lstatSync(target.absolute, { throwIfNoEntry: false })) return;
    const fd = openSync(
      explorerPath(this.context, path),
      constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
    );
    try {
      const info = fstatSync(fd);
      const actual = lstatSync(explorerPath(this.context, path));
      if (info.ino !== actual.ino || info.dev !== actual.dev)
        throw changed(path);
      if (!info.isFile() || info.size > 64 * 1024 * 1024)
        throw problem(
          413,
          `Документ слишком велик: ${path}`,
          "PROJECT_DOCUMENT_SIZE",
        );
      const bytes = readFileSync(fd);
      const after = fstatSync(fd);
      if (
        info.size !== after.size ||
        info.ctimeMs !== after.ctimeMs ||
        info.mtimeMs !== after.mtimeMs
      )
        throw changed(path);
      let text: string;
      try {
        text = new TextDecoder("utf-8", {
          fatal: true,
          ignoreBOM: true,
        }).decode(bytes);
      } catch {
        throw problem(
          415,
          `Файл «${path}» должен быть в кодировке UTF-8`,
          "INVALID_PROJECT_DOCUMENT",
        );
      }
      return { checksum: hash(text), text, mode: info.mode };
    } finally {
      closeSync(fd);
    }
  }
  private allocate(
    directory: string,
    filename: string,
    suffix: string,
    old?: string,
    available: (path: string) => boolean = () => true,
  ) {
    this.directory(directory);
    const stem = filename.endsWith(suffix)
      ? filename.slice(0, -suffix.length)
      : filename;
    let base =
      stem
        .replace(/[\\/\u0000-\u001f\u007f<>:"|?*]/g, "_")
        .trim()
        .replace(/^\.+|\.+$/g, "") || "Document";
    while (Buffer.byteLength(base, "utf8") > 200)
      base = Array.from(base).slice(0, -1).join("");
    for (let n = 1; ; n++) {
      const name = base + (n === 1 ? "" : ` (${n})`) + suffix;
      const target = createEntryPath(this.context, { directory, name });
      if (
        old === target.path ||
        (available(target.path) &&
          !this.lookup(target.path) &&
          !lstatSync(target.absolute, { throwIfNoEntry: false }))
      )
        return target.path;
    }
  }

  // The committed binding is a durable write intent. Interrupted writes are replayed
  // from the same SQLite revision and never replace unrelated destination contents.
  stage(id: string) {
    assertProjectGitIdle(this.context);
    // The durable intent needs a destination, not a second serialized copy
    // of the board. Render the final revision only once, after commit.
    const old: Omit<Binding, "raw_text" | "source_hash"> | undefined = this.db.query(
      "SELECT id,kind,title,path,previous_path,checksum,pending FROM project_documents WHERE id=?1",
      [id],
    ).rows[0];
    const doc: Pick<Content, "name" | "kind"> | undefined = this.db.query(
      `SELECT name,'query' AS kind FROM queries WHERE id=?1
       UNION ALL SELECT name,COALESCE(?2,json_extract(document,'$.kind'),'board')
       FROM boards WHERE id=?1 LIMIT 1`,
      [id, old?.kind],
    ).rows[0];
    if (!old && !doc) return;
    const transaction = this.db.transactionId;
    if (transaction) {
      let staged = this.staged.get(transaction);
      if (!staged) {
        staged = new Set();
        this.staged.set(transaction, staged);
      }
      if (old?.pending && !staged.has(id)) throw changed(old.path);
      staged.add(id);
    }
    if (old && !old.pending && !this.importing.has(id)) this.checkCurrent(old);
    const path =
      doc && (!old || old.title !== doc.name)
        ? this.allocate(
            old ? parent(old.path) : this.folders()[doc.kind],
            doc.name,
            suffixes[doc.kind],
            old?.path,
          )
        : old!.path;
    this.store.work.stageDocument(id, old && old.path !== path ? [old.path, path] : [path]);
    this.db.query(
      `INSERT INTO project_documents(id,kind,title,path,previous_path,checksum,pending)
      VALUES(?1,?2,?3,?4,?5,?6,1) ON CONFLICT(id) DO UPDATE SET title=excluded.title,
      path=excluded.path,previous_path=excluded.previous_path,pending=1`,
      [
        id,
        doc?.kind ?? old!.kind,
        doc?.name ?? old!.title,
        path,
        old?.previous_path ?? (old?.checksum ? old.path : null),
        old?.checksum,
      ],
    );
    this.retry(id);
  }

  private checkCurrent(row: Pick<Binding, "checksum" | "path">) {
    if (row.checksum && this.read(row.path)?.checksum !== row.checksum)
      throw changed(row.path);
  }

  private write(row: Binding, content: string, checksum: string) {
    const target = this.entry(row.path);
    const current = this.read(row.path);
    if (current?.checksum === checksum) return;
    if (
      current &&
      !(row.path === row.previous_path && current.checksum === row.checksum)
    )
      throw changed(row.path);
    const tmp = join(
      dirname(target.absolute),
      ".miracle-document-" + randomUUID() + ".tmp",
    );
    const fd = openSync(tmp, "wx", 0o600);
    try {
      try {
        writeFileSync(fd, content);
        if (current) fchmodSync(fd, current.mode & 0o777);
        fsyncSync(fd);
      } finally {
        closeSync(fd);
      }
      this.store.work.beforeWrite(row.path, current?.checksum ?? null);
      if (current) {
        if (this.read(row.path)?.checksum !== current.checksum)
          throw changed(row.path);
        renameSync(tmp, target.absolute);
      } else {
        this.entry(row.path);
        try {
          linkSync(tmp, target.absolute);
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code === "EEXIST") throw changed(row.path);
          throw error;
        }
      }
    } finally {
      if (lstatSync(tmp, { throwIfNoEntry: false })) unlinkSync(tmp);
    }
    this.store.work.written(row.path, checksum);
  }

  private hasRestoreFiles() {
    return (
      this.db.query(
        "SELECT name FROM sqlite_schema WHERE name='project_document_restore'",
      ).rowCount !== 0
    );
  }
  private restoreText(id: string): string | undefined {
    return this.hasRestoreFiles()
      ? this.db.query(
          "SELECT content FROM project_document_restore WHERE id=?1",
          [id],
        ).rows[0]?.content
      : undefined;
  }
  private availableDirectory(
    parent: string,
    preferred: string,
    create: boolean,
  ) {
    // Only the child name may be retried. A protected parent cannot contain
    // an eligible sibling, regardless of how many suffixes are tried.
    explorerPath(this.context, parent, true);
    for (let n = 1; ; n++) {
      const name = n === 1 ? preferred : preferred + " (" + n + ")";
      try {
        const entry = createEntryPath(
          this.context,
          { directory: parent, name },
          true,
        );
        const info = lstatSync(entry.absolute, { throwIfNoEntry: false });
        if (info && !info.isDirectory()) continue;
        if (!info && !create) return entry.path;
        if (!info) mkdirSync(entry.absolute, { mode: 0o700 });
        return this.canonicalDirectory(entry.path);
      } catch (error) {
        const failure = error as { statusCode?: number; code?: string };
        if (failure.statusCode !== 403 || failure.code !== "INVALID_FILE_PATH")
          throw error;
        explorerPath(this.context, parent, true);
      }
    }
  }
  private restoreDirectory(path: string) {
    let dir = "";
    for (const part of path ? path.split("/") : [])
      dir = this.availableDirectory(dir, part, true);
    return dir;
  }
  private prepareRestore() {
    if (
      !this.db.query(
        "SELECT 1 FROM app_settings WHERE key='project-documents-restored'",
      ).rowCount
    )
      return;
    this.store.atomic(() => {
      const folders = this.folders();
      const resolved = { ...folders };
      for (const kind of Object.keys(folders) as ProjectFolderKind[])
        resolved[kind] = this.restoreDirectory(folders[kind]);
      if (JSON.stringify(folders) !== JSON.stringify(resolved))
        this.storeFolders(resolved);
      const planned = new Set<string>();
      const foldedDirectories = new Map<string, boolean>();
      const pathKey = (path: string) => {
        const dir = parent(path);
        if (!foldedDirectories.has(dir))
          foldedDirectories.set(
            dir,
            caseInsensitiveAt(explorerPath(this.context, dir, true)),
          );
        const spelling =
          process.platform === "darwin" ? path.normalize("NFD") : path;
        return foldedDirectories.get(dir) ? spelling.toLowerCase() : spelling;
      };
      for (const { id } of this.paths()) {
        const row = this.binding(id)!;
        const doc = this.content(row.id);
        // Never carry a deletion or a rename's old path into a different project.
        if (!doc) {
          this.db.query("DELETE FROM project_documents WHERE id=?1", [row.id]);
          continue;
        }
        const directory = this.restoreDirectory(parent(row.path));
        let path = posix.join(directory, basename(row.path));
        const text = this.restoreText(row.id) ?? this.projected(row, doc);
        const existing = lstatSync(this.entry(path).absolute, {
          throwIfNoEntry: false,
        });
        let matches = !existing;
        if (existing?.isFile()) {
          try {
            matches = this.read(path)?.checksum === hash(text);
          } catch {
            /* Binary and inaccessible entries are independent files. */
          }
        }
        const available = (candidate: string) =>
          !planned.has(pathKey(candidate));
        if (!matches || !available(path))
          path = this.allocate(
            directory,
            basename(path),
            suffixes[row.kind],
            undefined,
            available,
          );
        planned.add(pathKey(path));
        this.db.query(
          "UPDATE project_documents SET path=?2,previous_path=NULL,pending=2 WHERE id=?1",
          [row.id, path],
        );
      }
      this.db.query(
        "DELETE FROM app_settings WHERE key='project-documents-restored'",
      );
    });
  }

  private flushRow(row: Binding) {
    const doc = this.content(row.id);
    const sourceHash = doc && hash(doc.content);
    const projected = doc && row.raw_text !== null && row.source_hash === sourceHash
      ? row.raw_text
      : doc?.content;
    const checksum = projected !== undefined && projected !== doc?.content
      ? hash(projected)
      : sourceHash;
    if (doc) {
      const directory = parent(row.path);
      if (directory) this.directory(directory);
      // The backup may also contain an external edit that had never been
      // opened. Keep the DB's previous checksum until its next validated import.
      const text =
        (row.pending === 2 ? this.restoreText(row.id) : undefined) ??
        projected!;
      this.write(row, text, text === projected ? checksum! : hash(text));
    }
    if (row.previous_path && (!doc || row.previous_path !== row.path)) {
      const prior = this.read(row.previous_path);
      if (prior) {
        if (prior.checksum !== row.checksum) throw changed(row.previous_path);
        this.store.work.beforeWrite(row.previous_path, prior.checksum);
        unlinkSync(explorerPath(this.context, row.previous_path));
        this.store.work.written(row.previous_path, null);
      }
    }
    this.store.atomic(() => {
      if (doc)
        this.db.query(
          "UPDATE project_documents SET pending=0,previous_path=NULL,checksum=?2,raw_text=?3,source_hash=?4 WHERE id=?1",
          [
            row.id,
            checksum,
            projected === doc.content ? null : projected,
            projected === doc.content ? null : sourceHash,
          ],
        );
      else this.db.query("DELETE FROM project_documents WHERE id=?1", [row.id]);
      if (doc?.kind === "query") this.store.relocateQueryEditors(row.id, row.path);
      if (row.pending === 2 && this.hasRestoreFiles()) {
        this.db.query("DELETE FROM project_document_restore WHERE id=?1", [
          row.id,
        ]);
        if (
          !this.db.query("SELECT 1 FROM project_document_restore LIMIT 1")
            .rowCount
        )
          this.db.sqlite.exec("DROP TABLE project_document_restore");
      }
    });
  }
  retry(id: string) {
    this.db.afterCommit(() => {
      const row = this.binding(id);
      if (row?.pending) this.flushRow(row);
    });
  }

  initialize() {
    this.prepareRestore();
    this.chooseDefaultFolders();
    // Migrate only unbound documents. This is safe to repeat after an upgrade,
    // a workspace restore, or interruption between a database commit and rename.
    for (const { id } of this.db.query("SELECT id FROM project_documents WHERE pending<>0").rows) {
      try {
        this.flushRow(this.binding(id)!);
      } catch (error) {
        // A user may have changed a pending destination while Miracle was
        // stopped. Leave both versions for an explicit resolution on open.
        if ((error as { code?: string }).code !== "PROJECT_DOCUMENT_CONFLICT")
          throw error;
      }
    }
    const legacy = this.db
      .query(`SELECT id FROM queries WHERE id NOT IN (SELECT id FROM project_documents)
      UNION ALL SELECT id FROM boards WHERE id NOT IN (SELECT id FROM project_documents)`).rows;
    for (const { id } of legacy) this.store.atomic(() => this.stage(id));
    // Older versions recorded removals awaiting binding cleanup. Do not
    // recreate those files after an upgrade.
    const removals = new Set(this.db.query(
      `SELECT d.id FROM app_settings s JOIN project_documents d
        ON s.key='task-removal:'||d.id AND s.value=json_array(d.path,d.checksum)
        WHERE d.pending=0`,
    ).rows.map(row=>row.id));
    for (const row of this.paths()) {
      if (
        !row.pending &&
        !lstatSync(join(this.context.projectRoot, row.path), {
          throwIfNoEntry: false,
        })
      ) {
        if (removals.has(row.id)) continue;
        this.db.query(
          "UPDATE project_documents SET pending=1,previous_path=NULL WHERE id=?1",
          [row.id],
        );
        this.flushRow(this.binding(row.id)!);
      } else if (removals.has(row.id)) {
        this.db.query("DELETE FROM app_settings WHERE key=?1", ["task-removal:" + row.id]);
      }
    }
  }

  refresh(id: string): void {
    if (this.importing.has(id)) return;
    const row = this.binding(id);
    if (!row) return;
    if (row.pending) {
      if (!this.db.sqlite.isTransaction) {
        this.store.work.importDocument(() => this.flushRow(row));
        return this.refresh(id);
      } else if (!this.staged.get(this.db.transactionId!)?.has(id))
        throw changed(row.path);
      return;
    }
    const current = this.read(row.path);
    if (!current) throw changed(row.path);
    if (current.checksum !== row.checksum)
      this.importContent(row, current.text, current.checksum);
  }

  private importContent(row: Binding, text: string, checksum: string) {
    this.importing.add(row.id);
    try {
      this.store.atomic(() => {
        this.db.query("UPDATE project_documents SET checksum=?2 WHERE id=?1", [
          row.id,
          checksum,
        ]);
        this.store.work.importDocument(() =>
          this.operations.editProjectDocument(row.id, row.kind, { text }),
        );
        this.rememberSource(row.id, text);
        // Merely opening a file must preserve its formatting and extension fields.
        this.db.query(
          "UPDATE project_documents SET pending=0,previous_path=NULL WHERE id=?1",
          [row.id],
        );
      });
    } finally {
      this.importing.delete(row.id);
    }
  }

  edit(path: string, base: string, text: string) {
    path = projectWorkPath(this.context, path);
    const ref = this.lookup(path);
    if (!ref) return false;
    this.refresh(ref.id);
    const current = this.read(path);
    if (current?.checksum !== base) throw changed(path);
    this.store.atomic(() => {
      this.operations.editProjectDocument(ref.id, ref.kind, { text });
      this.rememberSource(ref.id, text);
    });
    return true;
  }

  move(from: string, to: string) {
    from = projectWorkPath(this.context, from, true);
    to = posix.join(this.canonicalDirectory(parent(to)), basename(to));
    for (const row of this.paths().filter((r) => contains(from, r.path))) {
      this.refresh(row.id);
      const path = to + row.path.slice(from.length);
      const suffix = suffixes[row.kind];
      if (!path.endsWith(suffix))
        throw problem(
          400,
          `Сохраните расширение ${suffix}`,
          "PROJECT_DOCUMENT_EXTENSION",
        );
      this.store.work.check([
        { kind: row.kind === "query" ? "query" : "board", id: row.id },
      ]);
      const name = basename(path).slice(0, -suffix.length);
      const rename = from === row.path && basename(from) !== basename(to);
      if (rename) {
        // A filesystem rename is already in progress. Keep the assigned path
        // while the normal entity operation validates and publishes its new title.
        this.importing.add(row.id);
        try {
          this.db.query("UPDATE project_documents SET title=?2 WHERE id=?1", [
            row.id,
            name,
          ]);
          this.operations.editProjectDocument(row.id, row.kind, { name });
        } finally {
          this.importing.delete(row.id);
        }
      }
      this.db.query(
        "UPDATE project_documents SET path=?2,pending=0,previous_path=NULL WHERE id=?1",
        [row.id, path],
      );
      if (row.kind === "query") this.store.relocateQueryEditors(row.id, path);
    }
    const dirs = this.folders();
    let changed = false;
    for (const kind of Object.keys(dirs) as ProjectFolderKind[]) {
      if (contains(from, dirs[kind])) {
        dirs[kind] = to + dirs[kind].slice(from.length);
        changed = true;
      }
    }
    if (changed) this.storeFolders(dirs);
  }

  remove(path: string) {
    path = projectWorkPath(this.context, path, true);
    for (const row of this.paths().filter((r) => contains(path, r.path))) {
      this.refresh(row.id);
      if (row.kind === "query")
        this.operations.deleteQuery(row.id, {
          baseRevision: this.operations.query(row.id).revision,
          mutationId: randomUUID(),
        });
      else
        this.operations.deleteBoard(row.id, {
          baseRevision: this.operations.board(row.id).revision,
          mutationId: randomUUID(),
        });
      this.db.query("DELETE FROM project_documents WHERE id=?1", [row.id]);
    }
  }

  private storeFolders(folders: ProjectDocumentFolders) {
    this.db.query(
      "INSERT INTO app_settings(key,value) VALUES('project-document-folders',?1) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
      [JSON.stringify(folders)],
    );
    this.store.publish("project.folders.changed", undefined, folders);
  }
  setFolders(input: unknown) {
    assertProjectGitIdle(this.context);
    const next = folderSchema.parse(input);
    for (const kind of Object.keys(next) as ProjectFolderKind[])
      next[kind] = this.directory(next[kind]);
    return this.store.atomic(() => {
      this.storeFolders(next);
      return next;
    });
  }
}
