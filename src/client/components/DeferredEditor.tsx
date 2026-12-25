import { monacoTheme, useAnimationsEnabled, useAppearance } from "../appearance";
import { useCodeFont } from "../font-preferences";
import type { ComponentProps, ReactNode } from "react";
import Editor from "@monaco-editor/react";
import type * as Monaco from "monaco-editor/editor/editor.api.js";
import { DeferredContent, deferredModule } from "./DeferredContent";

// A board formula and a remote text file can both be the first editor opened.
const monacoModule = deferredModule(() => import("../configured-monaco").then(module => module.monaco));
export const loadedMonaco = monacoModule.current;
export const loadMonaco = monacoModule.load;

// Start loading alongside the request for a SQL document. A mounted editor
// owns the retry UI if the browser cannot fetch the chunk.
export function prepareSqlEditor() {
  void loadMonaco().catch(() => {});
}

export function getEditorModel(path: string) {
  const runtime = loadedMonaco();
  return runtime?.editor.getModel?.(runtime.Uri.parse(path));
}

export function disposeEditorModel(path: string) {
  getEditorModel(path)?.dispose();
}

export function MonacoHost({ children, fallback }: {
  children: (monaco: typeof Monaco) => ReactNode; fallback?: ReactNode;
}) {
  return <DeferredContent resource={monacoModule} fallback={fallback}>{children}</DeferredContent>;
}

export function DeferredEditor(props: ComponentProps<typeof Editor>) {
  const theme = monacoTheme(useAppearance());
  const animations = useAnimationsEnabled();
  const fontFamily = useCodeFont();
  return <MonacoHost fallback={props.loading}>{monaco =>
    <Editor
      {...props}
      options={{ fontFamily, cursorBlinking: animations ? "blink" : "solid", ...props.options }}
      theme={theme}
      onMount={(editor, api) => props.onMount?.(editor, api ?? monaco)}
    />
  }</MonacoHost>;
}
