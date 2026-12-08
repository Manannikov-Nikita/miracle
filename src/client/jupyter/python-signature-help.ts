import { syntaxTree } from "@codemirror/language";
import { StateEffect, StateField } from "@codemirror/state";
import { EditorView, showTooltip, ViewPlugin, type Tooltip, type ViewUpdate } from "@codemirror/view";
import type { JupyterInspection } from "../../shared/jupyter";
import {
  activeParameter, inspectedSignatures, localCallSignature, pythonCallAt,
  type PythonCall, type PythonSignature,
} from "./python-call-signature";

export type InspectPython = (
  code: string, cursorPos: number, explicit: boolean, signal: AbortSignal,
) => Promise<JupyterInspection | null>;

const setTip = StateEffect.define<Tooltip | null>();
const tipField = StateField.define<Tooltip | null>({
  create: () => null,
  update(tip, tr) {
    for (const effect of tr.effects) if (effect.is(setTip)) return effect.value;
    return tip && tr.docChanged ? { ...tip, pos: tr.changes.mapPos(tip.pos) } : tip;
  },
  provide: field => showTooltip.from(field),
});

function signatureTooltip(pos: number, signature: PythonSignature, active: number): Tooltip {
  return {
    pos, above: true,
    create(view) {
      const doc = view.dom.ownerDocument;
      const dom = doc.createElement("div");
      dom.className = "miracle-python-signature";
      dom.setAttribute("role", "status");
      dom.setAttribute("aria-label", "Параметры вызова");
      dom.append(signature.callee + "(");
      signature.parameters.forEach((parameter, index) => {
        if (index) dom.append(", ");
        if (index === active) {
          const highlighted = doc.createElement("strong");
          highlighted.textContent = parameter;
          dom.append(highlighted);
        } else dom.append(parameter);
      });
      dom.append(")");
      return {
        dom,
        offset: { x: 0, y: 4 },
        positioned() {
          const current = dom.querySelector("strong");
          if (current && current.offsetTop > dom.clientHeight - current.offsetHeight)
            dom.scrollTop = current.offsetTop - dom.clientHeight + current.offsetHeight;
        },
      };
    },
  };
}

export function pythonSignatureHelp(inspect: InspectPython) {
  const plugin = ViewPlugin.fromClass(class {
    call: PythonCall | null = null;
    signatures: PythonSignature[] = [];
    request?: AbortController;
    timer?: ReturnType<typeof setTimeout>;
    display: { signature: PythonSignature; index: number; pos: number } | null = null;
    destroyed = false;
    constructor(readonly view: EditorView) {}

    stop() {
      clearTimeout(this.timer);
      this.request?.abort();
      this.request = undefined;
    }

    hide() {
      const visible = !!this.display || !!this.request;
      this.stop();
      this.signatures = [];
      this.render();
      return visible;
    }

    refresh(explicit = false, changedBeforeCall = false) {
      const call = this.view.hasFocus ? pythonCallAt(this.view.state) : null;
      const changed = this.call?.open !== call?.open || this.call?.callee !== call?.callee;
      this.call = call;
      if (!call) { this.hide(); return false; }
      if (!changed && !explicit && !changedBeforeCall) { this.render(); return true; }
      this.stop();
      const local = localCallSignature(this.view.state, call);
      this.signatures = local ? [local] : [];
      this.render();
      if (local) return true;
      const controller = new AbortController();
      this.request = controller;
      this.timer = setTimeout(async () => {
        try {
          const reply = await inspect(call.callee, call.callee.length, explicit, controller.signal);
          if (!reply?.text || controller.signal.aborted) return;
          this.signatures = inspectedSignatures(reply.text, call.callee);
          this.render();
        } catch { /* Signature help is optional when the kernel is unavailable. */ }
        finally { if (this.request === controller) this.request = undefined; }
      }, explicit ? 0 : 140);
      return true;
    }

    render() {
      const call = this.call;
      const signature = call && (this.signatures.find(item => activeParameter(item, call) >= 0) ?? this.signatures[0]);
      const index = call && signature ? activeParameter(signature, call) : -1;
      const caret = this.view.state.selection.main.head;
      const pos = call ? Math.max(call.open, this.view.state.doc.lineAt(caret).from) : 0;
      if (this.display?.signature === (signature ?? undefined) && (!this.display ||
        (this.display.index === index && this.display.pos === pos))) return;
      const display = this.display = signature ? { signature, index, pos } : null;
      // Plugin updates run inside an editor transaction. Publish the native tooltip
      // afterwards, ignoring any superseded selection or destroyed editor.
      queueMicrotask(() => {
        if (!this.destroyed && this.display === display)
          this.view.dispatch({ effects: setTip.of(display && signatureTooltip(display.pos, display.signature, display.index)) });
      });
    }

    update(update: ViewUpdate) {
      if (!update.docChanged && !update.selectionSet && !update.focusChanged &&
          !update.transactions.some(tr => tr.reconfigured) && syntaxTree(update.startState) === syntaxTree(update.state)) return;
      const open = this.call?.open;
      this.refresh(false, open !== undefined && !!update.changes.touchesRange(0, open));
    }
    destroy() { this.destroyed = true; this.stop(); }
  });
  return {
    extension: [tipField, plugin],
    open: (view: EditorView) => view.plugin(plugin)?.refresh(true) ?? false,
    close: (view: EditorView) => view.plugin(plugin)?.hide() ?? false,
  };
}
