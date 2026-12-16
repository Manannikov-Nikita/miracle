import type * as Monaco from "monaco-editor/editor/editor.api.js";
import { validateSql } from "./sql-diagnostics";

const owner = "miracle-sql-validation";
type Editor = Pick<
  Monaco.editor.IStandaloneCodeEditor,
  "getModel" | "onDidChangeModel" | "onDidChangeModelContent" | "onDidDispose"
>;
type Api = {
  editor: Pick<typeof Monaco.editor, "setModelMarkers">;
  MarkerSeverity: Pick<typeof Monaco.MarkerSeverity, "Error" | "Warning">;
};
type Options = () => Parameters<typeof validateSql>[1];
type Model = Monaco.editor.ITextModel;
type View = { editor: Editor; getOptions: Options };
type ModelValidation = {
  views: Set<View>;
  hasMarkers: boolean;
  timer?: ReturnType<typeof setTimeout>;
};
// Monaco stores markers per model and owner, including across split views.
const validations = new WeakMap<Model, ModelValidation>();

/** Local advisory markers. Never mutates the buffer or initiates a query. */
export function attachSqlDiagnostics(
  editor: Editor,
  api: Api,
  getOptions: Options,
) {
  const view = { editor, getOptions };
  let model: Model | null = null;
  let disposed = false;
  const clear = (target: Model, state: ModelValidation) => {
    if (!state.hasMarkers) return;
    state.hasMarkers = false;
    if (!target.isDisposed()) api.editor.setModelMarkers(target, owner, []);
  };
  const leave = () => {
    if (!model) return;
    const state = validations.get(model);
    if (!state) return;
    state.views.delete(view);
    if (state.views.size) return;
    clearTimeout(state.timer);
    clear(model, state);
    validations.delete(model);
  };
  const schedule = (metadataOnly: boolean) => {
    if (disposed) return;
    const target = editor.getModel();
    if (target !== model) {
      leave();
      model = target;
    }
    if (!target || target.isDisposed()) return;
    const state = validations.get(target) ?? {
      views: new Set<View>(),
      hasMarkers: false,
      timer: undefined,
    };
    if (!state.views.has(view)) {
      state.views.add(view);
      if (state.views.size > 1) return;
      validations.set(target, state);
    }
    // Background schema pages must neither erase visible markers nor keep
    // postponing validation while the metadata cache is being populated.
    if (metadataOnly && state.timer !== undefined) return;
    if (!metadataOnly) clear(target, state);
    clearTimeout(state.timer);
    state.timer = setTimeout(() => {
      state.timer = undefined;
      if (target.isDisposed()) return;
      const current = state.views.has(view)
        ? view
        : state.views.values().next().value;
      if (!current || current.editor.getModel() !== target) return;
      const diagnostics = validateSql(target.getValue(), current.getOptions());
      if (!diagnostics.length) return clear(target, state);
      state.hasMarkers = true;
      api.editor.setModelMarkers(
        target,
        owner,
        diagnostics.map((diagnostic) => {
          const start = target.getPositionAt(diagnostic.start);
          const end = target.getPositionAt(diagnostic.end);
          return {
            startLineNumber: start.lineNumber,
            startColumn: start.column,
            endLineNumber: end.lineNumber,
            endColumn: end.column,
            message: diagnostic.message,
            source: "Предварительная проверка SQL",
            severity:
              diagnostic.severity === "error"
                ? api.MarkerSeverity.Error
                : api.MarkerSeverity.Warning,
          };
        }),
      );
    }, 350);
  };
  const refresh = () => schedule(false);
  const dispose = () => {
    if (disposed) return;
    disposed = true;
    leave();
    for (const subscription of subscriptions) subscription.dispose();
  };
  const subscriptions = [
    editor.onDidChangeModel(refresh),
    editor.onDidChangeModelContent(refresh),
    editor.onDidDispose(dispose),
  ];
  refresh();
  return { refresh, metadataChanged: () => schedule(true), dispose };
}
