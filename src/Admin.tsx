import { ChevronRight, Settings2 } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { invoke, isTauri } from "@tauri-apps/api/core";
import type { CatalogScope, RelationTarget } from "./catalog";
import { t, formats } from "./i18n";
import "./admin.css";
import { QueryMonitor, type Statement } from "./QueryMonitor";

export function report<T>(scope: CatalogScope, section: string, oid?: number) {
  return isTauri() ? invoke<T[]>("admin_report", { scope, section, oid }) : Promise.resolve([]);
}
export type SessionRow = {
  pid: number;
  username: string;
  app: string;
  state: string | null;
  seconds: number | null;
  age: number | null;
  sql: string | null;
  blockers: number[];
  wait: string | null;
  started: string;
  changed: string;
  allowed: boolean;
  cancel: boolean;
  terminate: boolean;
};
type Health = { capacity: number; connected: number; bytes: number; hit: number | null; waiting: number };
type Storage = RelationTarget & {
  bytes: number;
  rows: number;
  vacuum: string | null;
  analyze: string | null;
  index: string;
  scans: number;
  reads: number;
};
type Section = "activity" | "locks" | "health" | "tables" | "indexes" | "statements";
export function chains(row: SessionRow, rows: SessionRow[]): number[][] {
  const byPid = new Map(rows.map((item) => [item.pid, item]));
  const result: number[][] = [];
  function walk(pid: number, path: number[]) {
    const current = byPid.get(pid),
      next = [...path, pid];
    if (!current?.blockers.length || path.includes(pid) || next.length >= 32) {
      result.push(next);
      return;
    }
    for (const blocker of new Set(current.blockers)) {
      if (result.length >= 100) break;
      walk(blocker, next);
    }
  }
  walk(row.pid, []);
  return result;
}
function bytes(n: number) {
  const i = Math.min(4, Math.max(0, Math.floor(Math.log2(n || 1) / 10)));
  return formats().metric.format(n / 1024 ** i) + " " + ["B", "KiB", "MiB", "GiB", "TiB"][i];
}
function seconds(n: number | null) {
  return n == null ? "—" : formats().numbers.format(n) + " s";
}

