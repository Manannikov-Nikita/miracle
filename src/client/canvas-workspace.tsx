import {
  useContext,
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
  type ReactNode,
  type Ref,
} from "react";
import type {
  Board,
  BoardKind,
  BoardSummary,
  ResultSet,
} from "../shared/types";
import type { BoardFragment } from "./board/clipboard";
import { api } from "./api";
import { CanvasContext } from "./canvas-workspace-context";
import {
  type CanvasCreation,
  createCanvasDocument,
  prepareCanvasCreation,
  readPresentationTemplate,
} from "./board/create-canvas-document";
import { ErrorBox, Modal, Spinner } from "./components/UI";
import { Select } from "./components/Select";
import type { CanvasSearchTarget } from "../shared/canvas-search-text";
import type { CanvasTool, ShapeDrawing } from "./board/canvas-tools";

export type CanvasDestination = {
  kind: BoardKind;
  boardId: string;
  slideId?: string;
};
type Point = { x: number; y: number };
export type CanvasTabSaveState = "clean" | "dirty" | "saving" | "conflict" | "recovery";
export interface CanvasHandle {
  currentDocument?(): Board["document"] | undefined;
  tabSaveState?(): CanvasTabSaveState;
  requestRecoveryClose?(trigger: HTMLElement): void;
  save?(): Promise<void>;
  flush?(): Promise<void>;
  acceptsToolPoint?(point: Point): boolean;
  previewTool?(drag: {
    tool: CanvasTool;
    point: Point;
    snap: boolean;
    drawing?: ShapeDrawing | "aim";
  } | null): void;
  toolAppearance?(): {
    zoom: number;
    presentation: boolean;
    background?: string;
  };
  createTool?(
    tool: CanvasTool,
    destination: CanvasDestination,
    point: Point,
    snap?: boolean,
    drawing?: ShapeDrawing,
  ): void;
  openSearchResult?(
    target: CanvasSearchTarget,
    options?: { signal?: AbortSignal; exact?: boolean },
  ): Promise<void>;
  ready?(): boolean;
  loading?(): boolean;
  active?(): boolean;
  visible?(): boolean;
  destination(): CanvasDestination | null;
  insertResult(
    result: ResultSet,
    destination: CanvasDestination | null,
    actionId?: string,
  ): Promise<void>;
  insertFragment(
    fragment: BoardFragment,
    destination: CanvasDestination | null,
    position?: Point,
    actionId?: string,
  ): Promise<void>;
  containsPoint(point: Point): boolean;
  presentationSlides?(): Board["document"]["slides"];
  thumbnailSlideAt?(point: Point): string | undefined;
  screenToCanvas(point: Point): Point;
}

