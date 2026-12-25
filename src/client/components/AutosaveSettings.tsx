import { useId, useState } from "react";
import {
  autosaveIntervals, saveAutosaveInterval, useAutosaveInterval, type AutosaveKind,
} from "../autosave-preferences";
import { autosaveFields } from "./settings-items";
import type { SettingsFilter } from "./settings-search";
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

export default function AutosaveSettings({ matches }: { matches?: SettingsFilter }) {
  return (
    <>
      <div className="color-settings-heading">
        <div>
          <p>Выберите, как часто записывать изменения в открытых документах. Настройки действуют в этом браузере для текущего адреса Miracle.</p>
        </div>
      </div>
      <div>
        {autosaveFields.map(([kind, label]) =>
          !matches || matches(kind) ? <IntervalSetting key={kind} kind={kind} label={label} /> : null
        )}
      </div>
    </>
  );
}
