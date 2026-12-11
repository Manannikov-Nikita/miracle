import { useId, useState } from "react";
import { appearances, saveAppearance, useAppearance, type Appearance } from "../appearance";

export default function AppearanceSettings() {
  const current = useAppearance();
  const group = useId();
  const [failed, setFailed] = useState(false);
  return (
    <fieldset className="appearance-settings">
      <legend>Тема интерфейса</legend>
      {(Object.keys(appearances) as Appearance[]).map((theme) => (
        <label key={theme} className="appearance-choice">
          <input
            type="radio"
            name={group}
            value={theme}
            checked={current === theme}
            onChange={() => setFailed(!saveAppearance(theme))}
          />
          <span>{appearances[theme]}</span>
          <span className="appearance-preview" data-appearance={theme} aria-hidden="true">
            <i /><i /><i />
          </span>
        </label>
      ))}
      {failed && <p className="color-settings-error" role="alert">Не удалось сохранить тему в браузере.</p>}
    </fieldset>
  );
}