/** Routes one user action to the document captured before layout/focus changes. */
export class CanvasWorkspace {
  private canvases = new Map<
    string,
    { kind: BoardKind; handle: CanvasHandle }
  >();
  private preferred = new Map<BoardKind, CanvasHandle>();
  private listeners = new Set<() => void>();
  private searchNavigation?: AbortController;
  private attempts = new Map<string, { id: string; pending?: Promise<void> }>();
  constructor(
    private callbacks: {
      onOpen(
        kind: BoardKind,
        boardId?: string,
        signal?: AbortSignal,
        append?: boolean,
      ): void | Promise<void>;
      documentTabs?: boolean;
      onTransfer(fragment: BoardFragment): void;
    },
  ) {}
  register(kind: BoardKind, handle: CanvasHandle, documentId?: string) {
    const key = documentId ?? kind;
    this.canvases.set(key, { kind, handle });
    this.changed();
    return () => {
      if (this.canvases.get(key)?.handle !== handle) return;
      this.canvases.delete(key);
      if (this.preferred.get(kind) === handle) this.preferred.delete(kind);
      this.changed();
    };
  }
  subscribe = (notify: () => void) => {
    this.listeners.add(notify);
    return () => { this.listeners.delete(notify); };
  };
  changed() {
    for (const { kind, handle } of this.canvases.values())
      if (handle.active?.()) this.preferred.set(kind, handle);
    for (const notify of this.listeners) notify();
  }
  getCanvas(kind: BoardKind, boardId?: string) {
    if (boardId) {
      const match = this.canvases.get(boardId);
      if (match?.kind === kind) return match.handle;
      const bootstrap = this.canvases.get(kind)?.handle;
      return this.callbacks.documentTabs ? undefined : bootstrap;
    }
    const canvases = [...this.canvases.values()]
      .filter((item) => item.kind === kind)
      .map((item) => item.handle);
    return (
      canvases.find((handle) => handle.active?.()) ??
      canvases.find(
        (handle) =>
          handle.visible?.() !== false && this.preferred.get(kind) === handle,
      ) ??
      canvases.find((handle) => handle.visible?.() !== false) ??
      this.preferred.get(kind) ??
      canvases[0]
    );
  }
  private waitForHandle(
    kind: BoardKind,
    boardId?: string,
    signal?: AbortSignal,
    includeFailed = false,
  ) {
    const ready = () => {
      const handle = this.getCanvas(kind, boardId);
      return handle &&
        (handle.ready?.() !== false ||
          (includeFailed && handle.loading?.() === false))
        ? handle
        : undefined;
    };
    signal?.throwIfAborted();
    const available = ready();
    if (available) return Promise.resolve(available);
    return new Promise<CanvasHandle>((resolve, reject) => {
      const cleanup = () => {
        clearTimeout(timer);
        this.listeners.delete(check);
        signal?.removeEventListener("abort", cancel);
      };
      const check = () => {
        const handle = ready();
        if (handle) {
          cleanup();
          resolve(handle);
        }
      };
      const cancel = () => {
        cleanup();
        reject(signal?.reason);
      };
      const timer = setTimeout(() => {
        cleanup();
        reject(new Error("Не удалось открыть выбранный документ."));
      }, 15000);
      this.listeners.add(check);
      signal?.addEventListener("abort", cancel, { once: true });
    });
  }
  async waitForCanvas(kind: BoardKind, boardId: string, signal?: AbortSignal) {
    const handle = await this.waitForHandle(kind, boardId, signal, true);
    signal?.throwIfAborted();
    if (handle.destination()?.boardId !== boardId)
      throw new Error("Не удалось открыть выбранный документ.");
  }
  /** Return false when navigation must retain a local recovery tab. */
  async flushDocument(kind: BoardKind, boardId: string) {
    // A failed load never becomes ready. Once loading ends, let the document
    // check for pending changes or a recovery draft before closing the tab.
    const handle = await this.waitForHandle(kind, boardId, undefined, true);
    if (handle.tabSaveState?.() === "recovery") return false;
    if (!handle.flush) throw new Error("Сохранение документа недоступно.");
    try {
      await handle.flush();
    } catch (error) {
      if (handle.tabSaveState?.() !== "recovery") throw error;
      return false;
    }
    return handle.tabSaveState?.() !== "recovery";
  }
  toolTarget(point: Point) {
    return [...this.canvases.values()]
      .map((item) => item.handle)
      .find(
        (handle) =>
          handle.createTool &&
          handle.ready?.() !== false &&
          handle.visible?.() !== false &&
          handle.containsPoint(point) &&
          handle.acceptsToolPoint?.(point) !== false,
      );
  }
  createToolAt(tool: CanvasTool, point: Point, snap = true): boolean {
    const handle = this.toolTarget(point);
    const destination = handle?.destination();
    if (!handle || !destination) return false;
    // Keep this synchronous: the image picker requires the pointer-up activation.
    handle.createTool!(
      tool,
      structuredClone(destination),
      handle.screenToCanvas(point),
      snap,
    );
    return true;
  }
  open(
    kind: BoardKind,
    boardId?: string,
    signal?: AbortSignal,
    append?: boolean,
  ) {
    return this.callbacks.onOpen(kind, boardId, signal, append);
  }
  cancelSearchNavigation() {
    this.searchNavigation?.abort();
    this.searchNavigation = undefined;
  }
  async openSearchResult(
    target: CanvasSearchTarget,
    options: { signal?: AbortSignal; append?: boolean } = {},
  ) {
    this.cancelSearchNavigation();
    const controller = new AbortController();
    this.searchNavigation = controller;
    const signal = options.signal
      ? AbortSignal.any([controller.signal, options.signal])
      : controller.signal;
    signal.throwIfAborted();
    await this.open(target.kind, target.id, signal, options.append);
    signal.throwIfAborted();
    const handle = this.callbacks.documentTabs
      ? await this.waitForHandle(target.kind, target.id, signal)
      : this.getCanvas(target.kind);
    signal.throwIfAborted();
    if (!handle?.openSearchResult)
      throw new Error("Переход к документу ещё недоступен. Попробуйте снова.");
    await handle.openSearchResult(structuredClone(target), { signal });
    signal.throwIfAborted();
  }
  async addResult(kind: BoardKind, result: ResultSet, boardId?: string) {
    const previous = this.getCanvas(kind, boardId);
    let handle: CanvasHandle;
    let destination: CanvasDestination | null;
    if (this.callbacks.documentTabs) {
      // Capture the active slide before opening the tab changes focus. A newly
      // opened document must be loaded by its own controller before insertion.
      const captured = previous?.destination();
      destination = captured && (!boardId || captured.boardId === boardId) ? structuredClone(captured) : null;
      const targetId = boardId ?? destination?.boardId;
      await this.open(kind, targetId);
      handle = await this.waitForHandle(kind, targetId);
      if (targetId && handle.destination()?.boardId !== targetId)
        throw new Error("Выбранный документ недоступен.");
      destination ??= structuredClone(handle.destination());
    } else {
      handle = this.requireCanvas(kind);
      destination = structuredClone(handle.destination());
      this.open(kind);
    }
    await this.attempt(
      JSON.stringify(["result", kind, result.id, destination]),
      (actionId) => handle.insertResult(result, destination, actionId),
    );
  }
  transfer(fragment: BoardFragment) {
    this.callbacks.onTransfer(structuredClone(fragment));
  }
  private visiblePresentations() {
    return [...this.canvases.values()].filter(
      ({ kind, handle }) => kind === "presentation" && handle.visible?.() !== false,
    );
  }
  hasVisiblePresentation() {
    return this.visiblePresentations().length > 0;
  }
  async drop(fragment: BoardFragment, point: Point): Promise<boolean> {
    for (const { handle } of this.visiblePresentations()) {
      const slideId = handle.thumbnailSlideAt?.(point);
      if (!slideId && !handle.containsPoint(point)) continue;
      if (handle.ready?.() === false)
        throw new Error("Презентация ещё загружается.");
      const destination = structuredClone(handle.destination());
      if (slideId) {
        if (!destination) throw new Error("Слайд для вставки удалён.");
        destination.slideId = slideId;
      }
      // Coordinates in a thumbnail don't belong to the editor's viewport.
      // Omitting the position centers the entire fragment on the chosen slide.
      const position = slideId ? undefined : handle.screenToCanvas(point);
      await this.attempt(
        JSON.stringify(["fragment", fragment.copyId, destination, position]),
        (actionId) =>
          handle.insertFragment(
            structuredClone(fragment),
            destination,
            position,
            actionId,
          ),
      );
      return true;
    }
    return false;
  }
  async insertTransfer(
    fragment: BoardFragment,
    destination: CanvasDestination,
  ) {
    let handle: CanvasHandle;
    if (this.callbacks.documentTabs) {
      await this.open(destination.kind, destination.boardId);
      handle = await this.waitForHandle(destination.kind, destination.boardId);
    } else handle = this.requireCanvas(destination.kind);
    await this.attempt(
      JSON.stringify(["fragment", fragment.copyId, destination]),
      (actionId) =>
        handle.insertFragment(
          structuredClone(fragment),
          structuredClone(destination),
          undefined,
          actionId,
        ),
    );
  }
  private async attempt(
    key: string,
    insert: (actionId: string) => Promise<void>,
  ) {
    let attempt = this.attempts.get(key);
    if (attempt?.pending) return attempt.pending;
    if (!attempt) {
      attempt = { id: crypto.randomUUID() };
      this.attempts.set(key, attempt);
    }
    const entry = attempt;
    // Failed attempts retain their ID: retry reconciles the original mutation.
    entry.pending = insert(entry.id)
      .then(() => {
        if (this.attempts.get(key) === entry) this.attempts.delete(key);
      })
      .finally(() => {
        entry.pending = undefined;
      });
    return entry.pending;
  }
  private requireCanvas(kind: BoardKind) {
    const handle = this.getCanvas(kind);
    if (!handle || handle.ready?.() === false)
      throw new Error(
        "Область ещё загружается. Повторите добавление через несколько секунд.",
      );
    return handle;
  }
}

