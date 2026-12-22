/** Monaco tab stops, including spaces used to align an expression after a keyword. */
export function displayWidth(text: string, tabSize = 4) {
  if (!text.includes("\t")) return text.length;
  let column = 0;
  for (let i = 0; i < text.length; i++)
    column += text[i] === "\t" ? tabSize - (column % tabSize) : 1;
  return column;
}

export function indentation(columns: number, unit: string, tabSize = 4) {
  if (unit !== "\t") return " ".repeat(columns);
  return (
    "\t".repeat(Math.floor(columns / tabSize)) + " ".repeat(columns % tabSize)
  );
}
