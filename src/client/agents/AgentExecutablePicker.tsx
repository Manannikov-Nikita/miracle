import { useRef, useState } from "react";
import { File, FolderOpen, WarningCircle } from "@phosphor-icons/react";
import { replaceAgentExecutable } from "../../shared/agent-command";

export default function AgentExecutablePicker({
  command,
  paths,
  onChange,
}: {
  command: string;
  paths: string[];
  onChange: (command: string) => void;
}) {
  const [path, setPath] = useState("");
  const [error, setError] = useState("");
  const [picking, setPicking] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const desktop = window as Window & {
    __MIRACLE_MACOS_PROJECT__?: string;
    __TAURI__?: { core?: { invoke: (name: string) => Promise<string | null> } };
  };
  const invoke =
    desktop.__MIRACLE_MACOS_PROJECT__ && desktop.__TAURI__?.core?.invoke;
  const apply = (value: string) => {
    try {
      onChange(replaceAgentExecutable(command, value));
    } catch (e) {
      setError((e as Error).message);
    }
  };
  const choose = async () => {
    if (!invoke || picking) return;
    setPicking(true);
    setError("");
    try {
      const selected = await invoke("choose_agent_executable");
      if (selected && input.current) apply(selected);
    } catch {
      setError(
        "Не удалось выбрать программу. Проверьте права на запуск или введите путь вручную.",
      );
    } finally {
      setPicking(false);
    }
  };
  return (
    <fieldset className="agent-executable-picker" disabled={picking}>
      <strong role="alert">
        <WarningCircle size={16} aria-hidden="true" />
        Профиль сохранён. Программа не найдена.
      </strong>
      <p className="agent-hint">
        {paths.length
          ? "Выберите найденную программу или укажите свой путь."
          : "Укажите полный путь к программе."}{" "}
        Аргументы сохранятся. Для запуска нажмите «Сохранить и проверить».
      </p>
      {paths.map((value) => (
        <button
          type="button"
          className="agent-executable-option"
          key={value}
          onClick={() => apply(value)}
        >
          <File size={16} aria-hidden="true" />
          <code>{value}</code>
          <span>Подставить</span>
        </button>
      ))}
      <div className="agent-executable-input">
        <input
          ref={input}
          aria-label="Полный путь к программе агента"
          placeholder="/путь/к/программе"
          spellCheck={false}
          autoComplete="off"
          value={path}
          onChange={(e) => {
            setPath(e.target.value);
            setError("");
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.nativeEvent.isComposing) {
              e.preventDefault();
              e.stopPropagation();
              apply(path);
            }
          }}
        />
        {invoke && !path ? (
          <button type="button" className="button small" onClick={choose}>
            <FolderOpen size={16} aria-hidden="true" /> Выбрать файл…
          </button>
        ) : (
          <button
            type="button"
            className="button small"
            disabled={!path}
            data-tooltip="Подставить путь к программе"
            data-shortcut="Enter"
            onClick={() => apply(path)}
          >
            Подставить
          </button>
        )}
      </div>
      {error && <span role="alert">{error}</span>}
    </fieldset>
  );
}
