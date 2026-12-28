import { useId, useRef, useState } from "react";

function tokenState(value: string) {
  const token = value.trim();
  return !token ? "empty" : /^[\x21-\x7e]{1,8192}$/.test(token) ? "valid" : "invalid";
}

export default function JupyterTokenRetryForm({
  hasToken,
  disabled,
  onRetry,
}: {
  hasToken: boolean;
  disabled: boolean;
  onRetry: (token: string) => void;
}) {
  const id = useId();
  const field = useRef<HTMLInputElement>(null);
  const [state, setState] = useState<ReturnType<typeof tokenState>>("empty");
  return (
    <form
      className="jupyter-token-retry"
      onSubmit={(event) => {
        event.preventDefault();
        const input = field.current;
        if (disabled || !input || tokenState(input.value) !== "valid") return;
        const token = input.value.trim();
        input.value = "";
        setState("empty");
        onRetry(token);
      }}
    >
      <label htmlFor={id}>{hasToken ? "Новый токен Jupyter" : "Токен Jupyter"}</label>
      <div>
        <input
          id={id}
          ref={field}
          type="password"
          autoComplete="new-password"
          spellCheck={false}
          required
          disabled={disabled}
          aria-describedby={id + "-hint"}
          aria-invalid={state === "invalid"}
          onChange={(event) => setState(tokenState(event.currentTarget.value))}
        />
        <button type="submit" className="button primary small" disabled={disabled || state !== "valid"}>
          Повторить подключение
        </button>
      </div>
      <small id={id + "-hint"} className="muted">
        {state === "invalid"
          ? "Используйте латинские буквы, цифры и знаки без пробелов. Максимум 8192 символа."
          : "Токен сохранится в профиле только после успешного подключения."}
      </small>
    </form>
  );
}