export const useCanvasWorkspace = () => useContext(CanvasContext);

export function CanvasWorkspaceProvider({
  children,
  workspaceId,
  onOpen,
  registryRef,
  documentTabs,
  onTransferOpen,
  onNotify,
}: {
  children: ReactNode;
  workspaceId: string;
  onOpen(
    kind: BoardKind,
    boardId?: string,
    signal?: AbortSignal,
    append?: boolean,
  ): void | Promise<void>;
  registryRef?: Ref<CanvasWorkspace>;
  documentTabs?: boolean;
  onTransferOpen(): void;
  onNotify(message: string, tone?: "error" | "success" | "info"): void;
}) {
  const callbacks = useRef({ onOpen, onTransferOpen, onNotify });
  callbacks.current = { onOpen, onTransferOpen, onNotify };
  const [fragment, setFragment] = useState<BoardFragment | null>(null);
  const transferTrigger = useRef<HTMLElement | null>(null);
  const [registry] = useState(
    () =>
      new CanvasWorkspace({
        documentTabs,
        onOpen: (kind, boardId, signal, append) =>
          callbacks.current.onOpen(kind, boardId, signal, append),
        onTransfer: (value) => {
          transferTrigger.current =
            document.activeElement instanceof HTMLElement
              ? document.activeElement
              : null;
          callbacks.current.onTransferOpen();
          setFragment(value);
        },
      }),
  );
  useImperativeHandle(registryRef, () => registry, [registry]);
  useEffect(() => () => registry.cancelSearchNavigation(), [registry]);
  return (
    <CanvasContext.Provider value={registry}>
      {children}
      {fragment && (
        <TransferPicker
          key={fragment.copyId}
          registry={registry}
          fragment={fragment}
          workspaceId={workspaceId}
          onClose={() => setFragment(null)}
          onNotify={onNotify}
          restoreFocus={() => {
            const trigger = transferTrigger.current;
            if (trigger?.isConnected && !trigger.closest("[inert],[hidden]"))
              trigger.focus();
          }}
        />
      )}
    </CanvasContext.Provider>
  );
}

