import { useId, useState, type ComponentProps } from "react";
import * as Dialog from "@radix-ui/react-dialog";
import { ArrowRight, CaretRight, CheckCircle, Database, Robot } from "@phosphor-icons/react";
import type { BoardSummary } from "../../shared/types";
import { api } from "../api";
import AgentProfiles from "../agents/AgentProfiles";
import { profileCheckLabel, useProfileChecks } from "../agents/agent-profile-checks";
import type { AgentCatalog } from "../agents/useAgentTabs";
import { AgentPanelId } from "../agents/useAgentPortalContainer";
import Connections from "./Connections";
import { ConnectionIcon } from "./ConnectionIcon";
import { Brand, ErrorBox, Spinner } from "./UI";
import "./project-onboarding.css";

type StarterBoard = Pick<BoardSummary, "id" | "name"> | null;
type Props = Pick<ComponentProps<typeof Connections>,
  "connections" | "jupyter" | "savedJupyter" | "onChanged" | "onNotify"
> & {
  agents: AgentCatalog;
  onFinish: (board: StarterBoard) => void;
};

export default function ProjectOnboarding({ agents, onFinish, ...sources }: Props) {
  const [form, setForm] = useState<"sql" | "agent" | "jupyter" | "connections">();
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<Error>();
  const checks = useProfileChecks();
  const panelId = useId();
  const back = () => setForm(undefined);
  async function finish() {
    if (busy) return;
    setBusy(true);
    setFailure(undefined);
    try {
      const result = await api<{ board: StarterBoard }>("/api/onboarding/finish", { method: "POST" });
      onFinish(result.board);
    } catch (error) {
      setFailure(error as Error);
      setBusy(false);
    }
  }

  if (form && form !== "agent")
    return (
      <Connections
        {...sources}
        open
        initialCreate={form === "connections" ? undefined : form}
        onJupyterOpened={back}
        onClose={back}
      />
    );

  const profiles = agents.profiles ?? [];
  if (form === "agent" && agents.refreshProfiles)
    return (
      <AgentPanelId.Provider value={panelId}>
        <Dialog.Root open onOpenChange={open => { if (!open && !busy) back(); }}>
          <Dialog.Portal>
            <Dialog.Overlay className="modal-backdrop" />
            <Dialog.Content
              className="modal onboarding-agent"
              id={panelId}
              aria-describedby={undefined}
              onEscapeKeyDown={e => {
                if (busy || (e.target instanceof Element && e.target.closest("[data-escape-scope]")))
                  e.preventDefault();
              }}
              onPointerDownOutside={e => { if (busy) e.preventDefault(); }}
            >
              <AgentProfiles
                profiles={profiles}
                checks={checks}
                currentProfileId={profiles[0]?.id ?? ""}
                hasChat={false}
                onChanged={agents.refreshProfiles}
                onBusyChange={setBusy}
              />
            </Dialog.Content>
          </Dialog.Portal>
        </Dialog.Root>
      </AgentPanelId.Provider>
    );

  const jupyterSaved = !!sources.savedJupyter?.profiles.length;
  const agentCheck = checks.get(profiles[0]);
  const signedIn = agentCheck && !agentCheck.failed && agentCheck.authStatus === "signed-in";
  const options = [
    {
      key: "sql", title: "Источник SQL", icon: <Database size={25} />,
      hint: "Выполняйте запросы в ClickHouse, Trino или через JDBC и переносите результаты на доску.",
      saved: sources.connections.some(connection => connection.engine !== "duckdb"),
    },
    {
      key: "agent", title: "Агент", icon: <Robot size={26} />,
      hint: "Подключите Codex CLI или Claude CLI, чтобы писать SQL и строить графики в чате.",
      saved: profiles.length > 0,
    },
    {
      key: "jupyter", title: "Jupyter", icon: <ConnectionIcon engine="jupyter" size={26} />,
      hint: jupyterSaved && !sources.jupyter?.connection
        ? "Откройте список подключений и нажмите «Подключить» рядом с профилем Jupyter."
        : "Подключите сервер напрямую или по SSH, запускайте ячейки ноутбука и переносите вывод на доску.",
      saved: jupyterSaved,
    },
  ] as const;

  return (
    <Dialog.Root open onOpenChange={open => { if (!open) void finish(); }}>
      <Dialog.Portal>
        <Dialog.Overlay className="modal-backdrop" />
        <Dialog.Content
          className="modal project-onboarding"
          onOpenAutoFocus={event => {
            event.preventDefault();
            (event.target as HTMLElement).focus();
          }}
          onPointerDownOutside={event => event.preventDefault()}
          onEscapeKeyDown={event => { if (busy) event.preventDefault(); }}
        >
          <Brand />
          <Dialog.Title>Настройте проект</Dialog.Title>
          <Dialog.Description>
            Выберите, с чем будете работать. Всё можно подключить и позже.
          </Dialog.Description>
          <div className="onboarding-options">
            {options.map(option => (
              <button
                key={option.key}
                type="button"
                className={`onboarding-option onboarding-${option.key}-option`}
                disabled={busy || (option.key === "agent" && !agents.refreshProfiles)}
                onClick={() => setForm(option.saved && option.key !== "agent" ? "connections" : option.key)}
              >
                <span className="onboarding-icon" aria-hidden="true">{option.icon}</span>
                <span>
                  <strong>{option.title}</strong>
                  <span className="onboarding-hint">{option.hint}</span>
                </span>
                <span className="onboarding-action">
                  {option.key === "agent" && option.saved ?
                    signedIn ? <><CheckCircle size={16} /> Проверено</> :
                      <>{profiles[0].trusted ? profileCheckLabel(agentCheck) : "Подтвердить"} <CaretRight size={14} /></> :
                    option.saved ? <><CheckCircle size={16} /> {option.key === "jupyter" && sources.jupyter?.connection ? "Подключено" : "Сохранено"}</> :
                    <>{option.key === "agent" ? "Настроить" : "Подключить"} <CaretRight size={14} /></>}
                </span>
              </button>
            ))}
          </div>
          {failure && <ErrorBox error={failure} />}
          <div className="modal-actions">
            <span className="muted">DuckDB уже встроен</span>
            <button type="button" className="button primary" disabled={busy} onClick={finish}>
              {options.some(item => item.saved) ? "Открыть доску" : "Пропустить и открыть доску"}
              {busy ? <Spinner /> : <ArrowRight size={16} aria-hidden="true" />}
            </button>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
