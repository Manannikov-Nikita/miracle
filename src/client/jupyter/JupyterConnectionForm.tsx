import { useState } from "react";
import { ArrowLeft } from "@phosphor-icons/react";
import type { JupyterProfile } from "../../shared/jupyter";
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
  const [sshHost, setHost] = useState(profile?.sshHost ?? "");
  const [sshPort, setPort] = useState(profile?.sshPort?.toString() ?? "");
  const [baseUrl, setUrl] = useState(
    profile?.baseUrl ?? "http://127.0.0.1:8888/",
  );
  const [token, setToken] = useState("");
  const [clearToken, setClearToken] = useState(false);
  const [error, setError] = useState<unknown>();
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
          await api(
            profile
              ? "/api/jupyter/profiles/" + profile.id
              : "/api/jupyter/profiles",
            {
              method: profile ? "PUT" : "POST",
              body: json({
                name: name.trim(),
                sshHost: sshHost.trim(),
                sshPort: sshPort ? Number(sshPort) : undefined,
                baseUrl: baseUrl.trim(),
                token: clearToken ? "" : token || undefined,
              }),
            },
          );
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
        <div className="jupyter-ssh-fields">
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
        </div>
        <label>
          URL сервера Jupyter
          <input
            type="url"
            required
            spellCheck={false}
            autoComplete="off"
            value={baseUrl}
            onChange={(event) => setUrl(event.target.value)}
          />
          <small>
            Для HTTP на SSH-хосте укажите localhost или 127.0.0.1 для IPv4,
            [::1] для IPv6. Если Jupyter слушает только IP сетевого интерфейса,
            укажите этот IP. При подключении Miracle проверит, что он принадлежит
            SSH-хосту. Для другой машины нужен HTTPS. Для JupyterHub добавьте
            путь /user/имя/.
          </small>
        </label>
        <label>
          Токен Jupyter
          <input
            type="password"
            autoComplete="new-password"
            value={token}
            disabled={clearToken}
            onChange={(event) => setToken(event.target.value)}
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
        <p className="jupyter-form-note">
          SSH использует ключи и настройки OpenSSH на машине, где запущен
          Miracle. Отпечаток хоста должен быть подтверждён в known_hosts.
        </p>
        {error !== undefined && <ErrorBox error={error} />}
        <div className="modal-actions connection-form-actions">
          <button type="button" className="button" onClick={onBack}>
            <ArrowLeft size={16} /> Назад
          </button>
          <button type="submit" className="button primary">
            {busy && <Spinner />} Сохранить
          </button>
        </div>
      </fieldset>
    </form>
  );
}
