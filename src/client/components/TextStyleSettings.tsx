import { useEffect, useId, useState } from "react";
import { ArrowCounterClockwise } from "@phosphor-icons/react";
import { resolveRoleColor } from "../../shared/color-roles";
import { presentationColors } from "../../shared/surface-colors";
import {
  defaultTextStyles,
  textStylePresetsSchema,
  type FontPreferences,
  type TextStylePreset,
  type TextStyleScope,
} from "../../shared/font-preferences";
import { fontLabel, fontStack } from "../board/text-fonts";
import ColorPicker from "../colors/ColorPicker";
import { useRoleColors } from "../colors/role-colors";
import { withTextStyles } from "../font-preferences";
import FontSelect from "./FontSelect";
import { IconButton } from "./UI";

type Draft = { index: number; field: "name" | "fontSize"; value: string };
const scopes = { board: "Доска", presentation: "Презентация" };

export default function TextStyleSettings({
  fonts, locked, save, searchScope,
}: {
  fonts: FontPreferences;
  locked: boolean;
  save: (fonts: FontPreferences) => void;
  searchScope?: TextStyleScope;
}) {
  const [scope, setScope] = useState<TextStyleScope>(searchScope ?? "board");
  const [draft, setDraft] = useState<Draft>();
  const roles = useRoleColors();
  const autoColor = scope === "presentation" ? presentationColors("#ffffff").text : roles.text;
  const help = useId();
  useEffect(() => {
    if (searchScope) setScope(searchScope);
    setDraft(undefined);
  }, [searchScope, locked]);

  const styles = fonts.textStyles?.[scope] ?? defaultTextStyles;
  const update = (index: number, patch: Partial<TextStylePreset>) =>
    styles.map((style, position) => position === index ? { ...style, ...patch } : style);
  const commit = (next: TextStylePreset[]) => save(withTextStyles(fonts, scope, next));

  // Keep partial numbers and temporarily empty names local until the edit ends.
  const pending = draft && textStylePresetsSchema.safeParse(
    update(draft.index, draft.field === "name"
      ? { name: draft.value }
      : { fontSize: Number(draft.value) }),
  );
  const issue = pending && !pending.success ? pending.error.issues[0] : undefined;
  const error = issue?.code === "custom" ? issue.message
    : draft?.field === "name" ? "Введите название от 1 до 32 символов."
      : "Укажите размер от 8 до 144 px.";

  function input(index: number, field: Draft["field"]) {
    const style = styles[index];
    const size = field === "fontSize";
    const editing = draft?.index === index && draft.field === field;
    return (
      <input
        type={size ? "number" : "text"}
        {...(size ? { min: 8, max: 144, step: "any" } : { maxLength: 32 })}
        aria-label={size ? `Размер стиля «${style.name}», px` : `Название стиля ${index + 1}`}
        aria-invalid={editing && issue ? true : undefined}
        aria-describedby={editing && issue ? help : undefined}
        data-escape-scope={editing || undefined}
        value={editing ? draft.value : style[field]}
        onChange={event => setDraft({ index, field, value: event.currentTarget.value })}
        onBlur={() => {
          if (!editing) return;
          if (pending?.success && pending.data[index][field] !== style[field]) commit(pending.data);
          setDraft(undefined);
        }}
        onKeyDown={event => {
          if (event.nativeEvent.isComposing) return;
          if (event.key === "Escape" && editing) {
            event.preventDefault();
            setDraft(undefined);
          } else if (event.key === "Enter") {
            event.preventDefault();
            if (!issue) event.currentTarget.blur();
          }
        }}
      />
    );
  }

  return (
    <section className="font-styles" aria-label="Стили текста">
      <div className="color-settings-heading">
        <h3>Стили текста</h3>
        <div className="font-style-actions">
          <div className="font-style-scopes" role="group" aria-label="Тип документа">
            {(Object.keys(scopes) as TextStyleScope[]).map(key => (
              <button
                type="button"
                key={key}
                aria-pressed={scope === key}
                onClick={() => setScope(key)}
              >
                {scopes[key]}
              </button>
            ))}
          </div>
          {!locked && (
            <IconButton
              label={scope === "board" ? "Сбросить стили доски" : "Сбросить стили презентации"}
              disabled={!fonts.textStyles?.[scope]}
              onClick={() => commit(defaultTextStyles)}
            >
              <ArrowCounterClockwise size={16} aria-hidden="true" />
            </IconButton>
          )}
        </div>
      </div>
      <div className="font-settings-group">
        <div className="font-style-row font-style-heading" aria-hidden="true">
          <span>Название</span><span>Размер, px</span><span>Шрифт</span><span>Цвет текста</span>
        </div>
        {styles.map(({ name, fontSize, fontFamily, textColor }, index) => (
          <div className="font-style-row" key={index}>
            {locked ? (
              <>
                <span>{name}</span>
                <span>{fontSize}</span>
                <span style={fontFamily ? { fontFamily: fontStack(fontFamily) } : undefined}>
                  {fontFamily ? fontLabel(fontFamily) : "Авто"}
                </span>
              </>
            ) : (
              <>
                {input(index, "name")}
                {input(index, "fontSize")}
                <FontSelect
                  auto
                  value={fontFamily ?? ""}
                  aria-label={`Шрифт стиля «${name}»`}
                  onValueChange={fontFamily => commit(update(index, { fontFamily }))}
                />
              </>
            )}
            <ColorPicker
              className="font-style-color"
              label={`Цвет текста стиля «${name}»`}
              compactLabel={textColor ? resolveRoleColor(textColor, roles).toUpperCase() : "Авто"}
              value={textColor ?? autoColor}
              disabled={locked}
              defaultOption={{
                label: "Авто",
                color: autoColor,
                selected: !textColor,
                onSelect: () => commit(update(index, { textColor: undefined })),
              }}
              onChange={textColor => commit(update(index, { textColor }))}
            />
          </div>
        ))}
      </div>
      <p className="color-settings-note" id={help} role="status" data-error={!!issue || undefined}>
        {issue ? error : `Для новых надписей используется «${styles[1].name}». «Авто» сохраняет текущий шрифт или цвет при смене стиля.`}
      </p>
    </section>
  );
}
