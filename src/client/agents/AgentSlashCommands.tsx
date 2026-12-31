import { formatShortcut } from "../shortcuts";
import "./agent-slash-commands.css";

export type AgentCommand = {
  name: `/${string}`;
  label: string;
  unavailable?: string;
  run: () => void;
};

// Only the leading word can be a command. Keep paths, URLs, ordinary messages
// and provider-specific prompts on the regular send path.
export function matchAgentCommands(draft: string, commands: AgentCommand[]) {
  if (!draft.trimStart().startsWith("/")) return;
  const match = /^(\/[\p{L}\p{N}_-]*)(?:\s+([\s\S]+))?$/u.exec(draft.trim());
  if (!match) return;
  const query = match[1].toLowerCase();
  const exact = commands.find((item) => item.name === query);
  if (match[2]) {
    if (!exact) return;
    return {
      local: true,
      options: [],
      hint: `Команда ${exact.name} выполняется без аргументов.`,
    };
  }
  const options = exact
    ? [exact]
    : commands.filter(
        (item) =>
          item.name.startsWith(query) ||
          item.label.toLowerCase().includes(query.slice(1)),
      );
  return {
    local: options.length > 0,
    exact,
    options,
    hint: options.length
      ? undefined
      : `В Miracle такой команды нет. ${formatShortcut("Mod+Enter")} отправит её агенту как текст.`,
  };
}
export type CommandMatch = NonNullable<ReturnType<typeof matchAgentCommands>>;

export default function AgentSlashCommands({
  match,
  listId,
  active,
  onHighlight,
  onChoose,
}: {
  match: CommandMatch;
  listId: string;
  active: number;
  onHighlight: (index: number) => void;
  onChoose: (command: AgentCommand) => void;
}) {
  return (
    <div className="agent-file-picker agent-command-picker">
      <div className="agent-file-picker-heading">
        <span>Команды чата</span>
        <kbd>esc</kbd>
      </div>
      {match.hint ? (
        <p role="status">{match.hint}</p>
      ) : (
        <div
          id={listId}
          className="agent-file-options"
          role="listbox"
          aria-label="Команды чата"
        >
          {match.options.map((command, index) => (
            <button
              key={command.name}
              id={`${listId}-${index}`}
              type="button"
              role="option"
              aria-selected={index === active}
              aria-disabled={Boolean(command.unavailable)}
              tabIndex={-1}
              onMouseDown={(event) => event.preventDefault()}
              onMouseMove={() => onHighlight(index)}
              onClick={() => onChoose(command)}
            >
              <code>{command.name}</code>
              <span>{command.unavailable ?? command.label}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
