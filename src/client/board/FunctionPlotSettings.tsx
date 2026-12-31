import { Eye, EyeSlash, Plus, Trash } from "@phosphor-icons/react";
import { useEffect, useId, useRef, useState, type KeyboardEvent } from "react";
import {
  FUNCTION_PLOT_LIMIT,
  functionPlotColors,
  type FunctionPlotSpec,
} from "../../shared/function-plot";
import { compilePlotFunction, PLOT_EXPRESSION_LIMIT } from "../../shared/function-plot-math";
import ColorPicker from "../colors/ColorPicker";
import { Select } from "../components/Select";
import "./function-plot-settings.css";

type Curve = FunctionPlotSpec["functions"][number];
type Bounds = { min: string; max: string };

function readBound(raw: string) {
  const text = raw.trim().replace("−", "-").replace(",", ".");
  return /^[+-]?(?:\d+(?:\.\d+)?|\.\d+)(?:e[+-]?\d+)?$/i.test(text) ? Number(text) : NaN;
}

function readRange(bounds: Bounds) {
  const min = readBound(bounds.min);
  const max = readBound(bounds.max);
  const invalid = (n: number) => !Number.isFinite(n) || Math.abs(n) > 1e9;
  const outside = invalid(min) || invalid(max);
  const error = outside
    ? "Введите число от −10⁹ до 10⁹."
    : max <= min ? "Максимум должен быть больше минимума."
    : max - min < 1e-8 ? "Минимальный интервал — 10⁻⁸." : undefined;
  return { min, max, error, invalid: { min: outside ? invalid(min) : !!error, max: outside ? invalid(max) : !!error } };
}

function finishInput(event: KeyboardEvent<HTMLInputElement>, reset: () => void) {
  if (event.nativeEvent.isComposing || (event.key !== "Escape" && event.key !== "Enter")) return;
  event.preventDefault();
  event.stopPropagation();
  if (event.key === "Escape") reset();
  event.currentTarget.blur();
}

function AxisRange({ axis, min, max, visible, onVisible, onRange }: {
  axis: "X" | "Y";
  min: number;
  max: number;
  visible: boolean;
  onVisible: (next: boolean) => void;
  onRange: (min: number, max: number) => void;
}) {
  const errorId = useId();
  const [draft, setDraft] = useState<Bounds>();
  const bounds = draft ?? { min: String(min), max: String(max) };
  const { error, invalid } = readRange(bounds);
  // Keep the pair together, so the new minimum can exceed the old maximum
  // while the user is still editing the second bound.
  function change(next: Bounds) {
    setDraft(next);
    const range = readRange(next);
    if (!range.error && (range.min !== min || range.max !== max)) onRange(range.min, range.max);
  }
  useEffect(() => {
    setDraft(value => value && readBound(value.min) === min && readBound(value.max) === max ? value : undefined);
  }, [min, max]);
  return (
    <div className="function-axis-range">
      <label>
        <input type="checkbox" checked={visible} aria-label={"Показывать ось " + axis}
          onChange={event => onVisible(event.target.checked)} />
        Ось {axis}
      </label>
      {(["min", "max"] as const).map(field => (
        <input key={field} type="text" inputMode="decimal" spellCheck={false}
          aria-label={(field === "min" ? "Минимум по оси " : "Максимум по оси ") + axis}
          aria-invalid={invalid[field]}
          aria-describedby={error ? errorId : undefined}
          value={bounds[field]}
          onChange={event => change({ ...bounds, [field]: event.target.value })}
          onBlur={() => { if (!error) setDraft(undefined); }}
          onKeyDown={event => finishInput(event, () => setDraft(undefined))} />
      ))}
      {error && <span id={errorId} role="alert">{error}</span>}
    </div>
  );
}

