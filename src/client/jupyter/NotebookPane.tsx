import type { ReactNode } from "react";
import {
  Code,
  FloppyDisk,
  Notebook,
  Play,
  Plus,
  Stop,
  X,
} from "@phosphor-icons/react";
import { IconButton, Spinner } from "../components/UI";
import { NotebookOutputs } from "./NotebookOutputs";
import { PythonCellEditor } from "./PythonCellEditor";
import { sourceText, type NotebookWorkspace } from "./useJupyterNotebook";
import "./notebook.css";

export function NotebookPane({
  workspace,
  active,
  onSelect,
  children,
}: {
  workspace: NotebookWorkspace;
  active: boolean;
  onSelect: (notebook: boolean) => void;
  children: ReactNode;
}) {
  const { document, connection, dirty, busy, runningCell, kernelName, error } =
    workspace;
  const readOnly = document?.writable === false;
  return (
    <div className="jupyter-editor-stack">
      {document && (
        <div
          className="jupyter-document-tabs"
          role="group"
          aria-label="Редакторы"
        >
          <button
            type="button"
            aria-pressed={!active}
            onClick={() => onSelect(false)}
          >
            <Code size={14} /> Файлы и SQL
          </button>
          <button
            type="button"
            aria-pressed={active}
            onClick={() => onSelect(true)}
            title={document.path}
          >
            <Notebook size={14} />
            <span>{document.name}</span>
            {dirty && <i aria-label="Есть несохранённые изменения">●</i>}
          </button>
          <IconButton
            label="Закрыть ноутбук"
            disabled={!!busy}
            onClick={() => void workspace.closeNotebook()}
          >
            <X size={14} />
          </IconButton>
        </div>
      )}
      <div className="jupyter-sql-host" hidden={active}>
        {children}
      </div>
      {document && active && connection && (
        <section
          className="jupyter-notebook"
          aria-label={document.path}
          onKeyDown={(event) => {
            if (
              (event.metaKey || event.ctrlKey) &&
              event.key.toLowerCase() === "s"
            ) {
              event.preventDefault();
              void workspace.save();
            }
          }}
        >
          <header className="jupyter-kernel-bar">
            <div className="jupyter-kernel-select">
              <label htmlFor="jupyter-kernel">
                Ядро Python · {connection.host}
              </label>
              <select
                id="jupyter-kernel"
                value={kernelName}
                disabled={!!busy || !connection.kernels.length}
                onChange={(event) =>
                  void workspace.chooseKernel(event.target.value)
                }
              >
                {!connection.kernels.length && (
                  <option value="">Нет ядер Python</option>
                )}
                {connection.kernels.map((spec) => (
                  <option key={spec.name} value={spec.name}>
                    {spec.displayName}
                  </option>
                ))}
              </select>
            </div>
            {busy === "execute" && (
              <IconButton
                label="Прервать выполнение"
                onClick={() => void workspace.interrupt()}
              >
                <Stop size={16} />
              </IconButton>
            )}
            <IconButton
              label="Сохранить ноутбук"
              disabled={!!busy || !dirty || readOnly}
              onClick={() => void workspace.save()}
            >
              {busy === "save" ? <Spinner /> : <FloppyDisk size={17} />}
            </IconButton>
          </header>
          {!connection.kernels.length && (
            <p className="jupyter-notice">
              Зарегистрируйте ipykernel из нужного Conda-окружения на удалённом
              сервере.
            </p>
          )}
          {readOnly && (
            <p className="jupyter-notice">Ноутбук открыт только для чтения.</p>
          )}
          {workspace.remoteNotice && (
            <div className="jupyter-notice" role="status">
              {workspace.remoteNotice}{" "}
              <button
                type="button"
                className="button small"
                disabled={!!busy}
                onClick={() => void workspace.reloadRemote()}
              >
                Загрузить версию с сервера
              </button>
            </div>
          )}
          {error &&
            ["kernel", "execute", "save", "close", "reload"].includes(
              workspace.errorKind ?? "",
            ) && (
              <p className="jupyter-error" role="alert">
                {error}
              </p>
            )}
          <div key={document.path} className="jupyter-cells">
            {document.content.cells.map((cell, index) => {
              const code = cell.cell_type === "code";
              const source = sourceText(cell.source);
              const title = document.name + " · ячейка " + (index + 1);
              return (
                <article
                  className="jupyter-cell"
                  key={cell.id ?? index}
                  aria-label={"Ячейка " + (index + 1)}
                >
                  <div className="jupyter-cell-heading">
                    <span>
                      {code
                        ? "Python"
                        : cell.cell_type === "markdown"
                          ? "Markdown"
                          : cell.cell_type}
                    </span>
                    {code && (
                      <>
                        <code aria-label="Номер выполнения">
                          [
                          {runningCell === index
                            ? "*"
                            : (cell.execution_count ?? " ")}
                          ]
                        </code>
                        <IconButton
                          label={"Выполнить ячейку " + (index + 1)}
                          title="Выполнить ячейку (Shift+Enter)"
                          disabled={!!busy || !kernelName}
                          onClick={() => void workspace.runCell(index)}
                        >
                          {runningCell === index ? (
                            <Spinner />
                          ) : (
                            <Play size={14} weight="fill" />
                          )}
                        </IconButton>
                      </>
                    )}
                  </div>
                  {code ? (
                    <PythonCellEditor
                      value={source}
                      label={"Исходный текст ячейки " + (index + 1)}
                      readOnly={!!busy || readOnly}
                      onChange={(value) => workspace.editCell(index, value)}
                      onRun={() => void workspace.runCell(index)}
                      onComplete={workspace.complete}
                    />
                  ) : (
                    <textarea
                      aria-label={"Исходный текст ячейки " + (index + 1)}
                      spellCheck={false}
                      readOnly={!!busy || readOnly}
                      rows={Math.min(
                        18,
                        Math.max(2, source.split("\n").length),
                      )}
                      value={source}
                      onChange={(event) =>
                        workspace.editCell(index, event.target.value)
                      }
                    />
                  )}
                  {code && !!cell.outputs?.length && (
                    <NotebookOutputs outputs={cell.outputs} title={title} />
                  )}
                </article>
              );
            })}
            {!readOnly && (
              <button
                type="button"
                className="button small jupyter-add-cell"
                disabled={!!busy}
                onClick={() => workspace.addCell()}
              >
                <Plus size={14} /> Ячейка Python
              </button>
            )}
          </div>
        </section>
      )}
    </div>
  );
}
