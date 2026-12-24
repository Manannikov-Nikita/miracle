import { PencilSimple, Plus, Trash } from "@phosphor-icons/react";
import { useId, useRef, useState } from "react";
import {
  MAX_PALETTE_COLORS,
  MAX_PALETTE_NAME_LENGTH,
} from "../../shared/chart-appearance";
import { IconButton } from "../components/UI";
import ColorPicker from "./ColorPicker";
import { useLocalColorHistory } from "./color-edit";
import { useSavedPalettes } from "./saved-palettes";

type Settings = ReturnType<typeof useSavedPalettes>;
type Palette = Settings["palettes"][number];
type PaletteColorsSnapshot = Pick<Palette, "id" | "colors">;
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
  record,
  error,
  addColor,
  updateColor,
  removeColor,
}: {
  palette: Palette;
  record: (before: PaletteColorsSnapshot, after: PaletteColorsSnapshot) => void;
} & Pick<Settings, "error" | "addColor" | "updateColor" | "removeColor">) {
  // The open editor owns this ordered list until it closes. An external edit
  // must not redirect a drag to a different color at the same index.
  const expected = useRef<string[]>([]);
  function remember(colors: string[]) {
    const { id } = palette;
    record({ id, colors: expected.current }, { id, colors });
    expected.current = colors;
  }
  const full = palette.colors.length >= MAX_PALETTE_COLORS;
  return (
    <div
      className="chart-palette-colors"
      role="group"
      aria-label={`Цвета палитры «${palette.name}»`}
    >
      {/* Keep the same picker mounted when the plus becomes a color. */}
      {[...palette.colors, undefined].map((color, index) => {
        const adding = color === undefined;
        return (
          <ColorPicker
            key={index}
            value={color ?? "#3b82f6"}
            compact
            addTrigger={adding}
            disabled={adding && full}
            label={
              !adding
                ? `Изменить цвет ${index + 1} · ${color.toUpperCase()} · ${palette.name}`
                : full
                  ? `В палитре «${palette.name}» максимум цветов (${MAX_PALETTE_COLORS})`
                  : `Добавить цвет · ${palette.name}`
            }
            paletteEditor={{
              error,
              onOpen: () => { expected.current = [...palette.colors]; },
              onRemove: adding
                ? undefined
                : () => {
                    if (!removeColor(palette.id, index, expected.current)) return false;
                    remember(expected.current.filter((_, i) => i !== index));
                    return true;
                  },
            }}
            onChange={(next) => {
              const colors = expected.current;
              const saved = index === colors.length
                ? addColor(palette.id, next, colors)
                : updateColor(palette.id, index, next, colors);
              if (saved) {
                const updated = [...colors];
                updated[index] = next;
                remember(updated);
              }
              return saved;
            }}
          />
        );
      })}
    </div>
  );
}

export default function ChartPaletteSettings() {
  const library = useSavedPalettes();
  const history = useLocalColorHistory<PaletteColorsSnapshot>(true, (value, expected) =>
    library.restoreColors(value.id, value.colors, expected.colors),
  );
  const [action, setAction] = useState<PaletteAction | null>(null);
  const titleId = useId();
  const cancel = () => setAction(null);
  return (
    <section
      className="chart-palette-settings"
      aria-labelledby={titleId}
      onKeyDownCapture={history.onKeyDownCapture}
    >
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
                record={history.record}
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
