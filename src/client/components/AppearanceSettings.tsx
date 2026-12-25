import { useId, useState } from "react";
import {
  appearances,
  readBoardBackground,
  saveAnimations,
  saveAppearance,
  saveBoardBackground,
  useAnimationsEnabled,
  useAppearance,
  useBoardBackground,
  type Appearance,
} from "../appearance";
import { saveModifiedTime, useModifiedTime } from "./ProjectFileSort";
import ColorPicker from "../colors/ColorPicker";
import { useLocalColorHistory } from "../colors/color-edit";
import { boardSurface } from "../board/chart-surface";
import { projectRoles } from "../../shared/color-roles";
import { useProjectSettings } from "../project-settings";
import { appearanceItems as labels } from "./settings-items";
import type { SettingsFilter } from "./settings-search";

export default function AppearanceSettings({ matches }: { matches?: SettingsFilter }) {
  const showModified = useModifiedTime();
  const [failedDate, setFailedDate] = useState(false);
  const current = useAppearance();
  const animations = useAnimationsEnabled();
  const [failedAnimations, setFailedAnimations] = useState(false);
  const background = useBoardBackground();
  const fixedBackground = projectRoles(current, useProjectSettings().settings?.colorRoles).background;
  const [failedBoard, setFailedBoard] = useState(false);
  const saveBackground = (color?: string) => {
    const saved = saveBoardBackground(color);
    setFailedBoard(!saved);
    return saved;
  };
  const history = useLocalColorHistory<string | undefined>(!fixedBackground, (color, expected) =>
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
      <fieldset className="appearance-settings" hidden={matches && !matches("theme")}>
        <legend>{labels.theme}</legend>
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
      <fieldset className="appearance-settings" hidden={matches && !matches("animations")}>
        <legend>{labels.performance}</legend>
        <label className="appearance-choice">
          <input
            type="checkbox"
            checked={animations}
            onChange={(event) =>
              setFailedAnimations(!saveAnimations(event.target.checked))
            }
          />
          <span>{labels.animations}</span>
        </label>
        {failedAnimations && (
          <p className="color-settings-error" role="alert">
            Не удалось сохранить настройку в браузере.
          </p>
        )}
      </fieldset>
      <fieldset className="appearance-settings" hidden={matches && !matches("background")}>
        <legend>{labels.boards}</legend>
        <div
          className="appearance-choice appearance-board-background"
          onKeyDownCapture={history.onKeyDownCapture}
        >
          {labels.background}
          <ColorPicker
            label={labels.background}
            disabled={!!fixedBackground}
            value={fixedBackground ?? background ?? boardSurface(current)}
            defaultOption={{
              color: boardSurface(current),
              label: "Как в теме",
              selected: !fixedBackground && !background,
              onSelect: () => updateBackground(),
            }}
            onChange={updateBackground}
          />
        </div>
        {fixedBackground && <p className="color-settings-note">Фон доски задан в .mir</p>}
        {failedBoard && !fixedBackground && (
          <p className="color-settings-error" role="alert">
            Не удалось сохранить цвет фона доски в браузере.
          </p>
        )}
      </fieldset>
      <fieldset className="appearance-settings" hidden={matches && !matches("modified")}>
        <legend>{labels.explorer}</legend>
        <label className="appearance-choice">
          <input
            type="checkbox"
            checked={showModified}
            onChange={(event) =>
              setFailedDate(!saveModifiedTime(event.target.checked))
            }
          />
          <span>{labels.modified}</span>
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
