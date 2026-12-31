import { posix } from "node:path";
import { z } from "zod";
import { isMarkdownFile } from "../../shared/markdown-result.js";
import { sqlFormatEngines, type SqlFormatLayers } from "../../shared/sql-format/preferences.js";
import { agentSqlFile } from "./sql-format.js";
import {
  projectDocumentFileKind,
  MAX_PROJECT_FILE_BYTES,
} from "../../shared/project-files.js";
import { syncMarkdownResultRefs } from "../markdown-result-refs.js";
import { ProjectFileEditors } from "../project-file-editors.js";
import {
  createProjectFile,
  listProjectTree,
  projectFileWorkPath,
  readProjectFile,
  saveProjectFile,
} from "../project-files.js";
import { assertProjectGitIdle } from "../project-git.js";
import { problem, type ProjectStore } from "../project-store.js";

const canOpen = (path: string) =>
  !/(?:^|\/)\.|(?:^|\/)(?:credentials?|secrets?|id_rsa|id_ed25519)(?:\.|\/|$)|\.(?:pem|pfx|p12|key|crt)$/i.test(
    path,
  );
const filePath = z
  .string()
  .min(1)
  .max(4096)
  .refine(canOpen, "Служебные файлы недоступны");
const write = z.strictObject({
  path: filePath,
  content: z.string().max(MAX_PROJECT_FILE_BYTES),
  sqlDialect: z.enum(sqlFormatEngines).optional(),
  baseRevision: z
    .string()
    .regex(/^[a-f0-9]{64}$/)
    .nullable(),
});

export async function listAgentFiles(store: ProjectStore, input: unknown) {
  const { path, offset } = z
    .strictObject({
      path: filePath.or(z.literal("")).default(""),
      offset: z.int().nonnegative().default(0),
    })
    .parse(input);
  const tree = await listProjectTree(store.context, path);
  const entries = tree.entries.filter((e) => canOpen(e.path));
  return {
    entries: entries.slice(offset, offset + 100),
    truncated: tree.truncated,
    nextOffset: offset + 100 < entries.length ? offset + 100 : null,
  };
}

export function readAgentFile(store: ProjectStore, input: unknown, singleLink = false) {
  const { path } = z.object({ path: filePath }).parse(input);
  const canonical = projectFileWorkPath(store.context, path);
  try {
    return readProjectFile(store.context, canonical, undefined, singleLink);
  } catch (error) {
    if ((error as { code?: string }).code !== "FILE_NOT_FOUND") throw error;
    return { path: canonical, revision: null, content: null };
  }
}

export function writeAgentFile(store: ProjectStore, input: unknown, sqlFormat?: SqlFormatLayers) {
  const { path: requested, baseRevision, content: raw, sqlDialect } = write.parse(input);
  const context = store.context;
  assertProjectGitIdle(context);
  const path = filePath.parse(projectFileWorkPath(context, requested));
  if (projectDocumentFileKind(path) || /\.ipynb$/i.test(path))
    throw problem(
      400,
      "Используйте инструменты доски, презентации или Jupyter.",
    );
  const actor = store.work.assertActor();
  if (!actor || actor.worker) throw problem(403, "Нужен активный чат агента");
  store.work.begin([{ kind: "file", id: path }]);
  const editors = new ProjectFileEditors(store.db);
  const bind = editors.open.bind(editors);
  // The save below checks the revision before replacing any bytes.
  store.work.beforeWrite(path, baseRevision);
  const content = /\.sql$/i.test(path)
    ? agentSqlFile(store, path, raw, sqlFormat, sqlDialect)
    : raw;
  const apply = () => {
    if (isMarkdownFile(path)) syncMarkdownResultRefs(store.db, path, content);
    if (baseRevision === null) {
      const dir = posix.dirname(path);
      return createProjectFile(
        context,
        { directory: dir === "." ? "" : dir, name: posix.basename(path) },
        undefined,
        bind,
        undefined,
        content,
      );
    }
    return saveProjectFile(context, path, { baseRevision, content }, bind);
  };
  // Managed SQL uses the same revision checks, projection and editor updates as the UI.
  const saved =
    baseRevision !== null && store.documents?.edit(path, baseRevision, content)
      ? readProjectFile(context, path, bind)
      : store.atomic(apply);
  // An external writer can change the file even between rename and readback.
  // Never claim a different payload as the agent's own.
  if (saved.content === content) store.work.written(path, saved.revision);
  const receipt = {
    path: saved.path,
    revision: saved.revision,
    size: saved.size,
  };
  store.publish("project.file.changed", undefined, receipt);
  return receipt;
}
