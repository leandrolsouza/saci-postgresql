import { Check, Minus, RefreshCw, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { report } from "./Admin";
import type { CatalogScope, RelationTarget } from "./catalog";
import { ident, qualified } from "./gridTools";
import { t } from "./i18n";

const operations = ["SELECT", "INSERT", "UPDATE", "DELETE"] as const;
const privileges = [...operations, "USAGE", "CREATE"] as const;
type Privilege = typeof privileges[number];
export type Access = {
  name: string;
  schema: string;
  relation: string;
  login: boolean;
  connect: boolean;
  owner: boolean;
  superuser: boolean;
  rls: boolean;
  memberships: string[];
  effective: Privilege[];
  partial: Privilege[];
  grants: { privilege: Privilege; source: string | null }[];
};

function sources(row: Access, privilege: Privilege) {
  const labels = row.grants.filter(g => g.privilege === privilege).map(({ source }) =>
    source === null ? "PUBLIC" : source === row.name ? t("Direct") : t("Inherited from {0}", source));
  if (row.superuser) labels.push(t("Superuser"));
  if (row.partial.includes(privilege)) labels.push(t("Some columns"));
  return labels.join(" · ") || (row.effective.includes(privilege) ? t("Effective privilege") : "—");
}

function hasAccess(row: Access) {
  return row.effective.includes("USAGE") &&
    (row.partial.length > 0 || operations.some(p => row.effective.includes(p)));
}

function RoleEditor({ row, rows, onQuery }: {
  row: Access; rows: Access[]; onQuery?: (sql: string) => void;
}) {
  const [action, setAction] = useState("privilege");
  const [privilege, setPrivilege] = useState<Privilege>("SELECT");
  const [parent, setParent] = useState("");
  const [name, setName] = useState("");
  const [login, setLogin] = useState(false);
  const role = ident(row.name);
  const direct = (p: Privilege) => row.grants.some(g => g.privilege === p && g.source === row.name);
  function grantOrRevoke(subject: string, revoke: boolean) {
    return revoke ? `REVOKE ${subject} FROM ${role};` : `GRANT ${subject} TO ${role};`;
  }
  function preview() {
    switch (action) {
      case "privilege": {
        const object = privilege === "USAGE" || privilege === "CREATE"
          ? "SCHEMA " + ident(row.schema)
          : "TABLE " + qualified({ schema: row.schema, name: row.relation });
        return grantOrRevoke(privilege + " ON " + object, direct(privilege));
      }
      case "membership":
        return parent && grantOrRevoke(ident(parent), row.memberships.includes(parent));
      case "login":
        return "ALTER ROLE " + role + (row.login ? " NOLOGIN;" : " LOGIN;");
      case "new":
        return name.trim() && "CREATE ROLE " + ident(name) + (login ? " LOGIN;" : " NOLOGIN;");
      default:
        return "";
    }
  }
  const sql = preview();
  return <section className="permission-editor">
    <strong>{role}</strong>
    <small>{[row.owner && t("Owner"), row.superuser && t("Superuser"), row.login ? "LOGIN" : "NOLOGIN",
      row.connect ? "CONNECT" : t("No CONNECT")].filter(Boolean).join(" · ")}</small>
    <small>{t("Direct memberships")} · {row.memberships.map(ident).join(", ") || "—"}</small>
    <dl>{privileges.map(p => <div key={p}><dt>{p}</dt><dd>{sources(row,p)}</dd></div>)}</dl>
    <label>{t("Manage")}
      <select value={action} onChange={e => setAction(e.target.value)}>
        <option value="privilege">{t("Direct privilege")}</option>
        <option value="membership">{t("Role membership")}</option>
        <option value="login">{row.login ? t("Disable login") : t("Enable login")}</option>
        <option value="new">{t("New role or user")}</option>
      </select>
    </label>
    {action === "privilege" && <>
      <select aria-label={t("Direct privilege")} value={privilege} onChange={e => setPrivilege(e.target.value as Privilege)}>
        {privileges.map(p => <option key={p} value={p}>{direct(p) ? "REVOKE " : "GRANT "}{p}</option>)}
      </select>
      <small>{t("Revoking a direct grant does not remove inherited or PUBLIC privileges.")}</small>
    </>}
    {action === "membership" && <select aria-label={t("Role membership")} value={parent} onChange={e => setParent(e.target.value)}>
      <option value="">{t("Choose a role")}</option>
      {rows.filter(r => r !== row).map(r => <option key={r.name} value={r.name}>{r.name}</option>)}
    </select>}
    {action === "new" && <>
      <input aria-label={t("Role name")} placeholder={t("Role name")} value={name} onChange={e => setName(e.target.value)} />
      <label><input type="checkbox" checked={login} onChange={e => setLogin(e.target.checked)} /> LOGIN</label>
    </>}
    {action !== "privilege" && <small>{t("Role changes affect the entire cluster.")}</small>}
    {sql && <pre>{sql}</pre>}
    <button className="button button-primary" disabled={!sql || !onQuery} onClick={() => sql && onQuery?.(sql)}>
      {t("Open in SQL editor")}
    </button>
  </section>;

}

export function Permissions({ scope, target, close, onQuery }: {
  scope: CatalogScope; target: RelationTarget & { oid: number }; close: () => void; onQuery?: (sql: string) => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [rows, setRows] = useState<Access[]>();
  const [error, setError] = useState("");
  const [revision, refresh] = useState(0);
  const [search, setSearch] = useState("");
  const [onlyAccess, setOnlyAccess] = useState(false);
  const [selected, select] = useState("");
  const { connectionId, tabId } = scope;
  useEffect(() => { dialog.current?.showModal(); }, []);
  useEffect(() => {
    let active = true;
    setRows(undefined);
    setError("");
    report<Access>({ connectionId, tabId }, "permissions", target.oid).then(data => {
      if (!active) return;
      if (data[0]?.schema !== target.schema || data[0]?.relation !== target.name) {
        setError(t("Object changed. Refresh the catalog."));
      } else setRows(data);
    }, err => { if (active) setError(String(err)); });
    return () => { active = false; };
  }, [connectionId, tabId, target.oid, target.schema, target.name, revision]);
  const visible = rows?.filter(r => (!onlyAccess || hasAccess(r)) && r.name.toLowerCase().includes(search.toLowerCase()));
  const current = visible?.find(r => r.name === selected) ?? visible?.[0];
  return <dialog className="cell-dialog admin-dialog permissions" ref={dialog} onClose={close} aria-label={t("Permissions")}>
    <header className="cell-dialog-header">
      <div><h2>{t("Who has access to this table?")}</h2><p>{qualified(target)}</p></div>
      <button className="icon-button" aria-label={t("Close")} onClick={close}><X size={18}/></button>
    </header>
    <div className="admin-controls">
      <input type="search" aria-label={t("Filter roles")} placeholder={t("Filter roles")} value={search} onChange={e => setSearch(e.target.value)} />
      <label><input type="checkbox" checked={onlyAccess} onChange={e => setOnlyAccess(e.target.checked)} /> {t("Only with access")}</label>
      {rows && <small>{visible?.length} / {rows.length}</small>}
      <button onClick={() => refresh(n => n+1)}><RefreshCw size={14}/> {t("Refresh")}</button>
    </div>
    {error ? <p role="alert">{error}</p> : !rows ? <p role="status">{t("Loading…")}</p> : <>
      <small>{t("Effective privileges without SET ROLE. Table access requires schema USAGE. LOGIN and CONNECT are shown separately.")} {rows[0].rls && <strong>{t("RLS enabled. Policies may restrict rows.")}</strong>}</small>
      <div className="permission-layout">
        <div className="admin-scroll">
          <table><thead><tr><th>Role</th><th>USAGE</th>{operations.map(p => <th key={p}>{p}</th>)}</tr></thead>
            <tbody>{visible?.map(row => <tr key={row.name} data-hot={row === current} onClick={() => select(row.name)}>
              <td><button aria-pressed={row === current} onClick={() => select(row.name)}>{row.name}</button>
                {row.login && <small>LOGIN</small>}</td>
              {(["USAGE", ...operations] as const).map(p => {
                const blocked = p !== "USAGE" && !row.effective.includes("USAGE");
                const title = sources(row,p);
                return <td key={p} title={title}>
                  {row.effective.includes(p) ? <Check size={17} aria-label={title} className={blocked ? "" : "permission-ok"}/>
                    : row.partial.includes(p) ? <small>{t("Some columns")}</small> : <Minus size={14} aria-label="—"/>}
                  {blocked && title !== "—" && <small>{t("No USAGE")}</small>}
                </td>;
              })}
            </tr>)}</tbody>
          </table>
          {!current && <p role="status">{t("No matching roles.")}</p>}
        </div>
        {current && <RoleEditor key={current.name} row={current} rows={rows} onQuery={onQuery && (sql => { close(); onQuery(sql); })}/>}
      </div>
    </>}
  </dialog>;
}
