import { useEffect, useId, useState } from "react";
import { sqlEditorItems } from "./settings-items";
import { datePlaceholder } from "../../shared/date-batch";
import { saveDateAlias, useDateAlias } from "../date-alias-preference";

export default function DateAliasSetting() {
  const alias = useDateAlias();
  const [draft, setDraft] = useState(alias);
  const [message, setMessage] = useState("");
  const id = useId();
  useEffect(() => setDraft(alias), [alias]);
  return (
    <form className="date-alias-setting" onSubmit={(event) => {
      event.preventDefault();
      try {
        setDraft(saveDateAlias(draft));
        setMessage("Алиас сохранён.");
      } catch (error) {
        setMessage(error instanceof Error ? error.message : "Не удалось сохранить алиас.");
      }
    }}>
      <label htmlFor={id}>{sqlEditorItems.alias}</label>
      <div>
        <input id={id} value={draft} maxLength={68} spellCheck={false}
          onChange={(event) => { setDraft(event.target.value); setMessage(""); }} />
      </div>
      <div className="settings-save">
        <button type="submit" className="button primary">Сохранить</button>
      </div>
      <p className="color-settings-note">Для запуска по диапазону дат используйте <code>{datePlaceholder(alias)}</code>. Алиас сохраняется в этом браузере.</p>
      {message && <p role="status">{message}</p>}
    </form>
  );
}
