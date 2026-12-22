import { CaretRight, LockSimple } from "@phosphor-icons/react";
import { useMemo } from "react";
import { useAgentWorkLocks } from "./useAgentWork";
import { AgentEmblem } from "./AgentWorkIndicator";

/** Multiple editor aliases and delegated board edits still count as one file. */
export function AgentLockedFiles({ chatId }: { chatId: string }) {
  const locks = useAgentWorkLocks();
  const paths = useMemo(() => {
    const files = new Set<string>();
    for (const { chatId: owner, target } of locks) {
      if (owner !== chatId) continue;
      if (target.kind === "file" || target.kind === "notebook") files.add(target.id);
    }
    return Array.from(files);
  }, [locks, chatId]);
  if (!paths.length) return null;
  return (
    <details className="agent-locked-files">
      <summary title={paths.join("\n")}>
        <AgentEmblem chatId={chatId} />
        <LockSimple size={13} aria-hidden="true" />
        <span>Редактирует</span>
        <strong>{paths[0].split("/").pop()}</strong>
        {paths.length > 1 && <span>+{paths.length - 1}</span>}
        <CaretRight size={12} aria-hidden="true" />
      </summary>
      <ul>{paths.map(path => <li key={path}>{path}</li>)}</ul>
    </details>
  );
}
