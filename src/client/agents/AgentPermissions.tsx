import * as Menu from "@radix-ui/react-dropdown-menu";
import { Check, ShieldCheck, ShieldWarning } from "@phosphor-icons/react";
import { agentPermissionModes } from "../../shared/agents";
import type { AgentChatState } from "./useAgentChat";
import { useAgentPortalContainer } from "./useAgentPortalContainer";
import "./agent-permissions.css";

const labels = {
  manual: "Спрашивать",
  auto: "Авто",
  full: "Полный доступ",
};
const hints = {
  manual: "Вы решаете, что разрешить",
  auto: "Агент одобряет обычные действия сам",
  full: "Команды без подтверждений и изоляции",
};

export default function AgentPermissions({ state }: { state: AgentChatState }) {
  const panel = useAgentPortalContainer();
  const mode = state.permissionMode ?? "manual";
  const active = state.active?.chatId === state.selected;
  const locked = active || state.busy || state.approvalBusy;
  const Icon = mode === "full" ? ShieldWarning : ShieldCheck;
  return (
    <Menu.Root modal={false}>
      <Menu.Trigger asChild>
        <button type="button" className="agent-composer-control agent-permissions"
          aria-label="Разрешения чата"
          data-mode={mode}
          data-tooltip={`Разрешения чата · ${labels[mode]}`}
          disabled={Boolean(state.selected && state.conversation?.chat.id !== state.selected)}>
          <Icon size={18} weight={mode === "manual" ? "regular" : "fill"} aria-hidden />
        </button>
      </Menu.Trigger>
      <Menu.Portal container={panel}>
        <Menu.Content side="top" align="start" sideOffset={10} collisionBoundary={panel}
          collisionPadding={4} className="agent-menu agent-permission-menu" aria-label="Разрешения чата">
          <Menu.Label className="agent-menu-label">Разрешения для всего чата</Menu.Label>
          <Menu.RadioGroup value={mode} aria-label="Режим разрешений">
            {agentPermissionModes.map(item => (
              <Menu.RadioItem key={item} value={item} disabled={locked}
                onSelect={() => {
                  if (!locked && item !== mode)
                    void state.setPermissionMode(item).catch(() => {});
                }}>
                <span>{labels[item]}<small>{hints[item]}</small></span>
                <Menu.ItemIndicator><Check size={16} /></Menu.ItemIndicator>
              </Menu.RadioItem>
            ))}
          </Menu.RadioGroup>
          {active && <p className="agent-menu-hint">
            Режим можно изменить после завершения задачи.
          </p>}
        </Menu.Content>
      </Menu.Portal>
    </Menu.Root>
  );
}