function FunctionRow({ curve, number, inputRef, onChange, onDelete }: {
  curve: Curve;
  number: number;
  inputRef: (input: HTMLInputElement | null) => void;
  onChange: (patch: Partial<Curve>) => void;
  onDelete: () => void;
}) {
  const errorId = useId();
  const [draft, setDraft] = useState<Pick<Curve, "expression" | "variable"> & { error: string }>();
  const { expression, variable } = draft ?? curve;
  const visibility = (curve.visible ? "Скрыть функцию " : "Показать функцию ") + number;
  useEffect(() => setDraft(undefined), [curve.expression, curve.variable]);

  function edit(expression: string, variable: Curve["variable"]) {
    try {
      compilePlotFunction(expression, variable);
    } catch (e) {
      setDraft({ expression, variable, error: e instanceof Error ? e.message : "Проверьте формулу." });
      return;
    }
    setDraft(undefined);
    if (expression !== curve.expression || variable !== curve.variable) onChange({ expression, variable });
  }

  return (
    <div className="function-plot-row">
      <ColorPicker label={"Цвет функции " + number} showValueInTitle={false}
        value={curve.color} onChange={color => onChange({ color })} />
      <div className="function-plot-expression">
        <Select aria-label={"Вид функции " + number}
          options={[{ value: "x", label: "y =" }, { value: "y", label: "x =" }]}
          value={variable}
          onValueChange={next => {
            if (next !== "x" && next !== "y") return;
            // Replace variable tokens only. "exp(x)" becomes "exp(y)".
            edit(expression.replace(/[a-z]+/gi, token => token.toLowerCase() === variable ? next : token), next);
          }} />
        <input type="text" spellCheck={false} autoComplete="off" autoCapitalize="off"
          aria-label={"Формула " + number} placeholder={`2sin(${variable})`}
          ref={inputRef}
          aria-invalid={!!draft} aria-describedby={draft ? errorId : undefined}
          value={expression} maxLength={PLOT_EXPRESSION_LIMIT}
          onChange={event => edit(event.target.value, variable)}
          onKeyDown={event => finishInput(event, () => setDraft(undefined))} />
      </div>
      <button type="button" aria-label={visibility} title={visibility}
        onClick={() => onChange({ visible: !curve.visible })}>
        {curve.visible ? <Eye size={16} /> : <EyeSlash size={16} />}
      </button>
      <button type="button" aria-label={"Удалить функцию " + number} title="Удалить функцию" onClick={onDelete}>
        <Trash size={15} />
      </button>
      {draft && <span id={errorId} role="alert">{draft.error}</span>}
    </div>
  );
}

export default function FunctionPlotSettings({ spec, onChange }: {
  spec: FunctionPlotSpec;
  onChange: (spec: FunctionPlotSpec) => void;
}) {
  const { functions } = spec;
  const pending = useRef<string | null>(null);
  const atLimit = functions.length >= FUNCTION_PLOT_LIMIT;
  const set = (patch: Partial<FunctionPlotSpec>) => onChange({ ...spec, ...patch });
  function add() {
    if (atLimit) return;
    const used = new Set(functions.map(f => f.color.toLowerCase()));
    const color = functionPlotColors.find(value => !used.has(value.toLowerCase()))
      ?? functionPlotColors[functions.length % functionPlotColors.length];
    const id = crypto.randomUUID();
    pending.current = id;
    set({ functions: [...functions, { id, color, expression: "x", variable: "x", visible: true }] });
  }
  return (
    <div className="function-plot-settings">
      <fieldset>
        <legend>Функции</legend>
        {functions.map((curve, index) => (
          <FunctionRow key={curve.id} curve={curve} number={index + 1}
            inputRef={input => {
              if (!input || pending.current !== curve.id) return;
              pending.current = null;
              input.focus();
              input.select();
            }}
            onChange={patch => set({ functions: functions.map(f => f.id === curve.id ? { ...f, ...patch } : f) })}
            onDelete={() => set({ functions: functions.filter(f => f.id !== curve.id) })} />
        ))}
        <button type="button" className="function-plot-add" disabled={atLimit} onClick={add}
          title={atLimit ? `Можно добавить до ${FUNCTION_PLOT_LIMIT} функций` : undefined}>
          <Plus size={14} /> Добавить функцию
        </button>
      </fieldset>
      <fieldset>
        <legend>Оси и сетка</legend>
        <div className="function-axis-range" aria-hidden="true">
          <span /><span>Минимум</span><span>Максимум</span>
        </div>
        <AxisRange axis="X" min={spec.xMin} max={spec.xMax} visible={spec.showX}
          onVisible={showX => set({ showX })} onRange={(xMin, xMax) => set({ xMin, xMax })} />
        <AxisRange axis="Y" min={spec.yMin} max={spec.yMax} visible={spec.showY}
          onVisible={showY => set({ showY })} onRange={(yMin, yMax) => set({ yMin, yMax })} />
        <label>
          <input type="checkbox" checked={spec.showGrid}
            onChange={event => set({ showGrid: event.target.checked })} />
          Сетка
        </label>
      </fieldset>
    </div>
  );
}
