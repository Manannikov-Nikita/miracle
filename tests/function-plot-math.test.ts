import { describe, expect, it } from "vitest";
import {
  compilePlotFunction,
  functionPlotPath,
  PLOT_EXPRESSION_LIMIT,
} from "../src/shared/function-plot-math";

describe("function plot expressions", () => {
  it("uses mathematical precedence and right-associative powers", () => {
    expect(compilePlotFunction("-x^2 + 3x - 1", "x")(4)).toBe(-5);
    expect(compilePlotFunction("(-x)^2", "x")(4)).toBe(16);
    expect(compilePlotFunction("2^-3", "x")(0)).toBe(0.125);
    expect(compilePlotFunction("2^3^2", "x")(0)).toBe(512);
    expect(compilePlotFunction("10 - 8 / 2 / 2 - 1", "x")(0)).toBe(7);
  });

  it("accepts implicit products, constants and localized notation", () => {
    const fn = compilePlotFunction("0,5(y+1)(y−1) + 2sin(π/2)", "y");
    expect(fn(3)).toBeCloseTo(6);
    expect(fn(-1)).toBeCloseTo(2);
    expect(compilePlotFunction("ln(e) + cos(pi) + 2e-2 × .5", "x")(0)).toBeCloseTo(0.01);
    expect(compilePlotFunction("sqrt(abs(x)) + log10(100)", "x")(-9)).toBe(5);
    expect(compilePlotFunction("sin(x)^2 + cos(x)^2", "x")(2)).toBeCloseTo(1);
  });

  it("keeps aliases and rejects names outside the supported math functions", () => {
    expect(compilePlotFunction("tg(x) + log(x)", "x")(2)).toBeCloseTo(Math.tan(2) + Math.log(2));
    expect(() => compilePlotFunction("random(x)", "x")).toThrow("Неизвестное обозначение");
  });

  it.each([
    "", "x+", "()", "x)", "(x", "1.2.3", "3 4", "1e999", "sin x", "sin()", "y",
    "x = 2", "x;42", "Math.sin(x)", "constructor(x)", "toString()", "x[0]",
    "x".repeat(PLOT_EXPRESSION_LIMIT + 1), "(".repeat(65) + "x" + ")".repeat(65),
  ])("rejects malformed or oversized input: %s", expression => {
    expect(() => compilePlotFunction(expression, "x")).toThrow(/[а-яё]/i);
  });
});

describe("function plot SVG geometry", () => {
  const bounds = { xMin: -1, xMax: 1, yMin: -1, yMax: 1 };

  it("clips both orientations and flips the SVG vertical axis", () => {
    const path = functionPlotPath(x => 2 * x, "x", bounds, 240, 120);
    expect(path.startsWith("M60 120")).toBe(true);
    expect(path.endsWith("L180 0")).toBe(true);
    const inverse = functionPlotPath(y => 2 * y, "y", bounds, 240, 120);
    expect(inverse.startsWith("M0 90")).toBe(true);
    expect(inverse.endsWith("L240 30")).toBe(true);
  });

  it("allows steep continuous crossings between two offscreen samples", () => {
    const path = functionPlotPath(x => x * 10000, "x", bounds, 101, 100);
    expect(path).toMatch(/^M[\d.]+ 100L[\d.]+ 0$/);
  });

  it.each([
    ["1/x", 200, 2],
    ["1/x", 201, 2],
    ["1/(x - 0.3)", 197, 2],
    ["tan(x)", 199, 3],
  ] as const)("breaks %s at poles on or between samples (width %i)", (expr, width, count) => {
    const limits = { xMin: -4, xMax: 4, yMin: -2, yMax: 2 };
    const path = functionPlotPath(compilePlotFunction(expr, "x"), "x", limits, width, 100);
    expect(path.match(/M/g)).toHaveLength(count);
    for (const point of path.split(/[ML]/).slice(1)) {
      const [x, y] = point.split(" ").map(Number);
      expect(x >= 0 && x <= width && y >= 0 && y <= 100).toBe(true);
    }
  });

  it("omits undefined or invisible areas and bounds work independently of canvas size", () => {
    expect(functionPlotPath(() => NaN, "x", bounds, 240, 120)).toBe("");
    expect(functionPlotPath(() => 2, "x", bounds, 240, 120)).toBe("");
    expect(functionPlotPath(Math.sqrt, "x", bounds, 240, 120).startsWith("M120 60")).toBe(true);
    expect(functionPlotPath(Math.sin, "x", { ...bounds, xMax: -1 }, 240, 120)).toBe("");
    let calls = 0;
    functionPlotPath(x => { calls++; return x; }, "x", bounds, 1_000_000, 1_000_000);
    expect(calls).toBeLessThanOrEqual(4097);
  });
});
