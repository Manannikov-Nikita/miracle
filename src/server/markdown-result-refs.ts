import type { Database } from "./db.js";
import { isMarkdownFile } from "../shared/markdown-result.js";
import { markdownResultIds } from "../shared/markdown-result-blocks.js";

export function syncMarkdownResultRefs(
  db: Database,
  path: string,
  source: string,
) {
  if (!isMarkdownFile(path)) return;
  const ids = markdownResultIds(source);
  const old = db.query(
    "SELECT result_set_id FROM markdown_result_refs WHERE path=?1",
    [path],
  ).rows;
  for (const { result_set_id } of old) {
    if (!ids.delete(result_set_id))
      db.query(
        "DELETE FROM markdown_result_refs WHERE path=?1 AND result_set_id=?2",
        [path, result_set_id],
      );
  }
  for (const id of ids) {
    // A copied file can refer to an unavailable snapshot. Its Markdown must
    // remain readable and savable. The widget reports the missing snapshot.
    db.query(
      "INSERT INTO markdown_result_refs(path,result_set_id) SELECT ?1,id FROM result_sets WHERE id=?2",
      [path, id],
    );
  }
}
export function moveMarkdownResultRefs(
  db: Database,
  from: string,
  to?: string,
) {
  // substr avoids LIKE wildcards in filenames.
  const predicate = "path=?1 OR substr(path,1,length(?1)+1)=?1||'/'";
  if (to) {
    db.query(
      `UPDATE OR REPLACE markdown_result_refs SET path=?2||substr(path,length(?1)+1) WHERE ${predicate}`,
      [from, to],
    );
    if (!isMarkdownFile(to))
      db.query("DELETE FROM markdown_result_refs WHERE path=?1", [to]);
  } else
    db.query(`DELETE FROM markdown_result_refs WHERE ${predicate}`, [from]);
}
