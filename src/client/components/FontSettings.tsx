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
import { Select } from "./Select";
import { IconButton } from "./UI";
import "./font-settings.css";

const examples = {
  interface: ["Интерфейс", "Новый чат · Открыть файл"],
  code: ["Код в SQL и Jupyter", "SELECT 'Привет', 42"],
  text: ["Текст", "Итоги квартала"],
  shape: ["Надписи в фигурах", "Проверка данных"],
  table: ["Таблицы", "Выручка   147 200 ₽"],
};

export default function FontSettings() {
  const fonts = useFonts();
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
  function row(key: keyof FontPreferences) {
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
            value={fonts[key]}
            choices={fontOptions[key]}
            onValueChange={(next) => save({ ...fonts, [key]: next })}
          />
        )}
        <IconButton
          label={`Сбросить шрифт — ${label}`}
          disabled={value === defaultFonts[key]}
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
          <p>Выбор сохраняется в этом браузере.</p>
        </div>
        <button
          type="button"
          className="button ghost"
          disabled={isDefaultFonts(fonts)}
          onClick={() => save(defaultFonts)}
        >
          <ArrowCounterClockwise size={15} /> Сбросить всё
        </button>
      </div>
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
      {failed && (
        <p className="color-settings-error" role="alert">
          Не удалось сохранить шрифты в браузере.
        </p>
      )}
      <div className="font-settings-group">
        {row("interface")}
        {row("code")}
      </div>
      <div className="color-settings-heading">
        <div>
          <h3>Доски и слайды</h3>
          <p>
            Для новых блоков и элементов без выбранного шрифта. Ручное
            оформление сохранится.
          </p>
        </div>
      </div>
      <div className="font-settings-group">
        {row("text")}
        {row("shape")}
        {row("table")}
      </div>
    </div>
  );
}