function TransferPicker({
  registry,
  fragment,
  workspaceId,
  onClose,
  onNotify,
  restoreFocus,
}: {
  registry: CanvasWorkspace;
  fragment: BoardFragment;
  workspaceId: string;
  onClose(): void;
  onNotify(message: string, tone?: "error" | "success" | "info"): void;
  restoreFocus(): void;
}) {
  const [decks, setDecks] = useState<BoardSummary[]>([]);
  const [templates, setTemplates] = useState<BoardSummary[]>([]);
  const [templateId, setTemplateId] = useState("");
  const creation = useRef<CanvasCreation | null>(null);
  const [deckId, setDeckId] = useState("");
  const [slides, setSlides] = useState<Board["document"]["slides"]>();
  const [slideId, setSlideId] = useState("");
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>();
  const [newName, setNewName] = useState("Новая презентация");
  const [refresh, setRefresh] = useState(0);
  useEffect(() => {
    let live = true;
    api<BoardSummary[]>("/api/boards?kind=presentation")
      .then((catalog) => {
        if (!live) return;
        const items = catalog.filter(item => !item.isTemplate);
        setTemplates(catalog.filter(item => item.isTemplate));
        setTemplateId("");
        setDecks(items);
        const current = registry.getCanvas("presentation")?.destination();
        setDeckId((chosen) =>
          items.some((item) => item.id === chosen)
            ? chosen
            : items.some((item) => item.id === current?.boardId)
              ? current!.boardId
              : items[0]?.id || "",
        );
      })
      .catch((failure) => {
        if (live) setError(failure);
      })
      .finally(() => {
        if (live) setLoading(false);
      });
    return () => {
      live = false;
    };
  }, [registry, workspaceId, refresh]);
  useEffect(() => {
    let live = true;
    setSlides(undefined);
    setSlideId("");
    if (!deckId) return;
    // Open slides may be newer than the file when autosave is delayed or off.
    const handle = registry.getCanvas("presentation", deckId);
    const current = handle?.destination();
    const open = current?.boardId === deckId ? handle?.presentationSlides?.() : undefined;
    const showSlides = (items: Board["document"]["slides"]) => {
      if (!live) return;
      setSlides(items);
      setSlideId(items?.find(slide => slide.id === current?.slideId)?.id ?? items?.[0]?.id ?? "");
    };
    if (open) showSlides(open);
    else
      api<Board>(`/api/boards/${encodeURIComponent(deckId)}`)
        .then(value => showSlides(value.document.slides))
        .catch((failure) => {
          if (live) setError(failure);
        });
    return () => {
      live = false;
    };
  }, [deckId, registry, refresh]);
  async function create() {
    setBusy(true);
    setError(undefined);
    try {
      const source = templateId ? await readPresentationTemplate(templateId) : undefined;
      const request = creation.current = prepareCanvasCreation(
        creation.current, newName.trim() || "Новая презентация", source,
      );
      const created = await createCanvasDocument(
        "presentation", request.name, request.document, request.mutationId,
      );
      creation.current = null;
      setDecks((items) => [
        ...items,
        {
          id: created.id,
          name: created.name,
          revision: created.revision,
          updatedAt: created.updatedAt,
          kind: "presentation",
        },
      ]);
      setDeckId(created.id);
    } catch (failure) {
      setError(failure);
    } finally {
      setBusy(false);
    }
  }
  async function insert() {
    if (!slides || !slideId || busy) return;
    setBusy(true);
    setError(undefined);
    try {
      await registry.insertTransfer(fragment, {
        kind: "presentation",
        boardId: deckId,
        slideId,
      });
      onNotify("Блоки добавлены в презентацию", "success");
      onClose();
    } catch (failure) {
      setError(failure);
      setBusy(false);
    }
  }
  return (
    <Modal
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      title="Добавить в презентацию"
      dismissible={!busy}
      onCloseAutoFocus={(event) => {
        event.preventDefault();
        restoreFocus();
      }}
    >
      {error !== undefined && <ErrorBox error={error} />}
      <button
        className="text-button"
        aria-label="Обновить презентации и слайды"
        disabled={busy || loading}
        onClick={() => {
          setError(undefined);
          setRefresh((value) => value + 1);
        }}
      >
        Обновить список
      </button>
      {loading ? (
        <Spinner />
      ) : (
        <div className="canvas-transfer-fields">
          {!!decks.length && (
            <>
              <label>
                Презентация
                <Select
                  aria-label="Презентация"
                  value={deckId}
                  disabled={busy}
                  options={decks.map(({ id, name }) => ({
                    value: id,
                    label: name,
                  }))}
                  onValueChange={(id) => {
                    setError(undefined);
                    setDeckId(id);
                  }}
                />
              </label>
              <label>
                Слайд
                <Select
                  aria-label="Слайд"
                  value={slideId}
                  disabled={busy || !slides}
                  placeholder="Выберите слайд"
                  options={(slides ?? []).map((slide, index) => ({
                    value: slide.id,
                    label: `${index + 1}. ${slide.title}`,
                  }))}
                  onValueChange={setSlideId}
                />
              </label>
            </>
          )}
          <details open={!decks.length}>
            <summary>Новая презентация</summary>
            {templates.length > 0 && (
              <label>
                Шаблон
                <Select
                  aria-label="Шаблон"
                  disabled={busy}
                  value={templateId}
                  onValueChange={setTemplateId}
                  options={[
                    { value: "", label: "Пустая презентация" },
                    ...templates.map(({ id, name }) => ({ value: id, label: name })),
                  ]}
                />
              </label>
            )}
            <label>
              Название
              <input
                value={newName}
                maxLength={200}
                disabled={busy}
                onChange={(event) => setNewName(event.target.value)}
              />
            </label>
            <button
              className="button"
              disabled={busy || !newName.trim()}
              onClick={() => void create()}
            >
              Создать презентацию
            </button>
          </details>
          <div className="modal-actions">
            <button className="button" disabled={busy} onClick={onClose}>
              Отмена
            </button>
            <button
              className="button primary"
              disabled={busy || !slides || !slideId}
              onClick={() => void insert()}
            >
              {busy ? "Добавляем…" : "Добавить блоки"}
            </button>
          </div>
        </div>
      )}
    </Modal>
  );
}
