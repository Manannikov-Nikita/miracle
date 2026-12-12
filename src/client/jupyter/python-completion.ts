import {
  insertCompletionText,
  pickedCompletion,
  type Completion,
  type CompletionContext,
  type CompletionResult,
  type CompletionSource,
} from "@codemirror/autocomplete";
import {
  globalCompletion,
  localCompletionSource,
} from "@codemirror/lang-python";
import { syntaxTree } from "@codemirror/language";
import { sqlAtCursor, sqlCompletions } from "./notebook-sql";
import {
  isJupyterKeywordArgument,
  type JupyterCompletion,
  type JupyterCompletionItem,
} from "../../shared/jupyter";

type Request = (
  code: string,
  pos: number,
  explicit: boolean,
  signal: AbortSignal,
) => Promise<JupyterCompletion | null>;
const identifier = /^[\p{ID_Start}_][\p{ID_Continue}]*$/u;
const identifierPart = /^[\p{ID_Continue}]*$/u;

function isMember(context: CompletionContext) {
  const node = syntaxTree(context.state).resolveInner(context.pos, -1);
  return node.name === "PropertyName" || node.name === ".";
}

function suffixLength(context: CompletionContext) {
  const line = context.state.doc.lineAt(context.pos);
  return (
    line.text.slice(context.pos - line.from).match(/^[\p{ID_Continue}]+/u)?.[0]
      .length ?? 0
  );
}

// CodeMirror filters by the input through the caret. Applying an option also
// replaces the rest of the token, including an explicit range from IPython.
function withSuffix(option: Completion, length: number): Completion {
  if (!length) return option;
  const apply = option.apply ?? option.label;
  return {
    ...option,
    apply(view, completion, from, to) {
      if (typeof apply === "function")
        apply(view, completion, from, to + length);
      else
        view.dispatch({
          ...insertCompletionText(view.state, apply, from, to + length),
          annotations: pickedCompletion.of(completion),
        });
    },
  };
}

async function localPython(
  context: CompletionContext,
): Promise<CompletionResult | null> {
  if (context.state.readOnly) return null;
  const from = context.matchBefore(/[\p{ID_Continue}]+$/u)?.from ?? context.pos;
  // An empty, reusable result also prevents a fresh globals query from
  // disabling the member list on every keystroke.
  if (isMember(context)) return { from, options: [], validFor: identifierPart };
  const local = localCompletionSource(context);
  const globals = await globalCompletion(context);
  if (!local && !globals) return null;
  const locals = new Map(
    local?.options.map((option) => [option.label, option]),
  );
  const options = [
    ...Array.from(locals.values(), (option) => ({ ...option, boost: 10 })),
    ...(globals?.options ?? []).filter((option) => !locals.has(option.label)),
  ];
  const rest = suffixLength(context);
  return {
    from,
    options: options.map((option) => withSuffix(option, rest)),
    validFor: identifierPart,
  };
}

function completionType(
  item: JupyterCompletionItem | undefined,
  member: boolean,
) {
  switch (item?.type) {
    case "function":
    case "class":
    case "keyword":
    case "method":
      return item.type;
    case "param":
      return "parameter";
    case "module":
      return "namespace";
    case "instance":
    case "statement":
      return member ? "property" : "variable";
    default:
      return member ? "property" : "text";
  }
}

const descriptions = {
  function: "функция",
  method: "метод",
  class: "класс",
  namespace: "модуль",
  keyword: "ключевое слово",
  property: "атрибут",
  parameter: "параметр",
  variable: "переменная",
  text: "ядро",
};

