export type Anchor = "start" | "middle" | "end";
interface Box {
  left: number;
  right: number;
  top: number;
  bottom: number;
}

/** Reserve labels in screen-space buckets, prioritizing those placed first. */
export function dataLabelLayout(fontSize = 10) {
  const buckets = new Map<number, Box[]>();
  const context =
    typeof CanvasRenderingContext2D === "undefined"
      ? null
      : document.createElement("canvas").getContext("2d");
  return (text: string, x: number, y: number, anchor: Anchor, bold = false) => {
    if (context) context.font = `${bold ? 650 : 400} ${fontSize}px system-ui`;
    const width = context?.measureText(text).width ?? text.length * fontSize * 0.62;
    const left =
      x - (anchor === "end" ? width : anchor === "middle" ? width / 2 : 0);
    const box = {
      left: left - 1.5,
      right: left + width + 1.5,
      top: y - fontSize / 2 - 1,
      bottom: y + fontSize / 2 + 1,
    };
    const start = Math.floor(box.left / 32),
      end = Math.floor(box.right / 32);
    for (let k = start; k <= end; k++) {
      if (
        buckets
          .get(k)
          ?.some(
            (other) =>
              box.left < other.right &&
              box.right > other.left &&
              box.top < other.bottom &&
              box.bottom > other.top,
          )
      )
        return false;
    }
    for (let k = start; k <= end; k++) {
      const list = buckets.get(k);
      if (list) list.push(box);
      else buckets.set(k, [box]);
    }
    return true;
  };
}
