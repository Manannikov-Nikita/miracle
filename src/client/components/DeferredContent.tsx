import { useEffect, useState, type ComponentType, type ReactNode } from "react";
import { ErrorBox, Spinner } from "./UI";

/** Each local module has one in-flight request shared across all mounted panes. */
export function deferredModule<T>(fetchModule: () => Promise<T>) {
  let value: T | undefined;
  let pending: Promise<T> | undefined;
  return {
    current: () => value,
    load: () => pending ??= fetchModule().then(loaded => {
      value = loaded;
      return loaded;
    }).catch((error: unknown) => {
      pending = undefined;
      throw error;
    }),
  };
}

export function DeferredContent<T>({ resource, fallback, children }: {
  resource: ReturnType<typeof deferredModule<T>>;
  fallback?: ReactNode;
  children: (value: T) => ReactNode;
}) {
  const [value, setValue] = useState(resource.current);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (value !== undefined || failed) return;
    let mounted = true;
    void resource.load().then(
      loaded => { if (mounted) setValue(() => loaded); },
      () => { if (mounted) setFailed(true); },
    );
    return () => { mounted = false; };
  }, [resource, value, failed]);
  if (value !== undefined) return children(value);
  if (failed) return (
    <ErrorBox>Не удалось загрузить редактор. <button type="button" onClick={() => setFailed(false)}>Повторить</button></ErrorBox>
  );
  return fallback ?? <div className="editor-loading" role="status"><Spinner /> Открываем редактор…</div>;
}

export function deferredDocument<Props extends object>(read: () => Promise<ComponentType<Props>>) {
  const resource = deferredModule(read);
  return function DocumentSurface(props: Props) {
    return <DeferredContent resource={resource}>{Document => <Document {...props} />}</DeferredContent>;
  };
}
