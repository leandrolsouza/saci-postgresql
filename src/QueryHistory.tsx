import { t, formats } from "./i18n";
import { invoke } from "@tauri-apps/api/core";
import { AlertCircle, FilePlus2, RefreshCw, Trash2, X } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState, type FormEvent } from "react";
import type { ConnectionTarget } from "./ConnectionManager";
import { PanelAction } from "./QueryResults";

type HistoryConnection = { profileId: string | null; profileName: string | null; target: ConnectionTarget };
export type HistoryEntry = {
  id: string;
  connection: HistoryConnection;
  sql: string;
  elapsedMs: number;
  recordedAt: number;
  mode: "ai" | "query" | "explain" | "analyze" | "commit" | "rollback";
  status: "success" | "error" | "cancelled";
};
type History = { retentionDays: number; entries: HistoryEntry[] };

const modes = { ai:"Saci AI", query: "SQL", explain: "EXPLAIN", analyze: "EXPLAIN ANALYZE", commit: "Commit", rollback: "Rollback" };
const statuses = { get success() { return t("Success"); }, get error() { return t("Error"); }, get cancelled() { return t("Canceled"); } };

function labelFor({ profileName, target: { database, user, host, port } }: HistoryConnection) {
  return `${database} · ${profileName ?? `${user}@${host}:${port}`}`;
}

export const emptyFilter = { search:"", from:"", until:"", status:"", min:"", max:"", slow:false, group:false };
export function filterHistory(entries:HistoryEntry[], filters:typeof emptyFilter, key:(entry:HistoryEntry)=>string) {
  const start = filters.from ? new Date(filters.from+"T00:00:00").getTime() : -Infinity;
  const end = filters.until ? new Date(filters.until+"T23:59:59.999").getTime() : Infinity;
  const text = filters.search.trim().toLowerCase();
  const rows = entries.filter(e => e.recordedAt >= start && e.recordedAt <= end && (!filters.status || e.status === filters.status)
    && e.elapsedMs >= Number(filters.min) && (!filters.max || e.elapsedMs <= Number(filters.max)) && e.sql.toLowerCase().includes(text));
  if (filters.slow) rows.sort((a,b) => b.elapsedMs - a.elapsedMs);
  const counts = new Map<string,number>();
  const groups = new Map<string,string>();
  const results = rows.filter(entry => {
    if (!filters.group) return true;
    const id = JSON.stringify([key(entry), entry.mode, entry.sql]);
    const first = groups.get(id);
    if (first) { counts.set(first,(counts.get(first) ?? 1)+1); return false; }
    groups.set(id,entry.id);
    return true;
  });
  return { results, counts };
}

