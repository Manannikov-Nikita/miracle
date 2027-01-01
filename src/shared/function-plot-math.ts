type Variable = "x" | "y";
type PlotFunction = (t: number) => number;

export const PLOT_EXPRESSION_LIMIT = 256;

function unaryFunction(name: string): PlotFunction | undefined {
  switch (name) {
    case "sin": return Math.sin;
    case "cos": return Math.cos;
    case "tan":
    case "tg": return Math.tan;
    case "asin": return Math.asin;
    case "acos": return Math.acos;
    case "atan": return Math.atan;
    case "sinh": return Math.sinh;
    case "cosh": return Math.cosh;
    case "tanh": return Math.tanh;
    case "sqrt": return Math.sqrt;
    case "cbrt": return Math.cbrt;
    case "abs": return Math.abs;
    case "exp": return Math.exp;
    case "ln":
    case "log": return Math.log;
    case "log2": return Math.log2;
    case "log10": return Math.log10;
    case "floor": return Math.floor;
    case "ceil": return Math.ceil;
    case "round": return Math.round;
    case "sign": return Math.sign;
    default: return undefined;
  }
}

/** Parse once. The only callable names in the expression are unary math functions. */
export function compilePlotFunction(expression: string, variable: Variable): PlotFunction {
  if (expression.length > PLOT_EXPRESSION_LIMIT)
    throw new Error(`В формуле допускается до ${PLOT_EXPRESSION_LIMIT} символов.`);
  const tokens = expression.toLowerCase()
    .replaceAll(",", ".").replaceAll("−", "-").replace(/[·×]/g, "*").replaceAll("÷", "/")
    .match(/(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?|[a-z]+\d*|\S/g) ?? [];
  if (!tokens.length) throw new Error("Введите формулу.");
  // Each recursive call or arithmetic operation consumes at least one token.
  if (tokens.length > 128) throw new Error("Упростите формулу, в ней слишком много операций.");
  let index = 0;

  function atom(): PlotFunction {
    const token = tokens[index++];
    if (!token || token === ")") throw new Error("Ожидается число, переменная или функция.");
    if (token === variable) return t => t;
    if (token === "x" || token === "y")
      throw new Error(`Используйте переменную ${variable} вместо ${token}.`);
    if (token === "pi" || token === "π") return () => Math.PI;
    if (token === "e") return () => Math.E;
    if (/^[.\d]/.test(token)) {
      const value = Number(token);
      if (!Number.isFinite(value)) throw new Error("Проверьте запись числа.");
      return () => value;
    }
    const fn = unaryFunction(token);
    if (fn) {
      if (tokens[index++] !== "(") throw new Error(`После ${token} нужны скобки.`);
    } else if (token !== "(") {
      throw new Error(`Неизвестное обозначение «${token}».`);
    }
    const inner = sum();
    if (tokens[index++] !== ")") throw new Error("Ожидается закрывающая скобка.");
    return fn ? t => fn(inner(t)) : inner;
  }

  // Exponentiation associates right and binds more tightly than a leading sign.
  function factor(): PlotFunction {
    const sign = tokens[index];
    if (sign === "+" || sign === "-") {
      index++;
      const next = factor();
      return sign === "-" ? t => -next(t) : next;
    }
    const base = atom();
    if (tokens[index] !== "^") return base;
    index++;
    const power = factor();
    return t => base(t) ** power(t);
  }

  function product(): PlotFunction {
    let result = factor();
    while (index < tokens.length) {
      const op = tokens[index];
      if (op === "*" || op === "/") index++;
      else if (!/^[a-zπ(]/.test(op)) break; // 2x, 2sin(x), (x+1)(x-1)
      const left = result;
      const right = factor();
      result = op === "/" ? t => left(t) / right(t) : t => left(t) * right(t);
    }
    return result;
  }

  function sum(): PlotFunction {
    let result = product();
    while (tokens[index] === "+" || tokens[index] === "-") {
      const op = tokens[index++];
      const left = result;
      const right = product();
      result = op === "+" ? t => left(t) + right(t) : t => left(t) - right(t);
    }
    return result;
  }

  const result = sum();
  if (index !== tokens.length) throw new Error(`Лишнее обозначение «${tokens[index]}».`);
  return result;
}

/** Sample along the independent axis. Clip the other axis in normalized coordinates. */
export function functionPlotPath(
  fn: PlotFunction,
  variable: Variable,
  bounds: { xMin: number; xMax: number; yMin: number; yMax: number },
  width: number,
  height: number,
): string {
  const { xMin, xMax, yMin, yMax } = bounds;
  const horizontal = variable === "x";
  const start = horizontal ? xMin : yMin;
  const span = (horizontal ? xMax : yMax) - start;
  const low = horizontal ? yMin : xMin;
  const range = (horizontal ? yMax : xMax) - low;
  if (![span, range, width, height].every(n => Number.isFinite(n) && n > 0)) return "";

  const steps = Math.min(2048, Math.max(96, Math.ceil(horizontal ? width : height)));
  const sample = (i: number) => (fn(start + (i / steps) * span) - low) / range;
  const pixel = (t: number, size: number) => Math.min(size, Math.max(0, +((t * size).toFixed(2))));
  const point = (i: number, value: number) => {
    const x = horizontal ? i / steps : value;
    const y = horizontal ? value : i / steps;
    return `${pixel(x, width)} ${pixel(1 - y, height)}`;
  };
  const path: string[] = [];
  let connected = false;
  let b = sample(0);
  for (let i = 1; i <= steps; i++) {
    const a = b;
    b = sample(i);
    const delta = b - a;
    if (!Number.isFinite(delta) || (a < 0 && b < 0) || (a > 1 && b > 1)) {
      connected = false;
      continue;
    }
    // At a pole between samples, the midpoint falls outside the endpoints.
    // A steep continuous line still passes through the interval.
    if (Math.abs(delta) * (horizontal ? height : width) > 2) {
      const fraction = (sample(i - 0.5) - a) / delta;
      if (!(fraction > 0 && fraction < 1)) {
        connected = false;
        continue;
      }
    }
    const from = Math.max(0, Math.min(1, a));
    const to = Math.max(0, Math.min(1, b));
    const left = a === from ? i - 1 : i - 1 + (from - a) / delta;
    const right = b === to ? i : i - 1 + (to - a) / delta;
    if (!connected && right > left) path.push("M" + point(left, from));
    if (right > left) path.push("L" + point(right, to));
    connected = b === to && right > left;
  }
  return path.join("");
}