export function Administration({
  scope,
  database,
  label,
  onOpen,
  onQuery,
}: {
  scope: CatalogScope;
  database: string;
  label: string;
  onOpen?: (r: RelationTarget) => void;
  onQuery?: (sql: string) => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [section, setSection] = useState<Section>();
  const [interval, setIntervalSeconds] = useState(5);
  const [refresh, setRefresh] = useState(0);
  const [snapshot, setSnapshot] = useState<{ sessions: SessionRow[]; health?: Health; storage: Storage[]; statements: Statement[]; at: Date; refresh: number; connectionId: string }>();
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [search, setSearch] = useState("");
  const [focus, setFocus] = useState<number>();
  const [target, setTarget] = useState<{ row: SessionRow; terminate: boolean }>();
  const [confirmation, setConfirmation] = useState("");
  const [sending, setSending] = useState(false);
  const tabs = {
    activity: t("Sessions"),
    locks: t("Locks"),
    health: t("Database health"),
    tables: t("Table storage"),
    indexes: t("Index usage"),
    statements: "Saci Performance",
  };
  const sessions = snapshot?.sessions ?? [],
    health = snapshot?.health;
  const active = sessions.filter((s) => s.state === "active");
  const old = sessions.filter((s) => (s.age ?? 0) >= 300);
  const locked = sessions.filter((s) => s.blockers.length);
  const involved = new Set(locked.flatMap((s) => [s.pid, ...s.blockers]));
  function change(key: Section) {
    if (section === key) {
      setRefresh((n) => n + 1);
      return;
    }
    setSection(key);
    setSearch("");
    setFocus(undefined);
    setSnapshot(undefined);
    setError("");
    setNotice("");
    if (!dialog.current?.open) dialog.current?.showModal();
  }
  useEffect(() => {
    if (!section || target) return;
    let stopped = false,
      timer: number | undefined;
    const key = section;
    async function load() {
      try {
        const storage = key === "tables" || key === "indexes";
        const [rows, summary, objects, statements] = await Promise.all([
          storage || key === "statements" ? [] : report<SessionRow>(scope, "activity"),
          key === "health" ? report<Health>(scope, "health") : [],
          storage ? report<Storage>(scope, key) : [],
          key === "statements" ? report<Statement>(scope, key) : [],
        ]);
        if (!stopped) {
          setSnapshot({ sessions: rows, health: summary[0], storage: objects, statements, at: new Date(), refresh, connectionId: scope.connectionId });
          setError("");
        }
      } catch (e) {
        if (!stopped) {
          setError(String(e));
          setSnapshot(undefined);
        }
      } finally {
        if (!stopped && interval) timer = window.setTimeout(load, interval * 1000);
      }
    }
    void load();
    return () => {
      stopped = true;
      window.clearTimeout(timer);
    };
  }, [scope, section, refresh, interval, target]);
  async function send() {
    if (!target || sending || !isTauri()) return;
    const { row, terminate } = target;
    setSending(true);
    try {
      await invoke("admin_signal", {
        scope,
        action: { pid: row.pid, started: row.started, changed: row.changed, terminate, database, confirmation },
      });
      setNotice(t("Signal sent to PID {0}.", row.pid));
    } catch (e) {
      setNotice(String(e));
    } finally {
      setSending(false);
      setTarget(undefined);
    }
  }
  const matches = (fields: unknown[]) => fields.join(" ").toLocaleLowerCase().includes(search.toLocaleLowerCase());
  const visible = sessions.filter(
    (s) =>
      (section !== "locks" || involved.has(s.pid)) &&
      (section !== "health" || old.includes(s) || active.includes(s)) &&
      matches([s.pid, s.username, s.app, s.sql, s.state]),
  );
  return (
    <>
      <details className="admin-links">
        <summary><ChevronRight size={12}/><Settings2 size={14}/>{t("Administration")}</summary>
        {Object.entries(tabs).map(([key, title]) => (
          <button type="button" key={key} onClick={() => change(key as Section)}>
            {title}
          </button>
        ))}
      </details>
      <dialog
        ref={dialog}
        className="cell-dialog admin-dialog"
        aria-label={t("Administration")}
        onCancel={(e) => {
          if (sending || target) {
            e.preventDefault();
            if (!sending) setTarget(undefined);
          }
        }}
        onClose={() => {
          setSection(undefined);
          setSnapshot(undefined);
          setTarget(undefined);
          setSearch("");
        }}
      >
        <div className="cell-dialog-header">
          <h2>
            {t("Administration")} · {label}
          </h2>
          <button className="button button-secondary" disabled={sending} onClick={() => dialog.current?.close()}>
            {t("Close")}
          </button>
        </div>
        {target ? (
          <form
            className="signal"
            onSubmit={(e) => {
              e.preventDefault();
              void send();
            }}
          >
            <h3>
              {target.terminate ? t("Terminate session") : t("Cancel query")} · PID {target.row.pid}
            </h3>
            <p>
              {target.row.username} · {target.row.app} · {target.row.state} · {target.row.started}
            </p>
            <pre>{target.row.sql}</pre>
            <p>
              {target.terminate
                ? t("Disconnects this client and rolls back uncommitted work.")
                : t("Interrupts the running query and may abort its transaction.")}
            </p>
            <label>
              {t("Type {0} to confirm", database + " " + target.row.pid)}{" "}
              <input autoFocus value={confirmation} onChange={(e) => setConfirmation(e.target.value)} />
            </label>
            <div className="dialog-actions">
              <button
                type="button"
                className="button button-secondary"
                disabled={sending}
                onClick={() => setTarget(undefined)}
              >
                {t("Back")}
              </button>
              <button
                className="button button-cancel"
                disabled={sending || confirmation !== database + " " + target.row.pid}
              >
                {t("Confirm")}
              </button>
            </div>
          </form>
        ) : (
          <>
            <nav>
              {Object.entries(tabs).map(([key, title]) => (
                <button key={key} aria-pressed={section === key} onClick={() => change(key as Section)}>
                  {title}
                </button>
              ))}
            </nav>
            <div className="admin-controls">
              <input
                type="search"
                placeholder={t("Filter")}
                aria-label={t("Filter")}
                value={search}
                onChange={(e) => setSearch(e.target.value)}
              />
              <label>
                {t("Auto refresh")}{" "}
                <select value={interval} onChange={(e) => setIntervalSeconds(+e.target.value)}>
                  {[0, 2, 5, 15, 30, 60].map((n) => (
                    <option key={n} value={n}>
                      {n ? n + " s" : t("Off")}
                    </option>
                  ))}
                </select>
              </label>
              <button onClick={() => setRefresh((n) => n + 1)}>{t("Refresh")}</button>
              <small>{snapshot?.at.toLocaleTimeString()}</small>
            </div>
            {notice && <p role="status">{notice}</p>}
            {section === "statements" && (error || snapshot?.connectionId === scope.connectionId) ? (
              <QueryMonitor key={scope.connectionId} scope={scope} snapshot={snapshot ?? { at: new Date(0), statements: [], refresh }} search={search} error={error}
                onOpen={onQuery && ((sql) => { dialog.current?.close(); onQuery(sql); })} />
            ) : error ? (
              <p role="alert">{error}</p>
            ) : !snapshot || snapshot.connectionId !== scope.connectionId ? (
              <p>{t("Loading…")}</p>
            ) : (
              <>
                {health && (
                  <div className="health-stats">
                    {[
                      [t("Server connections"), health.connected + " / " + health.capacity],
                      [t("Running queries"), active.length],
                      [t("Idle"), sessions.filter((s) => s.state === "idle").length],
                      [
                        t("Idle in transaction"),
                        sessions.filter((s) => s.state?.startsWith("idle in transaction")).length,
                      ],
                      [t("Transactions ≥ 5 min"), old.length],
                      [t("Blocked sessions"), locked.length],
                      [t("Waiting locks"), health.waiting],
                      [t("Database size"), bytes(health.bytes)],
                      [t("Cache hit ratio"), health.hit == null ? "—" : health.hit + "%"],
                    ].map(([k, v]) => (
                      <div key={k}>
                        <small>{k}</small>
                        <strong>{v}</strong>
                      </div>
                    ))}
                  </div>
                )}
                {section === "locks" && (
                  <div className="chain-list">
                    <p>{t("Waiting PID → blocking PID")}</p>
                    <small>{t("Up to 100 paths per session, 32 levels each.")}</small>
                    {locked.flatMap((s) =>
                      chains(s, sessions).map((path) => (
                        <div key={path.join("-")}>
                          {path.map((pid, i) => (
                            <span key={i}>
                              {i > 0 && " → "}
                              <button
                                onClick={() => {
                                  setSearch("");
                                  setFocus(pid);
                                }}
                              >
                                {pid || t("Prepared transaction")}
                              </button>
                            </span>
                          ))}
                        </div>
                      )),
                    )}
                  </div>
                )}
                {section === "tables" || section === "indexes" ? (
                  <div className="admin-scroll">
                    <table>
                      <thead>
                        <tr>
                          <th>{t("Table")}</th>
                          {section === "indexes" && <th>{t("Index")}</th>}
                          <th>{t("Size")}</th>
                          {section === "indexes" ? (
                            <>
                              <th>{t("Scans")}</th>
                              <th>{t("Entries read")}</th>
                            </>
                          ) : (
                            <>
                              <th>{t("Estimated rows")}</th>
                              <th>Vacuum</th>
                              <th>Analyze</th>
                            </>
                          )}
                        </tr>
                      </thead>
                      <tbody>
                        {snapshot.storage
                          .filter((r) => matches([r.schema, r.name, r.index]))
                          .map((r, i) => (
                            <tr key={i}>
                              <td>
                                <button
                                  disabled={!onOpen}
                                  onClick={() => {
                                    dialog.current?.close();
                                    onOpen?.({ schema: r.schema, name: r.name });
                                  }}
                                >
                                  {r.schema}.{r.name}
                                </button>
                              </td>
                              {section === "indexes" && <td>{r.index}</td>}
                              <td>{bytes(r.bytes)}</td>
                              {section === "indexes" ? (
                                <>
                                  <td>{r.scans}</td>
                                  <td>{r.reads}</td>
                                </>
                              ) : (
                                <>
                                  <td>{r.rows}</td>
                                  <td>{r.vacuum ?? "—"}</td>
                                  <td>{r.analyze ?? "—"}</td>
                                </>
                              )}
                            </tr>
                          ))}
                      </tbody>
                    </table>
                  </div>
                ) : (
                  <>
                    <small>{t("Current database · Query or state duration · Restricted fields may be hidden.")}</small>
                    <div className="admin-scroll">
                      <table>
                        <thead>
                          <tr>
                            <th>PID</th>
                            <th>
                              {t("User")} / {t("Application")}
                            </th>
                            <th>{t("State")}</th>
                            <th>{t("Duration")}</th>
                            <th>{t("Transaction")}</th>
                            <th>{t("Current or last SQL")}</th>
                            <th>{t("Actions")}</th>
                          </tr>
                        </thead>
                        <tbody>
                          {visible.map((s) => (
                            <tr
                              key={s.pid}
                              data-hot={s.pid === focus || s.state?.startsWith("idle in transaction")}
                              ref={(el) => {
                                if (el && s.pid === focus) el.scrollIntoView({ block: "nearest" });
                              }}
                            >
                              <td>{s.pid}</td>
                              <td>
                                {s.username}
                                <br />
                                {s.app}
                              </td>
                              <td>
                                {s.state === "idle in transaction"
                                  ? t("Idle in transaction")
                                  : s.state === "idle"
                                    ? t("Idle")
                                    : s.state === "active"
                                      ? t("Active")
                                      : (s.state ?? "—")}
                                <br />
                                <small>{s.wait}</small>
                              </td>
                              <td>{seconds(s.seconds)}</td>
                              <td>{seconds(s.age)}</td>
                              <td>
                                <pre>{s.sql ?? "—"}</pre>
                              </td>
                              <td>
                                {s.allowed &&
                                  [false, true].map(
                                    (terminate) =>
                                      (terminate ? s.terminate : s.cancel && s.state === "active") && (
                                        <button
                                          key={String(terminate)}
                                          onClick={() => {
                                            setConfirmation("");
                                            setTarget({ row: s, terminate });
                                          }}
                                        >
                                          {terminate ? t("Terminate session") : t("Cancel query")}
                                        </button>
                                      ),
                                  )}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                      {!visible.length && <p>{t("No matching sessions.")}</p>}
                    </div>
                  </>
                )}
              </>
            )}
          </>
        )}
      </dialog>
    </>
  );
}
