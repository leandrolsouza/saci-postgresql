import { Channel, invoke, isTauri } from "@tauri-apps/api/core";
import { X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { CatalogScope, CompletionCatalog } from "./catalog";
import type { ConnectionTarget } from "./ConnectionManager";
import { formats, t } from "./i18n";
import "./backup.css";

const pages = { dump: "Create backup", restore: "Restore backup", history: "Operation history" } as const;
const modes = { full: "Structure and data", structure: "Structure only", data: "Data only" } as const;
type Mode = keyof typeof modes;
type Archive = { id: string; file: string; entries: [number, string][] };
type RecordItem = { at: number; file: string; mode: Mode; restore: boolean; count: number; success: boolean };
type Item = { id: number; label: string; schema?: string; table?: string };

function Objects({ items, selected, change }: {
  items: Item[]; selected: Set<number>; change: (ids: Set<number>) => void;
}) {
  const [limit, setLimit] = useState(200);
  const [filter, setFilter] = useState("");
  const visible = items.filter(item => item.label.toLowerCase().includes(filter.toLowerCase()));
  return <>
    <div className="backup-row">
      <input type="search" placeholder={t("Filter objects")} aria-label={t("Filter objects")}
        value={filter} onChange={event => setFilter(event.target.value)} />
      <span>{t("Selected items: {0}", selected.size)}</span>
    </div>
    <div className="backup-items">
      {visible.slice(0, limit).map(item => <label key={item.id} className="checkbox">
        <input type="checkbox" checked={selected.has(item.id)} onChange={event => {
          const next = new Set(selected);
          if (event.target.checked) next.add(item.id);
          else next.delete(item.id);
          change(next);
        }} />{item.label}
      </label>)}
      {visible.length > limit && <button className="button button-secondary" onClick={() => setLimit(limit + 200)}>{t("More objects")}</button>}
      {!visible.length && <p>{t("No matching objects.")}</p>}
    </div>
    <small>{t("Include required dependencies in the selection.")}</small>
  </>;
}

export function BackupDialog({ scope, target, quick, close, refresh }: {
  scope: CatalogScope; target: ConnectionTarget; quick: boolean; close: () => void; refresh: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const started = useRef(false);
  const [page, setPage] = useState<keyof typeof pages>("dump");
  const [mode, setMode] = useState<Mode>("full");
  const [compression, setCompression] = useState(6);
  const [subset, setSubset] = useState("all");
  const [catalog, setCatalog] = useState<CompletionCatalog>();
  const [archive, setArchive] = useState<Archive>();
  const [selected, setSelected] = useState(new Set<number>());
  const [confirmation, setConfirmation] = useState("");
  const [history, setHistory] = useState<RecordItem[]>();
  const [error, setError] = useState("");
  const [result, setResult] = useState("");
  const [busy, setBusy] = useState(false);
  const [stage, setStage] = useState("");
  const [seconds, setSeconds] = useState(0);
  const restoring = page === "restore";
  const desktop = isTauri();

  useEffect(() => {
    const node = dialog.current!;
    node.showModal();
    if (desktop && quick && !started.current) {
      started.current = true;
      void run();
    }
    return () => node.close();
  }, []);
  useEffect(() => {
    if (archive && desktop) {
      return () => { void invoke("release_archive", { id: archive.id }).catch(console.error); };
    }
  }, [archive, desktop]);
  useEffect(() => {
    if (!busy) return;
    const start = Date.now();
    const timer = setInterval(() => setSeconds(Math.floor((Date.now() - start) / 1000)), 1000);
    return () => clearInterval(timer);
  }, [busy]);
  useEffect(() => {
    if (!desktop) return;
    let live = true;
    const fail = (e: unknown) => { if (live) setError(String(e)); };
    if (page === "history") {
      invoke<RecordItem[]>("backup_history", { scope }).then(data => live && setHistory(data), fail);
    } else if (page === "dump" && subset !== "all" && !catalog) {
      invoke<CompletionCatalog>("completion_catalog", { scope }).then(data => live && setCatalog(data), fail);
    }
    return () => { live = false; };
  }, [page, subset, scope.connectionId, scope.tabId]);

  const schemas = new Map(catalog?.schemas.filter(s => !["pg_catalog", "information_schema"].includes(s.name))
    .map(s => [s.oid, s.name]));
  const items: Item[] = busy || subset === "all" ? [] : restoring ? archive?.entries.map(([id, label]) => ({ id, label })) ?? []
    : subset === "schemas" ? Array.from(schemas, ([id, schema]) => ({ id, label: schema, schema }))
    : catalog?.relations.filter(r => schemas.has(r.schemaOid) && ["r", "p", "f"].includes(r.kind))
      .map(r => ({ id: r.oid, label: schemas.get(r.schemaOid) + "." + r.name, schema: schemas.get(r.schemaOid), table: r.name })) ?? [];

  function resetSelection(value = "all") {
    if (value === "entries") setMode("full");
    setSubset(value);
    setSelected(new Set());
    setResult("");
    setError("");
    setConfirmation("");
  }

  async function inspect() {
    setBusy(true);
    setSeconds(0);
    setStage(t("Reading archive…"));
    resetSelection();
    try {
      const next = await invoke<Archive | null>("inspect_archive");
      if (next) setArchive(next);
    } catch (reason) { setError(String(reason)); }
    finally { setBusy(false); }
  }

  async function run() {
    setBusy(true);
    setSeconds(0);
    setStage(t("Running operation…"));
    setResult("");
    setError("");
    const chosen = items.filter(item => selected.has(item.id));
    const operation = restoring
      ? { kind: "restore", archive: archive?.id, confirmation, ids: subset === "all" ? null : [...selected] }
      : { kind: "dump", compression,
          schemas: subset === "schemas" ? chosen.map(item => item.schema) : [],
          tables: subset === "tables" ? chosen.map(item => [item.schema, item.table]) : [] };
    try {
      const progress = new Channel<string>();
      progress.onmessage = setStage;
      const file = await invoke<string | null>("run_backup", { scope, mode, operation, progress });
      if (file) {
        setResult(file);
        if (restoring) refresh();
      } else if (quick) close();
    } catch (reason) { setError(String(reason)); }
    finally {
      if (restoring) {
        setArchive(undefined);
        setConfirmation("");
        setSelected(new Set());
        setSubset("all");
      }
      setBusy(false);
    }
  }

  return createPortal(<dialog className="cell-dialog backup-dialog" ref={dialog} aria-label={t("Backup and restore")}
    onCancel={event => { event.preventDefault(); if (!busy) close(); }}>
    <header className="cell-dialog-header">
      <div><h2>{t("Backup and restore")}</h2>
        <p>{target.user}@{target.host}:{target.port} / <strong>{target.database}</strong></p></div>
      <button type="button" className="icon-button" disabled={busy} aria-label={t("Close")} onClick={close}><X size={16}/></button>
    </header>
    {!desktop ? <p>{t("Open the desktop app to manage backups.")}</p> : <>
      <nav className="backup-row">{(Object.keys(pages) as (keyof typeof pages)[]).map(key =>
        <button type="button" key={key} aria-pressed={page === key} className={"button " + (page === key ? "button-primary" : "button-secondary")}
          disabled={busy || (key === "restore" && target.policy?.readOnly)} onClick={() => {
            if (key === page) return;
            setPage(key); resetSelection(); setMode("full"); setHistory(undefined);
          }}>{t(pages[key])}</button>)}</nav>
      {page === "history" ? <div className="backup-history">
        {history?.length === 0 && <p>{t("No recorded operations.")}</p>}
        {history?.map((record, i) => <article key={i}>
          <strong>{t(record.restore ? pages.restore : pages.dump)} · {record.file}</strong>
          <span>{formats().dates.format(record.at)} · {t(modes[record.mode])} · {record.count ? t("Selected items: {0}", record.count) : t("All objects")}</span>
          <span data-failed={!record.success}>{t(record.success ? "Operation completed" : "Operation failed")}</span>
        </article>)}
      </div> : busy ? <div role="status">
        <progress/> <span>{seconds} s</span><p>{stage}</p>
      </div> : <>
        {restoring && <div className="backup-row"><button className="button button-secondary" onClick={inspect}>{t("Choose .backup file")}</button>
          <strong>{archive?.file}</strong></div>}
        <div className="backup-row">
          <label>{t("Archive contents")}
            <select disabled={subset === "entries"} value={mode} onChange={e => { setMode(e.target.value as Mode); setResult(""); }}>
              {(Object.keys(modes) as Mode[]).map(key => <option key={key} value={key}>
                {t(key === "full" && !restoring ? "Full backup" : modes[key])}</option>)}
            </select>
          </label>
          {!restoring && <label>{t("Compression level")}
            <select value={compression} onChange={e => { setCompression(Number(e.target.value)); setResult(""); }}>
              {Array.from({length: 10}, (_, n) => <option key={n} value={n}>{n || t("No compression")}</option>)}
            </select>
          </label>}
        </div>
        {(!restoring || archive) && <select aria-label={t("All objects")} value={subset} onChange={e => resetSelection(e.target.value)}>
          <option value="all">{t("All objects")}</option>
          {restoring ? <option value="entries">{t("Select entries")}</option> : <>
            <option value="schemas">{t("Select schemas")}</option><option value="tables">{t("Select tables")}</option>
          </>}
        </select>}
        {subset !== "all" && (catalog || restoring ? <Objects key={subset} items={items} selected={selected} change={setSelected}/>
          : !error && <p>{t("Loading objects…")}</p>)}
        {restoring && archive && <>
          <p className="backup-warning">{t("Only restore trusted backups. Use an empty database for a full restore. Existing objects will not be dropped.")}</p>
          <label>{t("Type {0} to confirm the destination", target.database)}
            <input value={confirmation} onChange={e => setConfirmation(e.target.value)}/>
          </label>
        </>}
        <footer><button className="button button-primary" onClick={run}
          disabled={(subset !== "all" && !selected.size) || (restoring && (!archive || confirmation !== target.database))}>
          {t(pages[page])}</button></footer>
      </>}
      {result && <p role="status">{t("Operation completed")} · {result}</p>}
      {error && <p className="error" role="alert">{error}</p>}
    </>}
  </dialog>, document.body);
}
