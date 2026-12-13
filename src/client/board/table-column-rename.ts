import "./table-column-rename.css";

/** Leave the measured caption in place while editing a draft above it. */
export function editTableColumnName(
  button: HTMLButtonElement,
  name: string,
  rename: (name: string) => boolean,
) {
  const input = button.ownerDocument.createElement("input");
  input.className = "table-column-rename nodrag nopan nokey";
  input.setAttribute("aria-label", `Название столбца ${name}`);
  input.autocomplete = "off";
  input.maxLength = 200;
  input.value = name;
  input.style.textAlign = button.style.textAlign;
  const finish = (commit: boolean, returnFocus: boolean) => {
    const next = input.value.trim();
    if (commit && next && next !== name && !rename(next) && returnFocus) {
      input.setAttribute("aria-invalid", "true");
      input.select();
      return;
    }
    input.removeEventListener("blur", blur);
    input.remove();
    if (returnFocus) button.focus({ preventScroll: true });
  };
  const blur = () => finish(true, false);
  input.addEventListener("blur", blur);
  input.addEventListener("input", () => input.removeAttribute("aria-invalid"));
  input.addEventListener("keydown", (event) => {
    event.stopPropagation();
    if (event.isComposing || (event.key !== "Escape" && event.key !== "Enter"))
      return;
    event.preventDefault();
    finish(event.key === "Enter", true);
  });
  for (const type of ["copy", "paste", "mousedown", "dblclick"])
    input.addEventListener(type, (event) => event.stopPropagation());
  button.after(input);
  input.focus({ preventScroll: true });
  input.select();
}