export function pythonCompletions(request: Request) {
  let pending: AbortController | undefined;
  let hiddenFallbackNames = new Set<string>();
  const cancel = () => {
    pending?.abort();
    hiddenFallbackNames.clear();
  };
  const fallback: CompletionSource = async (context) => {
    const sql = sqlAtCursor(context);
    if (sql) return sqlCompletions(context, sql);
    const result = await localPython(context);
    if (!result) return null;
    // CodeMirror reads the options again when the second source arrives. Keep
    // offline options visible until the richer kernel entries are available.
    return {
      ...result,
      get options() {
        return hiddenFallbackNames.size
          ? result.options.filter(
              (option) => !hiddenFallbackNames.has(option.label),
            )
          : result.options;
      },
    };
  };
  const kernel: CompletionSource = async (context) => {
    hiddenFallbackNames.clear();
    if (
      context.state.readOnly ||
      sqlAtCursor(context) ||
      (!context.explicit && !context.matchBefore(/[.\p{ID_Continue}]+$/u))
    )
      return null;
    const node = syntaxTree(context.state).resolveInner(context.pos, -1);
    if (node.name === "Comment") return null;
    const controller = new AbortController();
    pending = controller;
    context.addEventListener("abort", () => controller.abort(), {
      onDocChange: true,
    });
    const code = context.state.doc.toString();
    try {
      // The hook can be waiting for a shared kernel startup that must outlive
      // this particular popup. Free CodeMirror to start a new query on Escape.
      const abandoned = new Promise<null>((resolve) =>
        controller.signal.addEventListener("abort", () => resolve(null), {
          once: true,
        }),
      );
      const reply = await Promise.race([
        request(code, context.pos, context.explicit, controller.signal),
        abandoned,
      ]);
      if (
        !reply ||
        controller.signal.aborted ||
        context.aborted ||
        !reply.matches.length ||
        !Number.isInteger(reply.cursorStart) ||
        !Number.isInteger(reply.cursorEnd) ||
        reply.cursorStart < 0 ||
        reply.cursorStart > context.pos ||
        reply.cursorEnd < context.pos ||
        reply.cursorEnd > code.length
      )
        return null;

      const member = isMember(context);
      const local = member ? null : await localPython(context);
      if (controller.signal.aborted || context.aborted) return null;
      const known = new Map(
        local?.options.map((option) => [option.label, option]),
      );
      const metadata = new Map(reply.items?.map((item) => [item.text, item]));
      const rest = suffixLength(context);
      const kernelSuffix = reply.cursorEnd - context.pos;
      // IPython inserts the equals sign itself for keyword arguments. When
      // replacing an existing name, consume its assignment but preserve the value.
      const assignment = code.slice(context.pos + rest).match(/^[ \t]*=(?!=)/)?.[0].length ?? 0;
      let from = reply.cursorStart;
      const wordStart =
        context.matchBefore(/[\p{ID_Continue}]+$/u)?.from ?? context.pos;
      // Some kernels return the entire qualified name and a range that includes
      // its receiver. Show the member alone, preserving the original edit.
      const qualifier =
        member && from < wordStart ? code.slice(from, wordStart) : "";
      const qualified =
        qualifier && reply.matches.every((text) => text.startsWith(qualifier));
      if (qualified) from = wordStart;
      const prefix = code.slice(from, context.pos);
      const options: Completion[] = [];
      for (const text of new Set(reply.matches)) {
        const label = qualified ? text.slice(qualifier.length) : text;
        const item = metadata.get(text);
        const existing = known.get(label);
        if (!label || (existing && (!item || existing.type === "keyword")))
          continue;
        const namedArgument = isJupyterKeywordArgument(label);
        const type = namedArgument ? "parameter" : completionType(item, member);
        const suffix = namedArgument ? rest + assignment : identifier.test(label) ? rest : 0;
        options.push(
          withSuffix(
            {
              label,
              type,
              detail: item?.signature ?? descriptions[type],
              boost: namedArgument ? 40 : label.startsWith("_") && !prefix.startsWith("_") ? -5 : 20,
              sortText: String(options.length).padStart(4, "0"),
            },
            Math.max(kernelSuffix, suffix),
          ),
        );
      }
      hiddenFallbackNames = new Set(options.map((option) => option.label));
      // Python's local parser includes the unfinished name in an import as a
      // definition. CodeMirror ranks an exact match above longer kernel names.
      const exact = local && known.get(code.slice(local.from, context.pos));
      const replaced = code.slice(reply.cursorStart, reply.cursorEnd);
      if (
        exact &&
        (exact.apply ?? exact.label) === exact.label &&
        !exact.detail &&
        !exact.info &&
        reply.matches.some((match) => match && match !== replaced)
      )
        hiddenFallbackNames.add(exact.label);
      return {
        from,
        to: context.pos,
        options,
        // A narrower prefix is safe to filter locally. A broader prefix or
        // a truncated kernel response needs another completion request.
        validFor:
          reply.matches.length < 500 && identifierPart.test(prefix)
            ? (text) => text.startsWith(prefix) && identifierPart.test(text)
            : undefined,
      };
    } catch {
      return null;
    } finally {
      if (pending === controller) pending = undefined;
    }
  };
  return { sources: [fallback, kernel], cancel };
}
