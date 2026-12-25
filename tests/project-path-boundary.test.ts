import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  createProjectDirectory,
  createProjectFile,
  deleteProjectEntry,
  listProjectTree,
  moveProjectFile,
  queryExportDestination,
  readProjectFile,
  saveProjectFile,
} from "../src/server/project-files";

// Exercise the 64-bit inode range on filesystems that allocate small IDs.
const aliases = vi.hoisted(() => new Map<bigint, bigint>());
vi.mock("node:fs", async (importOriginal) => {
  const fs = await importOriginal<typeof import("node:fs")>();
  const remap = (info: ReturnType<typeof fs.lstatSync>) => {
    if (!info) return;
    const alias = aliases.get(BigInt(info.ino));
    if (alias !== undefined) info.ino = typeof info.ino === "bigint" ? alias : Number(alias);
    return info;
  };
  return {
    ...fs,
    lstatSync: (...args: Parameters<typeof fs.lstatSync>) => remap(fs.lstatSync(...args)),
    fstatSync: (...args: Parameters<typeof fs.fstatSync>) => remap(fs.fstatSync(...args)),
  };
});

function largeInode(path: string, offset: bigint) {
  aliases.set(statSync(path, { bigint: true }).ino, 2n ** 60n + offset);
}

let root: string, context: { projectRoot: string; dataDir: string };
beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "miracle-path-boundary-")));
  context = { projectRoot: join(root, "project"), dataDir: join(root, "data") };
  mkdirSync(join(context.projectRoot, "reports"), { recursive: true });
  mkdirSync(context.dataDir);
});
afterEach(() => {
  aliases.clear();
  rmSync(root, { recursive: true, force: true });
});

it("preserves ordinary dots, Unicode, spaces and literal percent escapes in project paths", async () => {
  const directory = "reports/.. июнь 📊";
  const name = ".result%2F..sql";
  const path = `${directory}/${name}`;
  const file = createProjectFile(context, { directory, name, createParents: true });
  expect(file.path).toBe(path);
  saveProjectFile(context, path, { content: "SELECT 1", baseRevision: file.revision });
  const info = statSync(join(context.projectRoot, path));
  const saved = readProjectFile(context, path, (document, identity) => {
    expect(identity).toBe([info.dev, info.ino, info.birthtimeMs].join(":"));
    return document;
  });
  expect(saved.content).toBe("SELECT 1");
  expect((await listProjectTree(context, directory)).entries).toMatchObject([
    { path, size: info.size, updatedAt: info.mtime.toISOString() },
  ]);
  expect(moveProjectFile(context, { path, directory: "" }).path).toBe(name);
  expect(deleteProjectEntry(context, { path: name })).toEqual({ path: name });
});

it("rejects malformed UTF-16 paths instead of operating on another entry's UTF-8 spelling", () => {
  const name = "report\ufffd.sql";
  writeFileSync(join(context.projectRoot, name), "SELECT 1");
  const path = "report\ud800.sql";
  for (const action of [
    () => readProjectFile(context, path),
    () => moveProjectFile(context, { path, directory: "reports" }),
    () => deleteProjectEntry(context, { path }),
  ]) {
    expect(action).toThrow(expect.objectContaining({ code: "INVALID_FILE_PATH" }));
    expect(readProjectFile(context, name).content).toBe("SELECT 1");
  }
});

it.each(["file", "directory", "export"])(
  "rechecks the selected parent before %s creation",
  (kind) => {
    const directory = "reports";
    const parent = join(context.projectRoot, directory);
    const sibling = join(root, "project-other");
    mkdirSync(sibling);
    const replaceParent = () => {
      renameSync(parent, join(context.projectRoot, "previous"));
      symlinkSync(sibling, parent, "dir");
    };
    const input = { directory, name: "result" };
    expect(() => {
      if (kind === "file") createProjectFile(context, input, replaceParent);
      if (kind === "directory") createProjectDirectory(context, input, replaceParent);
      if (kind === "export")
        queryExportDestination(
          { ...context, exportFolder: directory },
          "result.parquet",
          replaceParent,
        );
    }).toThrow(expect.objectContaining({ code: "INVALID_FILE_PATH" }));
    expect(readdirSync(sibling)).toEqual([]);
  },
);

it("distinguishes a replacement parent even when its inode rounds to the same number", () => {
  const parent = join(context.projectRoot, "reports");
  largeInode(parent, 1n);
  expect(() =>
    createProjectFile(context, { directory: "reports", name: "doc.txt" }, () => {
      renameSync(parent, join(context.projectRoot, "old"));
      mkdirSync(parent);
      largeInode(parent, 2n);
    }),
  ).toThrow(expect.objectContaining({ code: "FILE_ENTRY_CHANGED" }));
  expect(readdirSync(parent)).toEqual([]);
});

it.each(["move", "delete"])("refuses to %s a replacement with an adjacent 64-bit inode", (kind) => {
  const path = "notes.txt";
  const target = join(context.projectRoot, path);
  writeFileSync(target, "original");
  largeInode(target, 1n);
  const replace = () => {
    renameSync(target, join(context.projectRoot, "old"));
    writeFileSync(target, "replacement");
    largeInode(target, 2n);
  };
  expect(() => {
    if (kind === "move") moveProjectFile(context, { path, directory: "reports" }, replace);
    else deleteProjectEntry(context, { path }, replace);
  }).toThrow(expect.objectContaining({ code: "FILE_ENTRY_CHANGED" }));
  expect(readFileSync(target, "utf8")).toBe("replacement");
});

it("does not publish or unlink a replaced save temporary file", () => {
  const path = "notes.txt";
  const target = join(context.projectRoot, path);
  writeFileSync(target, "original");
  const { revision } = readProjectFile(context, path);
  let replacement = "";
  const original = Buffer.alloc;
  const allocate = vi.spyOn(Buffer, "alloc");
  try {
    // The second read is the final revision check, after staging the new text.
    allocate.mockImplementationOnce(original).mockImplementationOnce((size) => {
      const name = readdirSync(context.projectRoot).find((file) =>
        file.startsWith(".miracle-edit-"),
      );
      replacement = join(context.projectRoot, name!);
      largeInode(replacement, 1n);
      renameSync(replacement, join(context.projectRoot, "previous"));
      writeFileSync(replacement, "other");
      largeInode(replacement, 2n);
      return original(size);
    });
    expect(() =>
      saveProjectFile(context, path, { content: "mine", baseRevision: revision }),
    ).toThrow(expect.objectContaining({ code: "FILE_ENTRY_CHANGED" }));
    expect(readFileSync(target, "utf8")).toBe("original");
    expect(readFileSync(replacement, "utf8")).toBe("other");
  } finally {
    allocate.mockRestore();
  }
});
