import { useId, useState } from "react";
import {
  autosaveIntervals, saveAutosaveInterval, useAutosaveInterval, type AutosaveKind,
} from "../autosave-preferences";
import { Select } from "./Select";

const options = autosaveIntervals.map(({ value, label }) => ({ value: String(value ?? "manual"), label }));

function IntervalSetting({ kind, label }: { kind: AutosaveKind; label: string }) {
  const id = useId();
  const interval = useAutosaveInterval(kind);
  const [failed, setFailed] = useState(false);
  return (
    <div className="autosave-setting">
      <label htmlFor={id}>{label}</label>
      <Select
        id={id}
        options={options}
        value={String(interval ?? "manual")}
        onValueChange={value => setFailed(!saveAutosaveInterval(kind, value === "manual" ? null : Number(value)))}
      />
      {failed && <p className="color-settings-error" role="alert">Не удалось сохранить настройку в браузере.</p>}
    </div>
  );
}

export default function AutosaveSettings() {
  return (
    <>
      <div className="color-settings-heading">
        <div>
          <h3>Автосохранение</h3>
          <p>Выберите, как часто записывать изменения в открытых документах. Настройки действуют в этом браузере для текущего адреса Miracle.</p>
        </div>
      </div>
      <div>
        <IntervalSetting kind="boards" label="Доски и презентации" />
        <IntervalSetting kind="files" label="Файлы проекта и Jupyter" />
        <IntervalSetting kind="notebooks" label="Ноутбуки Jupyter" />
      </div>
    </>
  );
}