export function QueryHistory({ onPrune,initialConnection, connectionKey, onFavorite, onRestore, onClose }: {
  onPrune:()=>void;
  onFavorite: (entry: HistoryEntry) => void;
  initialConnection?: { key: string; label: string };
  connectionKey: (connection: HistoryConnection) => string;
  onRestore: (entry: HistoryEntry) => void;
  onClose: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const pending = useRef(false);
  const [history, setHistory] = useState<History>();
  const [selectedConnection, setSelectedConnection] = useState(initialConnection);
  const [selectedId, setSelectedId] = useState<string>();
  const [days, setDays] = useState("");
  const [busy, setBusy] = useState(true);
  const [confirmClear, setConfirmClear] = useState(false);
  const [error, setError] = useState("");
  const filter = selectedConnection?.key ?? "";

  useLayoutEffect(() => { dialog.current?.showModal(); }, []);
  useEffect(() => {
    let active = true;
    invoke<History>("list_query_history").then((loaded) => {
      if (!active) return;
      setHistory(loaded);
      setDays(String(loaded.retentionDays));
    }, (error) => { if (active) setError(String(error)); }).finally(() => { if (active) setBusy(false); });
    return () => { active = false; };
  }, []);

  const connections = new Map<string, string>();
  if (initialConnection) connections.set(initialConnection.key, initialConnection.label);
  if (selectedConnection) connections.set(selectedConnection.key, selectedConnection.label);
  for (const entry of history?.entries ?? []) {
    const key = connectionKey(entry.connection);
    if (!connections.has(key)) connections.set(key, labelFor(entry.connection));
  }
  const [filters,setFilters] = useState(emptyFilter);
  const {results:entries,counts} = filterHistory((history?.entries ?? []).filter(entry => !filter || connectionKey(entry.connection) === filter),
    filters,entry => connectionKey(entry.connection));
  const selected = entries.find((entry) => entry.id === selectedId) ?? entries[0];

  async function update(command: "list_query_history" | "set_query_history_retention" | "clear_query_history", args?: Record<string, unknown>) {
    if (busy || pending.current) return;
    pending.current = true;
    setBusy(true);
    setError("");
    try {
      const updated = await invoke<History>(command, args);
      if(command!=="list_query_history")onPrune();
      setHistory(updated);
      setDays(String(updated.retentionDays));
    } catch (error) {
      setError(String(error));
    } finally {
      pending.current = false;
      setBusy(false);
      setConfirmClear(false);
    }
  }

  function saveRetention(event: FormEvent) {
    event.preventDefault();
    void update("set_query_history_retention", { retentionDays: Number(days) });
  }

  return <dialog className="cell-dialog history-dialog" ref={dialog} aria-labelledby="history-title" onClose={onClose}>
    <header className="cell-dialog-header">
      <h2 id="history-title">{t("Query history")}</h2>
      <form method="dialog"><button className="icon-button" type="submit" aria-label={t("Close history")} title={t("Close")}><X size={17} aria-hidden="true" /></button></form>
    </header>
    <div className="history-toolbar">
      <label>{t("Connection")} <select aria-label={t("Connection")} value={filter} disabled={busy} onChange={(event) => {
        const key = event.target.value;
        setSelectedConnection(key ? { key, label: event.target.selectedOptions[0].text } : undefined);
        setConfirmClear(false);
      }}>
        <option value="">{t("All connections")}</option>
        {[...connections].map(([key, label]) => <option key={key} value={key}>{label}</option>)}
      </select></label>
      <PanelAction label={t("Refresh history")} icon={RefreshCw} disabled={busy} onClick={() => void update("list_query_history")} />
      <PanelAction label={t("Clear history")} icon={Trash2} disabled={busy || !entries.length} onClick={() => setConfirmClear(true)} />
    </div>
    <div className="history-filters">
      <input type="search" placeholder={t("Search SQL")} aria-label={t("Search SQL")} value={filters.search} onChange={e=>setFilters({...filters, search:e.target.value})}/>
      <select aria-label={t("Status")} value={filters.status} onChange={e=>setFilters({...filters,status:e.target.value})}>
        <option value="">{t("All statuses")}</option>
        {Object.entries(statuses).map(([key,label])=><option key={key} value={key}>{label}</option>)}
      </select>
      {(["from","until","min","max"] as const).map((key,i)=><label key={key}>{[t("From"),t("Until"),t("Min ms"),t("Max ms")][i]}
        <input type={i<2?"date":"number"} min={i<2?undefined:0} value={filters[key]} onChange={e=>setFilters({...filters,[key]:e.target.value})}/></label>)}
      <label><input type="checkbox" checked={filters.slow} onChange={e=>setFilters({...filters,slow:e.target.checked})}/>{t("Slowest first")}</label>
      <label><input type="checkbox" checked={filters.group} onChange={e=>setFilters({...filters,group:e.target.checked})}/>{t("Group repeated SQL")}</label>
      <button className="button button-secondary" onClick={()=>setFilters(emptyFilter)}>{t("Reset filters")}</button>
    </div>
    {confirmClear && <div className="transaction-notice history-confirm">
      <span>{filter ? t("Clear history for this connection?") : t("Clear history for all connections?")}</span>
      <button className="button button-secondary" type="button" disabled={busy || !entries.length} onClick={() => {
        if (filter && !selected) return;
        void update("clear_query_history", { connection: filter ? selected?.connection : null });
      }}>{t("Confirm clear")}</button>
      <button className="button button-secondary" type="button" disabled={busy} onClick={() => setConfirmClear(false)}>{t("Back")}</button>
    </div>}
    {error && <div className="error history-error" role="alert"><AlertCircle size={16} aria-hidden="true" />{error}</div>}
    {history && <form className="history-retention" onSubmit={saveRetention}>
      <label>{t("Retention in days")} <input type="number" min="0" max="365" step="1" required value={days} disabled={busy}
        onChange={(event) => setDays(event.target.value)} aria-describedby="history-retention-hint" /></label>
      <button type="submit" className="button button-secondary" disabled={busy || days === "" || Number(days) === history.retentionDays}>{t("Save retention")}</button>
      <small id="history-retention-hint">{t("Set to 0 to disable and clear query and performance history. Query history stores SQL locally.")}</small>
    </form>}
    {selected ? <div className="history-results">
      <ul className="history-entries" aria-label={t("Recorded queries")}>
        {entries.map((entry) => <li key={entry.id}>
          <button className="history-entry" type="button" aria-pressed={entry.id === selected.id} onClick={() => setSelectedId(entry.id)}>
            <code>{counts.has(entry.id) && counts.get(entry.id)+"× "}{entry.sql.trimStart().slice(0, 160).replace(/\s+/g, " ")}</code>
            <small>{formats().dates.format(entry.recordedAt)} · {modes[entry.mode]} · {formats().numbers.format(entry.elapsedMs)} ms</small>
            <small className="history-status" data-status={entry.status}>{statuses[entry.status]} · {labelFor(entry.connection)}</small>
          </button>
        </li>)}
      </ul>
      <div className="history-preview">
        <pre className="object-ddl" tabIndex={0} aria-label={t("Recorded SQL")}>{selected.sql}</pre>
        <button className="button button-secondary" disabled={busy} onClick={()=>onFavorite(selected)}>★ {t("Favorite")}</button>
        <button type="button" className="button button-primary" disabled={busy} onClick={() => onRestore(selected)}>
          <FilePlus2 size={16} aria-hidden="true" /> {t("Open in new query")}
        </button>
      </div>
    </div> : !error && <p className="empty-state" role="status">
      {!history ? t("Loading history…") : history.retentionDays === 0 ? t("History is disabled.") : t("No queries recorded for this selection.")}
    </p>}
  </dialog>;
}
