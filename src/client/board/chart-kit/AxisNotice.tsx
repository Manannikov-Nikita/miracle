/** Keep the warning in the SVG so it is also visible in slide snapshots. */
export default function AxisNotice({
  clipped,
  automaticStep,
  width,
}: {
  clipped: boolean;
  automaticStep: boolean;
  width: number;
}) {
  if (!clipped && !automaticStep) return null;
  const message = [
    clipped && "Есть значения за границами шкалы",
    automaticStep && "Шаг подобран автоматически для диапазона",
  ]
    .filter(Boolean)
    .join(" · ");
  return (
    <text
      className="bk-axis-notice"
      x={width / 2}
      y={11}
      textAnchor="middle"
      role="status"
    >
      {message.length * 5.3 < width
        ? message
        : clipped
          ? "Часть данных за шкалой"
          : "Шаг выбран автоматически"}
      <title>{message}</title>
    </text>
  );
}
