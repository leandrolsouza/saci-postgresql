import { createContext, useLayoutEffect, useRef, useState } from "react";
import { t } from "./i18n";

export type Policy = {
  environment: "unspecified" | "development" | "staging" | "production";
  readOnly: boolean; private: boolean; confirmChanges: boolean; requireName: boolean;
  retentionDays: number | null; maxSessions: number; timeoutSeconds: number; idleMinutes: number;
};
export const defaults: Policy = {
  environment: "unspecified", readOnly: false, private: false, confirmChanges: true,
  requireName: false, retentionDays: null, maxSessions: 0, timeoutSeconds: 0, idleMinutes: 0,
};

export function environmentLabel(p = defaults) {
  return { unspecified: "", development: t("Development"), staging: t("Staging"), production: t("Production") }[p.environment];
}
export function environmentColor(p = defaults) {
  return ({ unspecified: undefined, production: "red", staging: "amber", development: "green" } as const)[p.environment];
}
export function ProtectionFields({ policy = defaults, change }: { policy?: Policy; change: (value: Policy) => void }) {
  const checks = [
    ["readOnly", t("Read-only")], ["private", t("Private connection (no SQL history or tab recovery)")],
    ["confirmChanges", t("Confirm risky SQL")], ["requireName", t("Require database name for risky SQL")],
  ] as const;
  const limits = [
    ["retentionDays", t("History days (blank inherits global limit)"), 365],
    ["maxSessions", t("Query sessions"), 65535],
    ["timeoutSeconds", t("Statement timeout (seconds)"), 86400],
    ["idleMinutes", t("Release idle sessions (minutes)"), 65535],
  ] as const;
  return <details className="protection-fields">
    <summary>{t("Protection, privacy and limits")}</summary>
    <label>{t("Environment")}
      <select value={policy.environment} onChange={e => change({ ...policy, environment: e.target.value as Policy["environment"] })}>
        {(["unspecified","development","staging","production"] as const).map(environment =>
          <option value={environment} key={environment}>{environmentLabel({ ...policy, environment }) || t("Unspecified")}</option>)}
      </select>
    </label>
    {checks.map(([key, label]) => <label className="checkbox" key={key}>
      <input type="checkbox" checked={policy[key]} onChange={e => change({ ...policy, [key]: e.target.checked })}/>{label}
    </label>)}
    <p>{t("Private mode clears this profile’s history. Use PostgreSQL permissions to enforce read-only access.")}</p>
    {limits.map(([key,label,max]) => <label key={key}>{label}
      <input type="number" min="0" max={max} value={policy[key] ?? ""} onChange={e =>
        change({ ...policy, [key]: key === "retentionDays" && !e.target.value ? null : Number(e.target.value) })}/>
    </label>)}
    <p>{t("Zero disables each limit or history. Automatic release only applies to sessions without retained state.")}</p>
  </details>;
}

export type GridWork = { sessionId: number; count: number; saving: boolean; discard: () => void; review: () => void };
export const GridContext = createContext<{ id: number; work: Map<number, GridWork>; report: (id: number, count: number) => void } | null>(null);

export type Decision = "back" | "commit" | "rollback" | "continue" | "review";
type Prompt = {
  title: string; detail: string; actions: [Decision, string][]; requiredName?: string; sql?: string;
};
type Request = Prompt & { resolve: (answer: Decision) => void };

export function useProtectionDialog() {
  const [request, setRequest] = useState<Request>();
  const pending = useRef(false);
  function ask(prompt: Prompt): Promise<Decision> {
    if (pending.current) return Promise.resolve("back");
    pending.current = true;
    return new Promise(resolve => setRequest({ ...prompt, resolve: answer => {
      pending.current = false;
      setRequest(undefined);
      resolve(answer);
    }}));
  }
  return { ask, dialog: request && <ProtectionDialog request={request}/> };
}

export function ProtectionDialog({ request }: { request: Request }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [name, setName] = useState("");
  useLayoutEffect(() => {
    setName("");
    dialog.current?.showModal();
  }, [request]);
  return <dialog ref={dialog} className="cell-dialog protection-dialog" aria-labelledby="guard-title"
    onCancel={event => { event.preventDefault(); request.resolve("back"); }}>
    <h2 id="guard-title">{request.title}</h2>
    <p>{request.detail}</p>
    {request.sql && <pre>{request.sql}</pre>}
    {request.requiredName && <label>{t("Type the database name: {0}", request.requiredName)}
      <input autoComplete="off" value={name} onChange={event => setName(event.target.value)}/></label>}
    <div className="dialog-actions">
      <button type="button" className="button button-secondary" onClick={() => request.resolve("back")}>{t("Back")}</button>
      {request.actions.map(([action,label]) => <button key={action} type="button" className="button button-primary"
        disabled={!!request.requiredName && name !== request.requiredName} onClick={() => request.resolve(action)}>{label}</button>)}
    </div>
  </dialog>;
}
