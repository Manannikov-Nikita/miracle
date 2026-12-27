// tqdm.notebook displays a widget once, then updates its three controls over
// IOPub. Only project their values to text. Never load a widget or render HTML.
type Fields = Record<string, unknown>;
function fields(value: unknown): value is Fields {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

interface Control {
  name: string;
  value?: string | number;
  max?: number;
  children?: string[];
  view?: ProgressView;
}
interface ProgressView {
  left: Control;
  bar: Control;
  right: Control;
  closed?: boolean;
  replaced?: boolean;
}

const maxModelId = 128;
const modelPrefix = "IPY_MODEL_";

// Inspect only a short, single-line meter. Keep the two counters disjoint
// so malformed output cannot repeatedly rescan the same suffix.
function isMeter(text: unknown) {
  return typeof text === "string" && text.length <= 4096 &&
    /(?:\d{1,3}%\|[^|\n]*\| [^\s/]+\/[^\s/]+|(?:^|\s)\d[\w.]{0,30}) \[\d+:\d\d/.test(text);
}

function caption(value: unknown) {
  return typeof value === "string" ? value.replace(/\u2007/g, " ")
    .replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"')
    .replace(/&#x27;/g, "'").replace(/&amp;/g, "&") : "";
}

function progressText({ left, bar, right }: ProgressView) {
  const prefix = caption(left.value), suffix = caption(right.value);
  if (!suffix) return;
  // An iterable without a known total uses a dummy maximum of 1.
  if (suffix.includes("/?")) return prefix.trimEnd() + suffix;
  if (!bar.max || bar.max < 0 || typeof bar.value !== "number") return;
  const filled = Math.floor(Math.max(0, Math.min(1, bar.value / bar.max)) * 20);
  return prefix + "|" + "█".repeat(filled) + " ".repeat(20 - filled) + "|" + suffix;
}

export class JupyterProgress {
  private controls = new Map<string, Control>();
  private views = new Map<Fields, ProgressView>();
  private active?: ProgressView;

  receive(type: string, content: Fields) {
    const { comm_id: id, data } = content;
    if (typeof id !== "string" || id.length > maxModelId) return;
    let control = this.controls.get(id);
    if (type === "comm_close") {
      // leave=False closes the container instead of leaving a final result.
      if (control?.name === "HBoxModel" && control.view) control.view.closed = true;
      this.controls.delete(id);
      return;
    }
    if (!fields(data) || !fields(data.state)) return;
    const state = data.state;
    if (type === "comm_open") {
      const name = state._model_name;
      if (content.target_name !== "jupyter.widget" || state._model_module !== "@jupyter-widgets/controls" ||
          typeof name !== "string" || !["HTMLModel", "FloatProgressModel", "IntProgressModel", "HBoxModel"].includes(name) ||
          this.controls.size >= 512) return;
      control = { name };
      if (name === "HBoxModel" && Array.isArray(state.children) && state.children.length === 3 &&
          state.children.every(child => typeof child === "string" &&
            child.length <= modelPrefix.length + maxModelId && child.startsWith(modelPrefix))) {
        control.children = state.children.map(child => child.slice(modelPrefix.length));
      }
      this.controls.set(id, control);
    } else if (data.method !== "update") return;
    if (!control) return;
    if (typeof state.value === "string") control.value = state.value.slice(0, 1024);
    else if (typeof state.value === "number" && Number.isFinite(state.value)) control.value = state.value;
    if (typeof state.max === "number" && Number.isFinite(state.max)) control.max = state.max;
    if (control.view && !control.view.replaced) this.active = control.view;
  }

  display(data: unknown) {
    this.active = undefined;
    if (!fields(data) || this.views.size >= 128) return;
    const widget = data["application/vnd.jupyter.widget-view+json"];
    if (!fields(widget) || typeof widget.model_id !== "string" || widget.model_id.length > maxModelId) return;
    // A regular HBox can have identical children. Require tqdm's initial
    // text meter, including the no-total form "0it [00:00, ?it/s]".
    const box = this.controls.get(widget.model_id);
    if (!box?.children || !isMeter(data["text/plain"])) return;
    const [left, bar, right] = box.children.map(id => this.controls.get(id));
    if (left?.name !== "HTMLModel" || right?.name !== "HTMLModel" ||
        (bar?.name !== "FloatProgressModel" && bar?.name !== "IntProgressModel")) return;
    const view = { left, bar, right };
    box.view = left.view = bar.view = right.view = this.active = view;
    this.views.set(data, view);
  }

  replace(data: unknown) {
    if (!fields(data)) return;
    const view = this.views.get(data);
    if (view) view.replaced = true;
    this.views.delete(data);
  }

  preview() {
    if (this.active && !this.active.closed) return progressText(this.active);
  }

  clear() {
    this.active = undefined;
    for (const control of this.controls.values()) control.view = undefined;
    this.views.clear();
  }

  finish(outputs: Fields[]) {
    if (!this.views.size) return outputs;
    return outputs.filter(({ data }) => {
      if (!fields(data)) return true;
      const view = this.views.get(data);
      if (!view) return true;
      if (view.closed) return false;
      const text = progressText(view);
      if (text) data["text/plain"] = text;
      return true;
    });
  }
}
