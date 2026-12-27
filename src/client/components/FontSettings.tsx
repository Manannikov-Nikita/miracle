import { useState } from "react";
import { ArrowCounterClockwise, Desktop } from "@phosphor-icons/react";
import {
  defaultFonts,
  fontOptions,
  isDefaultFonts,
  saveFonts,
  useFonts,
  type FontPreferences,
} from "../font-preferences";
import { fontStack } from "../board/text-fonts";
import { canListFonts, listSystemFonts, useSystemFonts } from "../local-fonts";
import FontSelect from "./FontSelect";
import TextStyleSettings from "./TextStyleSettings";
import { Select } from "./Select";
import { IconButton } from "./UI";
import { useProjectSettings } from "../project-settings";
import { ProjectSettingsNotice } from "./SharedSettingsPanel";
import { fontExamples as examples } from "./settings-items";
import type { SettingsFilter } from "./settings-search";
import "./font-settings.css";

export default function FontSettings({ matches }: { matches?: SettingsFilter }) {
  const fonts = useFonts();
  const locked = Boolean(useProjectSettings().settings?.fonts);
  const [failed, setFailed] = useState(false);
  const { status, options } = useSystemFonts();
  const supported = canListFonts();
  const hint = !supported
    ? "Браузер не поддерживает полный список. Системные шрифты из меню доступны, если они установлены."
    : status === "denied"
      ? "Браузер не дал доступ к списку. Можно изменить разрешение в настройках сайта."
      : status === "error"
        ? "Не удалось получить список шрифтов. Попробуйте ещё раз."
        : status === "ready"
          ? `Дополнительных семейств в меню — ${options.length}. Список действует до перезагрузки страницы.`
          : "Список доступен с вашего разрешения. Файлы остаются на компьютере.";

  const save = (next: FontPreferences) => setFailed(!saveFonts(next));
  const show = (key: string) => !matches || matches(key) || matches("reset");
  const boardStyles = show("boardStyles");
  const presentationStyles = show("presentationStyles");
  function row(key: keyof typeof fontOptions) {
    if (!show(key)) return null;
    const [label, sample] = examples[key];
    const value = fonts[key];
    const family =
      key === "code"
        ? fontOptions.code.find(({ value }) => value === fonts.code)?.fontFamily
        : fontStack(fonts[key]);
    return (
      <div className="font-setting">
        <div className="font-example">
          <strong>{label}</strong>
          <span style={{ fontFamily: family }} data-font={value}>
            {sample}
          </span>
        </div>
        {key === "code" ? (
          <Select
            aria-label={label}
            disabled={locked}
            value={fonts.code}
            options={fontOptions.code}
            onValueChange={(next) => {
              const font = fontOptions.code.find(({ value }) => value === next);
              if (font) save({ ...fonts, code: font.value });
            }}
          />
        ) : (
          <FontSelect
            aria-label={label}
            disabled={locked}
            value={fonts[key]}
            choices={fontOptions[key]}
            onValueChange={(next) => save({ ...fonts, [key]: next })}
          />
        )}
        <IconButton
          label={`Сбросить шрифт — ${label}`}
          disabled={locked || value === defaultFonts[key]}
          onClick={() => save({ ...fonts, [key]: defaultFonts[key] })}
        >
          <ArrowCounterClockwise size={16} />
        </IconButton>
      </div>
    );
  }
  return (
    <div className="font-settings">
      <div className="color-settings-heading">
        <div>
          <ProjectSettingsNotice section="fonts" />
          <p>
            {locked
              ? "Если выбранного шрифта нет на компьютере, используется запасной."
              : "Выбор сохраняется в этом браузере."}
          </p>
        </div>
        <button
          type="button"
          className="button ghost"
          disabled={locked || isDefaultFonts(fonts)}
          onClick={() => save(defaultFonts)}
        >
          <ArrowCounterClockwise size={15} /> Сбросить всё
        </button>
      </div>
      {!locked && show("system") && (
        <div className="font-local-access">
          {supported && (
            <button
              type="button"
              className="button ghost"
              onClick={listSystemFonts}
              disabled={status === "loading"}
            >
              <Desktop size={16} aria-hidden="true" />
              {status === "loading"
                ? "Читаю список…"
                : status === "ready"
                  ? "Обновить список"
                  : "Показать системные шрифты"}
            </button>
          )}
          <p role="status">{hint}</p>
        </div>
      )}
      {failed && !locked && (
        <p className="color-settings-error" role="alert">
          Не удалось сохранить шрифты в браузере.
        </p>
      )}
      {(show("interface") || show("code")) && (
        <div className="font-settings-group">
          {row("interface")}
          {row("code")}
        </div>
      )}
      {(show("text") || show("shape") || show("table")) && (
        <>
          <div className="color-settings-heading">
            <div>
              <h3>Доски и слайды</h3>
              <p>
                Для новых блоков и элементов без выбранного шрифта. Ручное оформление сохранится.
              </p>
            </div>
          </div>
          <div className="font-settings-group">
            {row("text")}
            {row("shape")}
            {row("table")}
          </div>
        </>
      )}
      {(boardStyles || presentationStyles) && (
        <TextStyleSettings
          fonts={fonts}
          locked={locked}
          save={save}
          searchScope={boardStyles === presentationStyles ? undefined : boardStyles ? "board" : "presentation"}
        />
      )}
    </div>
  );
}
