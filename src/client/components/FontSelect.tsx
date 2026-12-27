import type { TextFont } from "../../shared/text-style";
import { textFontOptions } from "../board/text-fonts";
import { useFontChoices } from "../local-fonts";
import { Select } from "./Select";

type Props = {
  "aria-label": string;
  className?: string;
  disabled?: boolean;
  placeholder?: string;
  value: TextFont | "";
  choices?: typeof textFontOptions;
} & (
  | { auto: true; onValueChange: (value: TextFont | undefined) => void }
  | { auto?: false; onValueChange: (value: TextFont) => void }
);

export default function FontSelect({
  value,
  choices = textFontOptions,
  auto,
  onValueChange,
  ...props
}: Props) {
  const { fonts, missing } = useFontChoices(value, choices);
  const items = missing
    ? fonts.map((item) =>
        item.value === value
          ? {
              ...item,
              content: (
                <span title="Шрифт недоступен. Используется запасной шрифт.">
                  {item.label} · недоступен
                </span>
              ),
            }
          : item,
      )
    : fonts;
  return (
    <Select
      {...props}
      value={value}
      options={auto ? [{ value: "", label: "Авто" }, ...items] : items}
      onValueChange={(next) => {
        if (auto && !next) return onValueChange(undefined);
        const font = fonts.find((item) => item.value === next);
        if (font) onValueChange(font.value);
      }}
    />
  );
}
