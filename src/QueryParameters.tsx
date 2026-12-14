import { useLayoutEffect, useRef, useState } from "react";
import { t } from "./i18n";
import type { Field, Kind } from "./sqlParameters";

type Request = { fields: Field[]; remembered: boolean; finish: (fields?: Field[], remember?: boolean) => void };

export function useQueryParameters() {
  const cache = useRef(new Map<string, Map<string, Field[]>>());
  const [request, setRequest] = useState<Request>();
  function prompt(connection: string, sql: string, fields: Field[]) {
    const saved = cache.current.get(connection)?.get(sql);
    return new Promise<Field[] | undefined>(resolve => {
      setRequest({ fields: saved ?? fields, remembered: !!saved, finish(values, remember) {
        if (values) {
          if (remember) {
            const queries = cache.current.get(connection) ?? new Map<string, Field[]>();
            queries.set(sql, values);
            cache.current.set(connection, queries);
          } else cache.current.get(connection)?.delete(sql);
        }
        setRequest(undefined);
        resolve(values);
      } });
    });
  }
  return { prompt, forget: (connection: string) => cache.current.delete(connection),
    dialog: request && <ParameterDialog request={request}/> };
}

function ParameterDialog({ request }: { request: Request }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [fields, setFields] = useState(request.fields);
  const [remember, setRemember] = useState(request.remembered);
  useLayoutEffect(() => {
    const modal = dialog.current!;
    modal.showModal();
    modal.querySelector<HTMLElement>(".parameter-value:not(:disabled)")?.focus();
    return () => modal.close();
  }, []);
  const types = { auto: t("Automatic"), text: t("Text"), number: t("Number"), date: t("Date"), boolean: t("Boolean") };
  return <dialog className="cell-dialog parameter-dialog" ref={dialog} aria-labelledby="parameters-title"
    onCancel={e => { e.preventDefault(); request.finish(); }}>
    <form autoComplete="off" onSubmit={e => { e.preventDefault(); request.finish(fields, remember); }}>
      <header className="cell-dialog-header"><div>
        <h2 id="parameters-title">{t("Query parameters")}</h2>
        <p>{t("Set a default in SQL, e.g. :limit/*number=50*/")}</p>
      </div></header>
      <div className="parameter-list">
        {fields.map(({ name, kind, value, nullable }, index) => {
          const change = (patch: Partial<Field>) => setFields(current =>
            current.map((field, i) => i === index ? { ...field, ...patch } : field));
          const props = { className: "parameter-value", "aria-label": name, value, disabled: nullable,
            onChange: (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => change({ value: e.target.value }) };
          return <div key={name} className="parameter-row">
            <code>:{name}</code>
            <select aria-label={t("Type of {0}", name)} value={kind} onChange={e => {
              const next = e.target.value as Kind;
              change({ kind: next, value: next === "boolean" && !["true","false"].includes(value) ? "" : value });
            }}>
              {Object.entries(types).map(([key,label]) => <option key={key} value={key}>{label}</option>)}
            </select>
            {kind === "boolean" ? <select {...props} required>
              <option value="" disabled>—</option>
              <option value="true">{t("True")}</option><option value="false">{t("False")}</option>
            </select> : <input {...props} type={kind === "auto" ? "text" : kind} step={kind === "number" ? "any" : undefined}
              required={kind === "number" || kind === "date"}/>}
            <label><input type="checkbox" aria-label={name + " NULL"} checked={nullable}
              onChange={e => change({ nullable: e.target.checked })}/>NULL</label>
          </div>;
        })}
      </div>
      <label><input type="checkbox" checked={remember} onChange={e => setRemember(e.target.checked)}/>
        {t("Remember values for this session")}</label>
      <div className="dialog-actions">
        <button type="button" className="button button-secondary" onClick={() => request.finish()}>{t("Cancel")}</button>
        <button type="submit" className="button button-primary">{t("Run")}</button>
      </div>
    </form>
  </dialog>;
}
