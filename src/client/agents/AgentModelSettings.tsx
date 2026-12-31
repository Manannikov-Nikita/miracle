import { useEffect, useImperativeHandle, useLayoutEffect, useRef, useState, type Ref } from "react";
import * as Menu from "@radix-ui/react-dropdown-menu";
import { CaretDown, Check, ArrowClockwise } from "@phosphor-icons/react";
import type {
  AgentModelCatalog,
  AgentModelSettings as ModelSettings,
} from "../../shared/agents";
import { api } from "../api";
import { useAgentPortalContainer } from "./useAgentPortalContainer";
import "./agent-model-settings.css";

const effortNames: Record<string, string> = {
  none: "Без рассуждений",
  minimal: "Минимальный",
  low: "Низкий",
  medium: "Средний",
  high: "Высокий",
  xhigh: "Очень высокий",
  max: "Максимальный",
  ultra: "Ультра",
  adaptive: "Адаптивный",
  auto: "Автоматически",
};

export default function AgentModelSettings({
  profileId,
  trusted,
  settings,
  disabled = false,
  saving = false,
  onChange,
  openRef,
}: {
  profileId: string;
  trusted: boolean;
  settings?: ModelSettings;
  disabled?: boolean;
  saving?: boolean;
  onChange: (settings: ModelSettings) => Promise<void>;
  openRef?: Ref<() => void>;
}) {
  const portalContainer = useAgentPortalContainer();
  const [open, setOpen] = useState(false);
  const models = useRef<HTMLDivElement>(null);
  const reasoning = useRef<HTMLDivElement>(null);
  const [catalog, setCatalog] = useState<AgentModelCatalog | null>(null);
  const [loading, setLoading] = useState(false);
  const [catalogError, setCatalogError] = useState("");
  const [saveError, setSaveError] = useState("");
  const [changing, setChanging] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const unavailable = disabled || !trusted || !profileId;
  const pending = saving || changing;
  useImperativeHandle(openRef, () => () => {
    if (!unavailable && !pending) {
      setOpen(true);
    }
  });
  useEffect(() => {
    if (unavailable) setOpen(false);
  }, [unavailable]);
  useEffect(() => {
    if (!open || unavailable) return;
    const controller = new AbortController();
    setCatalog(null);
    setLoading(true);
    setCatalogError("");
    setSaveError("");
    void api<AgentModelCatalog>(
      `/api/agent-profiles/${encodeURIComponent(profileId)}/models`,
      { signal: controller.signal },
    )
      .then(
        (value) => {
          if (!controller.signal.aborted) setCatalog(value);
        },
        (error: unknown) => {
          if (!controller.signal.aborted)
            setCatalogError(
              error instanceof Error && error.message
                ? error.message.slice(0, 600)
                : "Не удалось получить список моделей.",
            );
        },
      )
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [open, profileId, unavailable, attempt]);
  const modelId = settings?.model ?? catalog?.defaultModel;
  const model = catalog?.models.find((item) => item.id === modelId);
  const efforts = model?.reasoningEfforts ?? [];
  const unknownEffort = !!settings?.reasoningEffort &&
    !efforts.some(item => item.id === settings.reasoningEffort);
  useLayoutEffect(() => {
    const list = models.current;
    const selected = list?.querySelector<HTMLElement>('[aria-checked="true"]');
    if (!list || !selected) return;
    const row = selected.getBoundingClientRect();
    const bounds = list.getBoundingClientRect();
    if (row.top < bounds.top) list.scrollTop += row.top - bounds.top;
    else if (row.bottom > bounds.bottom) list.scrollTop += row.bottom - bounds.bottom;
  }, [open, catalog, settings?.model]);
  const chosenName = settings?.model
    ? catalog?.models.find((item) => item.id === settings.model)?.name ||
      settings.model
    : "Модель";
  const effortName = settings?.reasoningEffort
    ? effortNames[settings.reasoningEffort] || settings.reasoningEffort
    : undefined;
  const change = async (value: ModelSettings) => {
    if (pending || unavailable) return;
    setChanging(true);
    setSaveError("");
    try {
      await onChange(value);
    } catch (error) {
      setSaveError(
        (error as Error).message || "Не удалось сохранить настройки.",
      );
    } finally {
      setChanging(false);
    }
  };
  const economical = settings?.economical ? { economical: true } : {};
  const list = (label: string, value: string | undefined, choices: { id: string; name: string }[],
    select: (next: string) => void, isModel = false) => (
    <div className="agent-model-column">
      <Menu.Label className="agent-menu-label">{label}</Menu.Label>
      <Menu.RadioGroup ref={isModel ? models : reasoning} aria-label={label}
        value={value ?? ""} onValueChange={select}
        onKeyDown={event => {
          if (event.key !== (isModel ? "ArrowRight" : "ArrowLeft")) return;
          const other = (isModel ? reasoning : models).current;
          const target = other?.querySelector<HTMLElement>('[aria-checked="true"]') ??
            other?.querySelector<HTMLElement>('[role="menuitemradio"]');
          if (!target || pending) return;
          event.preventDefault();
          target.focus();
        }}>
        {choices.map(item => (
          <Menu.RadioItem key={item.id} value={item.id} disabled={pending || unavailable}
            onSelect={event => event.preventDefault()}>
            <span className="agent-model-name">{item.name}</span>
            <Menu.ItemIndicator><Check size={14} /></Menu.ItemIndicator>
          </Menu.RadioItem>
        ))}
      </Menu.RadioGroup>
    </div>
  );
  return (
    <Menu.Root modal={false} open={open} onOpenChange={setOpen}>
      <Menu.Trigger asChild>
        <button
          type="button"
          className="agent-profile-button agent-composer-control agent-model-button"
          aria-label="Модель и рассуждение"
          title={`${settings?.model ? chosenName : "Модель из профиля"}${effortName ? ` · ${effortName}` : ""}`}
          disabled={unavailable || saving}
        >
          <span>{settings?.economical ? "Экономно · " : ""}{chosenName}</span>
          <CaretDown size={12} aria-hidden="true" />
        </button>
      </Menu.Trigger>
      <Menu.Portal container={portalContainer}>
        <Menu.Content
          collisionBoundary={portalContainer}
          collisionPadding={4}
          className="agent-menu agent-model-menu"
          side="top"
          align="end"
          sideOffset={12}
        >
          <div className="agent-model-columns">
            {list("Модель", settings?.model, [
              { id: "", name: "Из профиля" },
              ...(catalog?.models ?? []),
            ], value => void change({ ...economical, ...(value && { model: value }) }), true)}
            {catalog && (efforts.length > 0 || unknownEffort) &&
              list("Уровень рассуждений", settings?.reasoningEffort, [
                { id: "", name: "Автоматически" },
                ...efforts.map(item => ({ id: item.id, name: effortNames[item.id] || item.name || item.id })),
              ], value => void change({
                ...economical,
                ...(settings?.model && { model: settings.model }),
                ...(value && { reasoningEffort: value }),
              }))}
          </div>
          {loading && (
            <p className="agent-menu-hint" role="status">
              Загружаем модели…
            </p>
          )}
          {catalogError && (
            <>
              <p className="agent-menu-hint" role="alert">
                Не удалось загрузить модели. {catalogError}
              </p>
              <Menu.Item
                onSelect={(event) => {
                  event.preventDefault();
                  setAttempt((value) => value + 1);
                }}
              >
                <ArrowClockwise size={16} />
                Повторить
              </Menu.Item>
            </>
          )}
          {catalog && !catalog.models.length && (
            <p className="agent-menu-hint">
              Агент не сообщил список моделей. Доступны настройки профиля.
            </p>
          )}
          {catalog && modelId && !model && (
            <p className="agent-menu-hint" role="alert">
              Модель «{modelId}» недоступна. Выберите другую.
            </p>
          )}
          {model && unknownEffort && (
            <p className="agent-menu-hint" role="alert">
              Сохранённый уровень рассуждений недоступен. Выберите другой уровень.
            </p>
          )}
          {pending && (
            <p className="agent-menu-hint" role="status">
              Сохраняем настройки…
            </p>
          )}
          {saveError && (
            <p className="agent-menu-hint" role="alert">
              {saveError}
            </p>
          )}
          <Menu.Separator />
          <Menu.CheckboxItem
            checked={settings?.economical === true}
            disabled={pending || unavailable}
            aria-label="Экономно"
            data-tooltip="Только для этого чата. Модель и уровень рассуждений сохраняются."
            onSelect={(event) => event.preventDefault()}
            onCheckedChange={(checked) => void change({
              ...settings, economical: checked ? true : undefined,
            })}
          >
            <span>Экономно</span>
            <span className="agent-model-note">Без помощников</span>
            <Menu.ItemIndicator><Check size={14} /></Menu.ItemIndicator>
          </Menu.CheckboxItem>
        </Menu.Content>
      </Menu.Portal>
    </Menu.Root>
  );
}
