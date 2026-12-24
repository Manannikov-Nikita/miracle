import { useId, useState } from "react";
import {
  appearances,
  readBoardBackground,
  saveAppearance,
  saveBoardBackground,
  useAppearance,
  useBoardBackground,
  type Appearance,
} from "../appearance";

import { saveModifiedTime, useModifiedTime } from "./ProjectFileSort";
import ColorPicker from "../colors/ColorPicker";
import { useLocalColorHistory } from "../colors/color-edit";
import { boardSurface } from "../board/chart-surface";

export default function AppearanceSettings() {
  const showModified = useModifiedTime();
  const [failedDate, setFailedDate] = useState(false);
  const current = useAppearance();
  const background = useBoardBackground();
  const [failedBoard, setFailedBoard] = useState(false);
  const saveBackground = (color?: string) => {
    const saved = saveBoardBackground(color);
    setFailedBoard(!saved);
    return saved;
  };
  const history = useLocalColorHistory<string | undefined>(true, (color, expected) =>
    readBoardBackground() === expected && saveBackground(color),
  );
  const updateBackground = (color?: string) => {
    if (!saveBackground(color)) return false;
    history.record(background, color);
    return true;
  };
  const group = useId();
  const [failed, setFailed] = useState(false);
  return (
    <>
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
            <span
              className="appearance-preview"
              data-appearance={theme}
              aria-hidden="true"
            >
              <i />
              <i />
              <i />
            </span>
          </label>
        ))}
        {failed && (
          <p className="color-settings-error" role="alert">
            Не удалось сохранить тему в браузере.
          </p>
        )}
      </fieldset>
      <fieldset className="appearance-settings">
        <legend>Доски</legend>
        <div
          className="appearance-choice appearance-board-background"
          onKeyDownCapture={history.onKeyDownCapture}
        >
          Фон доски
          <ColorPicker
            label="Фон доски"
            value={background ?? boardSurface(current)}
            defaultOption={{
              label: "Как в теме",
              selected: !background,
              onSelect: () => updateBackground(),
            }}
            onChange={updateBackground}
          />
        </div>
        {failedBoard && (
          <p className="color-settings-error" role="alert">
            Не удалось сохранить цвет фона доски в браузере.
          </p>
        )}
      </fieldset>
      <fieldset className="appearance-settings">
        <legend>Проводник</legend>
        <label className="appearance-choice">
          <input
            type="checkbox"
            checked={showModified}
            onChange={(event) =>
              setFailedDate(!saveModifiedTime(event.target.checked))
            }
          />
          <span>Показывать дату изменения файлов и папок</span>
        </label>
        {failedDate && (
          <p className="color-settings-error" role="alert">
            Не удалось сохранить настройку в браузере.
          </p>
        )}
      </fieldset>
    </>
  );
}
