import { Background, useStore } from "@xyflow/react";
import { memo } from "react";

const baseGap = 24;

export default memo(function BoardDots({ color, presentation }: {
  color: string;
  presentation: boolean;
}) {
  // Background handles panning and scales these world dimensions itself.
  const zoom = useStore(s => presentation ? 1 : Math.min(1, s.transform[2]));
  const size = 1 / zoom;
  const gap = baseGap * 2 ** Math.round(Math.log2(size));
  // XYFlow centres its pattern tile, with the dot at the tile's top left.
  // Keep the original dot centres when skipping every other row and column.
  const offset = (baseGap - gap + size - 1) / 2;
  return <Background gap={gap} size={size} offset={offset} color={color} />;
});
