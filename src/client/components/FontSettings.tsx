import { useEffect, useState } from "react";
import { ArrowCounterClockwise } from "@phosphor-icons/react";
import {
  defaultFonts,
  fontOptions,
  isDefaultFonts,
  saveFonts,
  useFonts,
  type FontPreferences,
} from "../font-preferences";
import { Select } from "./Select";
import { IconButton } from "./UI";
import "./font-settings.css";

const examples = {
  interface: ["Интерфейс", "Новый проект · Открыть файл"],
  code: ["Код в SQL и Jupyter", "SELECT 'Привет', 42"],
  text: ["Текст", "Итоги квартала"],
  shape: ["Надписи в фигурах", "Проверка данных"],
  table: ["Таблицы", "Выручка   147 200 ₽"],
};

export default function FontSettings() {
  const fonts = useFonts();
  const [failed, setFailed] = useState(false);
  const [georgia, setGeorgia] = useState(false);
  // All other choices are bundled. Only offer the system face when installed.
  useEffect(() => {
    if (typeof FontFace === "undefined") return;
    let active = true;
    void new FontFace("Georgia", 'local("Georgia")')
      .load()
      .then(() => {
        if (active) setGeorgia(true);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, []);

  const save = (next: FontPreferences) => setFailed(!saveFonts(next));
  function row(key: keyof FontPreferences) {
    const [label, sample] = examples[key];
    const value = fonts[key];
    const options = fontOptions[key].filter(
      (option) => option.value !== "serif" || georgia || value === "serif",
    );
    const family = options.find((option) => option.value === value)!.fontFamily;
    return (
      <div className="font-setting">
        <div className="font-example">
          <strong>{label}</strong>
          <span style={{ fontFamily: family }} data-font={value}>
            {sample}
          </span>
        </div>
        <Select
          aria-label={label}
          value={value}
          options={options}
          onValueChange={(next) => save({ ...fonts, [key]: next })}
        />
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
          <h3>Шрифты по умолчанию</h3>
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
