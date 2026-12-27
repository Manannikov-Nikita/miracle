// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { ErrorBox, Toasts } from "../src/client/components/UI";

let root: Root;
let host: HTMLDivElement;
beforeEach(() => {
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

describe("error explanation and full diagnostics", () => {
  it.each(["[]\n[]", '["n"]\n["UInt8"]\n[1]'])("shows three engine lines without ClickHouse headers %s", async (headers) => {
    const body = "Code: 62. DB::Exception: Syntax error\nSELECT (\n       ^\nExpected expression";
    const error = "Ошибка в синтаксисе SQL.\n\nClickHouse HTTP 400: " + headers + "\n" + JSON.stringify([body]);
    await act(async () => root.render(createElement(ErrorBox, { context: "query", error })));
    const preview = "Code: 62. DB::Exception: Syntax error\nSELECT (\n       ^";
    expect(host.querySelector("pre")?.textContent).toBe(preview);
    expect(host.querySelector(".error-title, .error-hint")).toBeNull();
    const toggle = host.querySelector("button")!;
    await act(async () => toggle.click());
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    expect(host.querySelector("pre")?.textContent).toBe(body);
    await act(async () => toggle.click());
    expect(host.querySelector("pre")?.textContent).toBe(preview);
  });

  it("leaves short Trino messages intact without redundant details", async () => {
    const body = "line 1:4: mismatched input '('.\nExpected expression";
    const error = "Trino\nSYNTAX_ERROR\nCode: 1\n" + body;
    await act(async () => root.render(createElement(ErrorBox, { context: "query", error })));
    expect(host.textContent).toBe(body);
    expect(host.querySelector("button, details")).toBeNull();
  });

  it("keeps the original SQL message open when the toast expires", async () => {
    const message = "Binder Error\nLINE 1\nSELECT invalid\n       ^";
    const item = { id: 1, tone: "error", context: "query" as const, message };
    const onDismiss = vi.fn();
    await act(async () => root.render(createElement(Toasts, { items: [item], onDismiss })));
    expect(host.querySelector("pre")?.textContent).toBe("Binder Error\nLINE 1\nSELECT invalid");
    await act(async () => host.querySelector<HTMLButtonElement>(".sql-error-toggle")!.click());
    await act(async () => root.render(createElement(Toasts, { items: [], onDismiss })));
    expect(document.querySelector('[role="dialog"] pre')?.textContent).toBe(message);
    expect(document.querySelector('[role="dialog"] .error-hint')).toBeNull();
  });

  it("explains a Codex configuration failure before opening technical details", async () => {
    const message =
      "Не удалось проверить конфигурацию Codex. Проверьте совместимость версии CLI с настройками config.toml и командой профиля Miracle.\n" +
      "invalid configuration: unknown variant `ultra` in model_reasoning_effort";
    for (const props of [
      { children: message },
      { error: { message, code: "AGENT_CONFIGURATION_INVALID" } },
    ]) {
      await act(async () => root.render(createElement(ErrorBox, props)));
      expect(host.querySelector(".error-title")?.textContent).toBe(
        "Не удалось проверить настройки Codex.",
      );
      expect(host.querySelector(".error-hint")?.textContent).toContain(
        "совместимый CLI",
      );
      expect(host.querySelector("details")?.open).toBe(false);
      expect(host.querySelector("details pre")?.textContent).toContain(
        "unknown variant `ultra`",
      );
    }
  });

  it("shows a specific cause and correction with complete collapsed diagnostics", async () => {
    const details =
      "ClickHouse HTTP 401: AUTHENTICATION_FAILED\n" +
      "diagnostic line\n".repeat(300);
    await act(async () =>
      root.render(
        createElement(ErrorBox, {
          error: {
            message: "Connection rejected",
            code: "CONNECTION_AUTH",
            details,
          },
          context: "connection",
        }),
      ),
    );
    expect(host.textContent).toContain(
      "Сервер не принял имя пользователя или пароль.",
    );
    expect(host.textContent).toContain("Проверьте имя пользователя и пароль");
    const disclosure = host.querySelector("details")!;
    expect(disclosure.open).toBe(false);
    expect(disclosure.querySelector("summary")!.textContent).toBe(
      "Полный текст ошибки",
    );
    expect(disclosure.querySelector("pre")!.textContent).toContain(details);
    await act(async () => disclosure.querySelector("summary")!.click());
    expect(disclosure.open).toBe(true);
    await act(async () =>
      root.render(createElement(ErrorBox, { error: "ENOTFOUND" })),
    );
    expect(host.querySelector("details")!.open).toBe(false);
  });

  it("retains operation-specific actions without re-running them on disclosure", async () => {
    const retry = vi.fn();
    await act(async () =>
      root.render(
        createElement(ErrorBox, {
          children: "getaddrinfo ENOTFOUND warehouse.test",
          title: "Не удалось загрузить таблицу.",
          actions: createElement("button", { onClick: retry }, "Повторить"),
        }),
      ),
    );
    expect(host.textContent).toContain("Не удалось загрузить таблицу.");
    await act(async () => host.querySelector("summary")!.click());
    expect(retry).not.toHaveBeenCalled();
    await act(async () => host.querySelector("button")!.click());
    expect(retry).toHaveBeenCalledOnce();
  });

  it("keeps error details readable when the originating toast expires", async () => {
    const message = "DB::Exception: SYNTAX_ERROR at position 42\nSELECT (";
    await act(async () =>
      root.render(
        createElement(Toasts, {
          items: [{ id: 1, message, tone: "error" }],
          onDismiss: vi.fn(),
        }),
      ),
    );
    expect(host.textContent).toContain("Ошибка в синтаксисе SQL.");
    expect(host.textContent).not.toContain("position 42");
    const more = [...host.querySelectorAll("button")].find(
      (b) => b.textContent === "Подробнее",
    )!;
    await act(async () => more.click());
    expect(document.querySelector('[role="dialog"] pre')!.textContent).toBe(
      message,
    );
    await act(async () =>
      root.render(createElement(Toasts, { items: [], onDismiss: vi.fn() })),
    );
    expect(document.querySelector('[role="dialog"] pre')!.textContent).toBe(
      message,
    );
    await act(async () =>
      (
        document.querySelector(
          '[role="dialog"] [aria-label="Закрыть"]',
        ) as HTMLButtonElement
      ).click(),
    );
    expect(document.querySelector('[role="dialog"]')).toBeNull();
  });
});
