import { PencilSimple, Plus, Trash } from "@phosphor-icons/react";
import { useId, useRef, useState } from "react";
import {
  MAX_PALETTE_COLORS,
  MAX_PALETTE_NAME_LENGTH,
} from "../../shared/chart-appearance";
import { IconButton } from "../components/UI";
import ColorPicker from "./ColorPicker";
import { useSavedPalettes } from "./saved-palettes";

type Settings = ReturnType<typeof useSavedPalettes>;
type Palette = Settings["palettes"][number];
type PaletteAction =
  { type: "create" } | { type: "rename" | "delete"; id: string };

function PaletteNameForm({
  initialName = "",
  submitLabel,
  onSave,
  onCancel,
}: {
  initialName?: string;
  submitLabel: string;
  onSave: (name: string) => boolean;
  onCancel: () => void;
}) {
  const [name, setName] = useState(initialName);
  return (
    <form
      className="chart-palette-form"
      onSubmit={(event) => {
        event.preventDefault();
        if (name.trim() && onSave(name)) onCancel();
      }}
    >
      <input
        aria-label="Название палитры"
        placeholder="Название палитры"
        autoFocus
        value={name}
        maxLength={MAX_PALETTE_NAME_LENGTH}
        onChange={(event) => setName(event.target.value)}
      />
      <button
        type="submit"
        className="button primary small"
        disabled={!name.trim()}
      >
        {submitLabel}
      </button>
      <button type="button" className="button small" onClick={onCancel}>
        Отмена
      </button>
    </form>
  );
}

function PaletteColors({
  palette,
  error,
  addColor,
  updateColor,
  removeColor,
}: {
  palette: Palette;
} & Pick<Settings, "error" | "addColor" | "updateColor" | "removeColor">) {
  const row = useRef<HTMLDivElement>(null);
  const full = palette.colors.length >= MAX_PALETTE_COLORS;
  return (
    <div
      ref={row}
      className="chart-palette-colors"
      role="group"
      aria-label={`Цвета палитры «${palette.name}»`}
    >
      {palette.colors.map((color, index) => (
        <ColorPicker
          key={`${index}:${color}`}
          value={color}
          paletteEditor={{ title: palette.name }}
          label={`Изменить цвет ${index + 1} · ${color.toUpperCase()} · ${palette.name}`}
          compact
          onChange={(next) => updateColor(palette.id, index, next)}
          confirmation={{
            label: "Сохранить",
            error,
            onRemove: () => removeColor(palette.id, index),
            onTriggerRemoved: () => {
              const next = row.current?.children.item(index);
              if (next instanceof HTMLButtonElement) next.focus();
            },
          }}
        />
      ))}
      <ColorPicker
        value="#3b82f6"
        paletteEditor={{ title: palette.name }}
        label={
          full
            ? `В палитре «${palette.name}» максимум цветов (${MAX_PALETTE_COLORS})`
            : `Добавить цвет · ${palette.name}`
        }
        compact
        addTrigger
        disabled={full}
        onChange={(color) => addColor(palette.id, color)}
        confirmation={{ label: "Добавить", error }}
      />
    </div>
  );
}

export default function ChartPaletteSettings() {
  const library = useSavedPalettes();
  const [action, setAction] = useState<PaletteAction | null>(null);
  const titleId = useId();
  const cancel = () => setAction(null);
  return (
    <section className="chart-palette-settings" aria-labelledby={titleId}>
      <div className="chart-palette-heading">
        <h3 id={titleId}>Палитры графиков</h3>
        <button
          type="button"
          className="button small"
          onClick={() => setAction({ type: "create" })}
        >
          <Plus size={15} aria-hidden="true" />
          Новая палитра
        </button>
      </div>
      {action?.type === "create" && (
        <PaletteNameForm
          submitLabel="Создать"
          onSave={library.create}
          onCancel={cancel}
        />
      )}
      {library.error && (
        <p className="color-settings-error" role="alert">
          {library.error}
        </p>
      )}
      {library.palettes.length === 0 && action?.type !== "create" && (
        <p className="color-settings-note">
          Создайте палитру, чтобы выбирать её при настройке цветов графика.
        </p>
      )}
      {library.palettes.length > 0 && (
        <ul className="chart-palette-list">
          {library.palettes.map((palette) => (
            <li className="chart-palette-row" key={palette.id}>
              <div className="chart-palette-row-heading">
                <strong title={palette.name}>{palette.name}</strong>
                <IconButton
                  label={`Переименовать палитру · ${palette.name}`}
                  onClick={() => setAction({ type: "rename", id: palette.id })}
                >
                  <PencilSimple size={15} aria-hidden="true" />
                </IconButton>
                <IconButton
                  label={`Удалить палитру · ${palette.name}`}
                  onClick={() => setAction({ type: "delete", id: palette.id })}
                >
                  <Trash size={15} aria-hidden="true" />
                </IconButton>
              </div>
              {action?.type === "rename" && action.id === palette.id && (
                <PaletteNameForm
                  initialName={palette.name}
                  submitLabel="Сохранить"
                  onSave={(name) => library.rename(palette.id, name)}
                  onCancel={cancel}
                />
              )}
              {action?.type === "delete" && action.id === palette.id && (
                <div className="chart-palette-delete">
                  <span>Удалить палитру «{palette.name}»?</span>
                  <button
                    type="button"
                    className="button small danger"
                    onClick={() => {
                      if (library.remove(palette.id)) cancel();
                    }}
                  >
                    Удалить палитру
                  </button>
                  <button
                    type="button"
                    className="button small"
                    onClick={cancel}
                  >
                    Отмена
                  </button>
                </div>
              )}
              <PaletteColors
                palette={palette}
                error={library.error}
                addColor={library.addColor}
                updateColor={library.updateColor}
                removeColor={library.removeColor}
              />
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
