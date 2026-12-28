import { useId, useState } from "react";
import { ArrowLeft } from "@phosphor-icons/react";
import { parseJupyterAddress, type JupyterProfile } from "../../shared/jupyter";
import { api, json } from "../api";
import { ErrorBox, Spinner } from "../components/UI";

export function JupyterConnectionForm({
  profile,
  busy,
  onBusy,
  onBack,
  onSaved,
}: {
  profile?: JupyterProfile;
  busy: boolean;
  onBusy: (busy: boolean) => void;
  onBack: () => void;
  onSaved: () => void;
}) {
  const [name, setName] = useState(profile?.name ?? "");
  const [transport, setTransport] = useState(profile?.transport ?? "ssh");
  const transportName = useId();
  const direct = transport === "direct";
  const [sshHost, setHost] = useState(profile?.sshHost ?? "");
  const [sshPort, setPort] = useState(profile?.sshPort?.toString() ?? "");
  const [baseUrl, setUrl] = useState(
    profile?.baseUrl ?? "http://127.0.0.1:8888/",
  );
  const [token, setToken] = useState<{ value: string; address?: string }>();
  const [clearToken, setClearToken] = useState(false);
  const [error, setError] = useState<unknown>();
  function extractAddressToken(address: string) {
    try {
      const { baseUrl: cleanUrl, token: addressToken } = parseJupyterAddress(address.trim());
      if (addressToken === undefined) return false;
      setUrl(cleanUrl);
      setToken(current =>
        current?.value && current.address === undefined ? current
          : { value: addressToken, address: cleanUrl },
      );
      return true;
    } catch {
      // Leave incomplete or invalid addresses for normal form validation.
      return false;
    }
  }
  function changeAddress(address: string) {
    setUrl(address);
    setToken(current => {
      if (current?.address === undefined) return current;
      try {
        if (parseJupyterAddress(address.trim()).baseUrl === current.address)
          return current;
      } catch {
        // An incomplete address cannot carry a token from the previous one.
      }
      return undefined;
    });
  }
  return (
    <form
      className="connection-form"
      aria-busy={busy}
      onSubmit={async (event) => {
        event.preventDefault();
        if (busy) return;
        onBusy(true);
        setError(undefined);
        try {
          const address = direct
            ? parseJupyterAddress(baseUrl.trim())
            : { baseUrl: baseUrl.trim() };
          const manualToken = token?.address === undefined ? token?.value : undefined;
          const matchingToken = direct && token?.address === address.baseUrl
            ? token.value : undefined;
          if (direct) {
            setUrl(address.baseUrl);
            if (address.token !== undefined && !manualToken && !clearToken)
              setToken({ value: address.token, address: address.baseUrl });
          }
          await api(
            profile
              ? "/api/jupyter/profiles/" + profile.id
              : "/api/jupyter/profiles",
            {
              method: profile ? "PUT" : "POST",
              body: json({
                name: name.trim(),
                transport,
                sshHost: direct ? undefined : sshHost.trim(),
                sshPort: !direct && sshPort ? Number(sshPort) : undefined,
                baseUrl: address.baseUrl,
                token: clearToken ? "" : manualToken || (address.token ?? matchingToken),
              }),
            },
          );
          setToken(undefined);
          setClearToken(false);
          onSaved();
        } catch (reason) {
          setError(reason);
        } finally {
          onBusy(false);
        }
      }}
    >
      <fieldset className="connection-form-fields" disabled={busy}>
        <label>
          Название
          <input
            autoFocus
            required
            maxLength={120}
            value={name}
            onChange={(event) => setName(event.target.value)}
            placeholder="Например, Jupyter аналитики"
          />
        </label>
        <fieldset className="jupyter-transport-options">
          <legend>Способ подключения</legend>
          <label className="connection-checkbox">
            <input
              type="radio"
              name={transportName}
              checked={!direct}
              onChange={() => {
                setTransport("ssh");
                setToken(current => current?.address === undefined ? current : undefined);
              }}
            />
            SSH
          </label>
          <label className="connection-checkbox">
            <input
              type="radio"
              name={transportName}
              checked={direct}
              onChange={() => setTransport("direct")}
            />
            Прямое подключение
          </label>
        </fieldset>
        {!direct && <div className="form-row jupyter-ssh-fields">
          <label>
            SSH-хост
            <input
              value={sshHost}
              onChange={(event) => setHost(event.target.value)}
              required
              autoComplete="off"
              spellCheck={false}
              placeholder="user@host или SSH-алиас"
            />
          </label>
          <label>
            Порт SSH
            <input
              type="number"
              min="1"
              max="65535"
              value={sshPort}
              onChange={(event) => setPort(event.target.value)}
              placeholder="из SSH-конфига"
            />
          </label>
        </div>}
        <label>
          URL сервера Jupyter
          <input
            type="url"
            required
            spellCheck={false}
            autoComplete="off"
            value={baseUrl}
            onChange={(event) => changeAddress(event.target.value)}
            onBlur={(event) => {
              if (direct) extractAddressToken(event.currentTarget.value);
            }}
            onPaste={(event) => {
              if (direct && extractAddressToken(event.clipboardData.getData("text/plain")))
                event.preventDefault();
            }}
          />
          <small className="connection-option-hint">
            {direct
              ? "Укажите адрес, доступный с машины Miracle. Для удалённого Jupyter используйте HTTPS. Для локального Jupyter или проброса порта подойдёт HTTP на localhost. Ссылку с токеном можно вставить целиком."
              : "Для HTTP на SSH-хосте укажите localhost или 127.0.0.1 для IPv4, [::1] для IPv6. Если Jupyter слушает только IP сетевого интерфейса, укажите этот IP. При подключении Miracle проверит, что он принадлежит SSH-хосту. Для другой машины нужен HTTPS. Для JupyterHub добавьте путь /user/имя/."}
          </small>
        </label>
        <label>
          Токен Jupyter
          <input
            type="password"
            autoComplete="new-password"
            value={token?.value ?? ""}
            disabled={clearToken}
            onChange={(event) => setToken({ value: event.target.value })}
            placeholder={
              profile?.hasToken
                ? "Оставьте пустым, чтобы сохранить токен"
                : undefined
            }
          />
        </label>
        {profile?.hasToken && (
          <label className="connection-checkbox">
            <input
              type="checkbox"
              checked={clearToken}
              onChange={(event) => setClearToken(event.target.checked)}
            />
            Удалить сохранённый токен
          </label>
        )}
        {!direct && <p className="muted connection-option-hint">
          SSH использует ключи и настройки OpenSSH на машине, где запущен
          Miracle. При первом подключении можно добавить ключ сервера в
          known_hosts после сверки отпечатка с администратором.
        </p>}
      </fieldset>
      <div className="connection-form-footer">
        {error !== undefined && <ErrorBox error={error} />}
        <div className="modal-actions connection-form-actions">
          <button type="button" className="button" disabled={busy} onClick={onBack}>
            <ArrowLeft size={16} /> Назад
          </button>
          <button type="submit" className="button primary" disabled={busy}>
            {busy && <Spinner />} Сохранить
          </button>
        </div>
      </div>
    </form>
  );
}
