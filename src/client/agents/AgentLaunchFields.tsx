import { useId, type Ref } from "react";
import { CaretRight, Plus, X } from "@phosphor-icons/react";
import type { AgentMcpSettings, AgentProvider } from "../../shared/agents";
import {
  type CommandDraft,
  commandDraftError,
  profileLaunchPreview,
  replaceLauncher,
} from "./agent-profile-command";

type Props = {
  draft: CommandDraft;
  provider: AgentProvider;
  inputRef: Ref<HTMLTextAreaElement>;
  onChange: (draft: CommandDraft) => void;
};

export function AgentLaunchFields({
  draft,
  provider,
  inputRef,
  onChange,
}: Props) {
  const { launcher, args, variables } = draft;
  const launcherId = useId();
  const error = commandDraftError(draft);
  function edit(changes: Partial<CommandDraft>) {
    onChange({ ...draft, original: undefined, ...changes });
  }
  function changeVariable(
    index: number,
    patch: Partial<CommandDraft["variables"][number]>,
  ) {
    edit({
      variables: variables.map((v, i) =>
        i === index ? { ...v, ...patch } : v,
      ),
    });
  }
  return (
    <div className="agent-launch-fields">
      <div>
        <div className="agent-launch-row">
          <label htmlFor={launcherId}>Команда запуска</label>
          <button
            type="button"
            className="agent-launch-action"
            disabled={launcher === provider}
            onClick={() => edit({ launcher: provider })}
          >
            Сбросить
          </button>
        </div>
        <textarea
          id={launcherId}
          rows={1}
          ref={inputRef}
          value={launcher}
          spellCheck={false}
          autoComplete="off"
          maxLength={16384}
          placeholder={provider}
          onPaste={(event) => {
            const field = event.currentTarget;
            if (
              field.selectionStart !== 0 ||
              field.selectionEnd !== launcher.length
            )
              return;
            const value = event.clipboardData.getData("text/plain");
            if (!value) return;
            event.preventDefault();
            onChange(replaceLauncher(draft, value.trim()));
          }}
          onChange={(event) => edit({ launcher: event.target.value })}
          onBlur={() => {
            if (!launcher.trim() || error) return;
            const next = replaceLauncher(draft, launcher);
            if (next.launcher !== launcher) onChange(next);
          }}
        />
      </div>
      <label>
        Аргументы
        <textarea
          rows={1}
          value={args}
          spellCheck={false}
          autoComplete="off"
          placeholder={
            provider === "claude"
              ? "Например, --permission-mode auto"
              : "Например, --model gpt-5"
          }
          onChange={(event) => edit({ args: event.target.value })}
        />
      </label>
      <div className="agent-launch-variables">
        <div className="agent-launch-row">
          <span>Переменные окружения</span>
          <button
            type="button"
            className="agent-launch-action"
            aria-label="Добавить переменную окружения"
            onClick={() =>
              edit({ variables: [...variables, { name: "", value: "" }] })
            }
          >
            <Plus size={13} /> Добавить
          </button>
        </div>
        {variables.map(({ name, value }, i) => (
          <div className="agent-launch-variable" key={i}>
            <input
              aria-label={`Имя переменной ${i + 1}`}
              placeholder="ИМЯ"
              value={name}
              spellCheck={false}
              autoComplete="off"
              autoFocus={!name}
              onChange={(e) => changeVariable(i, { name: e.target.value })}
            />
            <input
              aria-label={`Значение переменной ${i + 1}`}
              type="password"
              placeholder="Значение"
              autoComplete="new-password"
              value={value}
              onChange={(e) => changeVariable(i, { value: e.target.value })}
            />
            <button
              type="button"
              className="agent-icon-button"
              aria-label={`Удалить переменную ${name || i + 1}`}
              onClick={() =>
                edit({ variables: variables.filter((_, n) => n !== i) })
              }
            >
              <X size={14} />
            </button>
          </div>
        ))}
        {error && (
          <p className="agent-hint" role="alert">
            {error}
          </p>
        )}
      </div>
    </div>
  );
}

export function AgentLaunchPreview({
  command,
  provider,
  allowClaudeHooks,
  mcp,
}: {
  command: string;
  provider: AgentProvider;
  allowClaudeHooks: boolean;
  mcp: AgentMcpSettings;
}) {
  const preview = profileLaunchPreview(
    provider,
    command,
    allowClaudeHooks,
    mcp,
  );
  if (!preview)
    return command.trim() ? (
      <p className="agent-hint">
        Не удалось разобрать команду. Проверьте аргументы и кавычки.
      </p>
    ) : null;
  return (
    <details className="agent-launch-preview">
      <summary>
        <CaretRight size={14} />
        <span>Как запустится чат</span>
        <code>{preview.profile}</code>
      </summary>
      <div>
        <pre aria-label="Команда чата с аргументами Miracle">
          {preview.invocation}
        </pre>
        <p className="agent-hint">
          {provider === "claude"
            ? "Miracle добавляет протокол чата, список инструментов и настройки Claude."
            : "Miracle запускает app-server и добавляет режим чтения файлов."}{" "}
          Данные подключения MCP скрыты. Здесь показан новый чат без
          переопределений модели и уровня рассуждений.
        </p>
      </div>
    </details>
  );
}
