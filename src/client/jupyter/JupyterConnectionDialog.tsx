import { useState } from "react";
import { PlugsConnected } from "@phosphor-icons/react";
import { Modal, Spinner } from "../components/UI";
import type { NotebookWorkspace } from "./useJupyterNotebook";

export function JupyterConnectionDialog({
  workspace,
  onClose,
  onConnected,
}: {
  workspace: NotebookWorkspace;
  onClose: () => void;
  onConnected: () => void;
}) {
  const [sshHost, setHost] = useState("");
  const [sshPort, setPort] = useState("");
  const [baseUrl, setUrl] = useState("http://127.0.0.1:8888/");
  const [token, setToken] = useState("");
  const [submitted, setSubmitted] = useState(false);
  const busy = workspace.busy === "connect";

  return (
    <Modal
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      dismissible={!busy}
      title="Подключить Jupyter по SSH"
      description="Miracle откроет SSH-туннель к JupyterLab или личному серверу JupyterHub."
    >
      <form
        onSubmit={async (event) => {
          event.preventDefault();
          setSubmitted(true);
          const connected = await workspace.connect({
            sshHost: sshHost.trim(),
            ...(sshPort ? { sshPort: Number(sshPort) } : {}),
            baseUrl: baseUrl.trim(),
            ...(token ? { token } : {}),
          });
          if (connected) onConnected();
        }}
      >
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
            Укажите адрес, доступный с SSH-хоста. Для JupyterHub включите путь
            /user/имя/ к запущенному серверу.
          </small>
        </label>
        <label>
          Токен Jupyter
          <input
            type="password"
            autoComplete="off"
            value={token}
            onChange={(event) => setToken(event.target.value)}
          />
        </label>
        <p className="jupyter-form-note">
          SSH использует ключи и настройки OpenSSH на машине, где запущен
          Miracle. Отпечаток хоста должен быть подтверждён в known_hosts.
        </p>
        {submitted && workspace.error && (
          <p className="jupyter-error" role="alert">
            {workspace.error}
          </p>
        )}
        <div className="modal-actions">
          <button type="submit" className="button primary" disabled={busy}>
            {busy ? <Spinner /> : <PlugsConnected size={16} />}{" "}
            {busy ? "Подключение…" : "Подключить"}
          </button>
        </div>
      </form>
    </Modal>
  );
}
