import { t, language } from "./i18n";
import { invoke, isTauri } from "@tauri-apps/api/core";
import { ArrowUpRight, Check, Copy, Database, KeyRound, Link2, Maximize2, Minimize2, RefreshCw, Search, Table2, X } from "lucide-react";
import { EditorState } from "@codemirror/state";
import { EditorView, lineNumbers } from "@codemirror/view";
import { PostgreSQL } from "@codemirror/lang-sql";
import { syntaxHighlighting } from "@codemirror/language";
import { classHighlighter } from "@lezer/highlight";
import { qualified } from "./gridTools";
import { useEffect, useId, useLayoutEffect, useRef, useState, type FormEvent } from "react";
import { relationTypes, type CatalogRelation, type CatalogScope, type RelationDetails } from "./catalog";
import { loadCatalog } from "./sqlCompletion";

export type ObjectSource = { key: string; label: string; scope: CatalogScope; environment: string; color?: string };
export type ObjectSelection = { source: ObjectSource; relation: CatalogRelation; column?: string };
export type ObjectCatalogView = { sources: ObjectSource[] } | ObjectSelection;

const constraintKinds: Record<string, string> = {
  get p() { return t("Primary key"); }, get f() { return t("Foreign key"); }, get u() { return t("Unique key"); }, get c() { return t("Check"); }, get x() { return t("Exclusion"); },
};

function searchable(text: string) {
  return text.toLocaleLowerCase(language()).normalize("NFD").replace(/\p{M}/gu, "");
}

function ObjectSearch({ sources, onSelect }: { sources: ObjectSource[]; onSelect: (selection: ObjectSelection) => void }) {
  const [query, setQuery] = useState("");
  const [catalogs, setCatalogs] = useState<{ matches: ObjectSelection[]; failed: string[] }>();
  useEffect(() => {
    let active = true;
    Promise.all(sources.map(async (source) => ({ source, catalog: await loadCatalog(source.scope) }))).then((loaded) => {
      if (!active) return;
      setCatalogs({
        matches: loaded.flatMap(({ source, catalog }) => [...(catalog?.byOid.values() ?? [])].map((relation) => ({ source, relation }))),
        failed: loaded.filter(({ catalog }) => !catalog).map(({ source }) => source.label),
      });
    });
    return () => { active = false; };
  }, [sources]);

  const text = query.trim();
  const term = searchable(text);
  const [columns, setColumns] = useState<{ text: string; matches: ObjectSelection[]; failed: string[] }>();
  useEffect(() => {
    if (!text || !catalogs || !isTauri()) return;
    let active = true;
    const timer = window.setTimeout(async () => {
      const loaded = await Promise.all(sources.map(async source => {
        const rows = await invoke<[number, string][]>("search_columns", { scope: source.scope, term: text }).catch(() => null);
        const byOid = new Map(catalogs.matches.filter(item => item.source === source).map(item => [item.relation.oid, item]));
        const matches = (rows ?? []).flatMap(([oid, column]) => {
          const item = byOid.get(oid);
          return item ? [{ ...item, column }] : [];
        });
        return { matches, failed: rows ? [] : [source.label] };
      }));
      if (active) setColumns({ text, matches: loaded.flatMap(item => item.matches), failed: loaded.flatMap(item => item.failed) });
    }, 250);
    return () => { active = false; window.clearTimeout(timer); };
  }, [catalogs, sources, text]);
  const relations = catalogs?.matches.filter(({ relation }) => searchable(`${relation.schema}.${relation.name}`).includes(term)) ?? [];
  const found = columns?.text === text ? columns : undefined;
  const pending = !!text && isTauri() && !found;
  const shown = [...relations.slice(0, 100), ...(found?.matches.slice(0, 100) ?? [])];
  function selectFirst(event: FormEvent) {
    event.preventDefault();
    if (shown[0]) onSelect(shown[0]);
  }

  return <>
    <form className="object-search-form" onSubmit={selectFirst}>
      <label><Search size={16} aria-hidden="true" /><input type="search" aria-label={t("Table, view or column")}
        placeholder={t("Table, view or column")} value={query} onChange={(event) => setQuery(event.target.value)} /></label>
    </form>
    <div className="object-catalog-content">
      {!catalogs ? <p className="catalog-message" role="status">{t("Loading objects…")}</p> : <>
        {[...new Set([...catalogs.failed, ...(found?.failed ?? [])])].map((label) => <p key={label} className="catalog-error" role="alert">{t("Could not load the catalog for")} {label}.</p>)}
        {shown.length ? <ul className="object-search-results">
          {shown.map(({ source, relation, column }) => <li key={`${source.key}:${relation.oid}:${column ?? ""}`}>
            <button className="object-search-result" type="button" onClick={() => onSelect({ source, relation, column })}>
              <strong>{relation.schema}.{relation.name}{column && <span className="search-column">.{column}</span>}</strong>
              <small>{relationTypes[relation.kind]} · {source.label}</small>
            </button>
          </li>)}
        </ul> : !pending && <p className="catalog-message" role="status">{t("No matching objects.")}</p>}
        {pending && <p className="catalog-message" role="status">{t("Loading…")}</p>}
        {(relations.length > 100 || (found?.matches.length ?? 0) > 100) && <p className="catalog-message">{t("More matches. Refine your search.")}</p>}
      </>}
    </div>
  </>;
}

type Section = "columns" | "keys" | "indexes" | "constraints" | "ddl";
type OpenDdl = (source: ObjectSource, details: RelationDetails) => void;

function CopyButton({ label, text }: { label: string; text: string }) {
  const [status, setStatus] = useState("");
  useEffect(() => {
    if (!status) return;
    const timer = window.setTimeout(() => setStatus(""), 1800);
    return () => window.clearTimeout(timer);
  }, [status]);
  async function copy() {
    try {
      await navigator.clipboard.writeText(text);
      setStatus(t("Copied"));
    } catch {
      setStatus(t("Copy failed"));
    }
  }
  return <button className="icon-button object-copy" type="button" title={label} aria-label={label} onClick={copy}>
    {status === t("Copied") ? <Check size={16} /> : <Copy size={16} />}
    {status && <span role="status">{status}</span>}
  </button>;
}

function DdlViewer({ sql }: { sql: string }) {
  const mount = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const view = new EditorView({
      parent: mount.current!,
      doc: sql,
      extensions: [
        EditorState.readOnly.of(true), EditorView.editable.of(false),
        EditorView.contentAttributes.of({ tabindex: "0", "aria-label": t("Object DDL"), "aria-readonly": "true" }),
        lineNumbers(), PostgreSQL.extension, syntaxHighlighting(classHighlighter),
      ],
    });
    return () => view.destroy();
  }, [sql]);
  return <div ref={mount} className="editor object-ddl" />;
}

function Definitions({ rows, empty }: {
  rows: { name: string; definition: string; info?: string }[];
  empty: string;
}) {
  if (!rows.length) return <p className="object-empty">{empty}</p>;
  return <dl className="object-definitions">
    {rows.map(({ name, definition, info }) => <div key={name}>
      <dt>{name}{info && <small>{info}</small>}</dt><dd><code>{definition}</code></dd>
    </div>)}
  </dl>;
}

function Columns({ details, column, filter }: { details: RelationDetails; column?: string; filter: string }) {
  const highlighted = useRef<HTMLTableRowElement>(null);
  useLayoutEffect(() => {
    highlighted.current?.scrollIntoView({ block: "nearest" });
  }, [details, column, filter]);
  const term = searchable(filter.trim());
  const rows = details.columns.filter(item => searchable(item.name).includes(term));
  if (!rows.length) return <p className="object-empty">{term ? t("No matching columns.") : t("No columns.")}</p>;
  const primary = new Set<number>();
  const foreign = new Set<number>();
  for (const key of details.constraints) {
    if (key.kind !== "p" && key.kind !== "f") continue;
    const numbers = key.kind === "p" ? primary : foreign;
    for (const number of key.columnNumbers ?? []) numbers.add(number);
  }
  return <table className="object-columns">
    <thead><tr>
      <th scope="col">#</th><th scope="col">{t("Name")}</th><th scope="col">{t("Type")}</th>
      <th scope="col">{t("Nullability")}</th><th scope="col">{t("Default")}</th>
    </tr></thead>
    <tbody>{rows.map(item => <tr key={item.number} data-highlighted={item.name === column}
      ref={item.name === column ? highlighted : undefined}>
      <td>{item.number}</td>
      <th scope="row">
        {primary.has(item.number) && <span title={t("Primary key")}><KeyRound size={14} aria-label={t("Primary key")} /></span>}
        {foreign.has(item.number) && <span title={t("Foreign key")}><Link2 size={14} aria-label={t("Foreign key")} /></span>}
        {item.name}
      </th>
      <td title={item.dataType}>{item.dataType.replace(/^character varying(?=\(|$|\[)/, "varchar")}</td>
      <td><span className={item.notNull ? "object-required" : undefined}>{item.notNull ? "NOT NULL" : "NULL"}</span></td>
      <td>{item.defaultValue ?? "—"}</td>
    </tr>)}</tbody>
  </table>;
}

function ObjectDetails({ source, relation, column, titleId, onOpen, maximized, toggle }: ObjectSelection & {
  titleId: string; onOpen: OpenDdl; maximized: boolean; toggle: () => void;
}) {
  const [details, setDetails] = useState<RelationDetails>();
  const [error, setError] = useState("");
  const [revision, refresh] = useState(0);
  const [section, select] = useState<Section>("columns");
  const [filter, setFilter] = useState("");
  useEffect(() => {
    let active = true;
    invoke<RelationDetails>("relation_details", { scope: source.scope, oid: relation.oid }).then(
      response => { if (active) setDetails(response); },
      reason => { if (active) setError(String(reason)); },
    );
    return () => { active = false; };
  }, [source.scope, relation.oid, revision]);

  const object = details ?? relation;
  const keys = details?.constraints.filter(c => ["p", "f", "u"].includes(c.kind)) ?? [];
  const constraints = details?.constraints.filter(c => !["p", "f", "u"].includes(c.kind)) ?? [];
  const tabs: { id: Section; label: string; count?: number }[] = [
    { id: "columns", label: t("Columns"), count: details?.columns.length },
    { id: "keys", label: t("Keys"), count: keys.length },
    { id: "indexes", label: t("Indexes"), count: details?.indexes.length },
    { id: "constraints", label: t("Constraints"), count: constraints.length },
    { id: "ddl", label: "DDL" },
  ];
  const resizeLabel = maximized ? t("Restore size") : t("Maximize details");
  return <>
    <header className="object-header">
      <Table2 className="object-symbol" size={23} aria-hidden="true" />
      <div className="object-identity">
        <h2 id={titleId}><span>{object.schema}.</span>{object.name}</h2>
        <div title={source.label}>
          <Database size={13} aria-hidden="true" />{relationTypes[object.kind]} ·
          <span data-connection-color={source.color}>{[source.environment, source.label].filter(Boolean).join(" · ")}</span>
        </div>
      </div>
      <CopyButton text={qualified(object)} label={t("Copy qualified name")} />
      <button className="icon-button" aria-label={t("Refresh")} title={t("Refresh")} disabled={!details && !error}
        onClick={() => { setError(""); setDetails(undefined); refresh(value => value + 1); }}>
        <RefreshCw size={16} />
      </button>
      <button className="icon-button" aria-label={resizeLabel} title={resizeLabel} onClick={toggle}>
        {maximized ? <Minimize2 size={16} /> : <Maximize2 size={16} />}
      </button>
      <CloseCatalog />
    </header>
    {error ? <p className="catalog-error" role="alert">{error}</p> : !details ?
      <p className="object-empty" role="status">{t("Loading details…")}</p> : <>
        <div className="object-tabs" role="tablist" aria-label={t("Object details")}>
          {tabs.map(({ id, label, count }, index) => <button key={id} role="tab" id={`object-tab-${id}`}
            aria-selected={section === id} aria-controls="object-panel" tabIndex={section === id ? 0 : -1}
            onClick={() => select(id)} onKeyDown={event => {
              const targets: Record<string, number> = {
                ArrowLeft: (index + tabs.length - 1) % tabs.length, ArrowRight: (index + 1) % tabs.length,
                Home: 0, End: tabs.length - 1,
              };
              const next = targets[event.key];
              if (next === undefined) return;
              event.preventDefault();
              select(tabs[next].id);
              event.currentTarget.parentElement?.querySelectorAll("button")[next].focus();
            }}>
            {label}{count !== undefined && <span>{count}</span>}
          </button>)}
        </div>
        <div className="object-panel" key={section} id="object-panel" role="tabpanel" aria-labelledby={`object-tab-${section}`}>
          {section === "columns" && <div className="object-search-form">
            <label><Search size={15} aria-hidden="true" />
              <input type="search" placeholder={t("Filter columns")} aria-label={t("Filter columns")}
                value={filter} onChange={event => setFilter(event.target.value)} />
            </label>
          </div>}
          {section === "ddl" ? <>
            <div className="object-ddl-tools">
              <CopyButton label={t("Copy DDL")} text={details.ddl} />
              <button className="button button-secondary" onClick={() => onOpen(source, details)}>
                <ArrowUpRight size={15} />{t("Open in new query")}
              </button>
            </div>
            <DdlViewer sql={details.ddl} />
          </> : <div className="object-scroll" tabIndex={0}>
            {section === "columns" && <Columns details={details} column={column} filter={filter} />}
            {section === "indexes" && <Definitions empty={t("No indexes.")}
              rows={details.indexes.map(index => ({ ...index, info: index.valid ? undefined : t("Invalid") }))} />}
            {(section === "keys" || section === "constraints") && <Definitions
              empty={section === "keys" ? t("No keys declared.") : t("No additional constraints.")}
              rows={(section === "keys" ? keys : constraints).map(c => ({ ...c, info: constraintKinds[c.kind] }))} />}
          </div>}
        </div>
      </>}
  </>;
}

function CloseCatalog() {
  return <form method="dialog"><button className="icon-button" type="submit" aria-label={t("Close catalog")}
    title={t("Close")}><X size={17} aria-hidden="true" /></button></form>;
}

export function ObjectCatalog({ view, onSelect, onClose, onOpen }: {
  view: ObjectCatalogView; onSelect: (selection: ObjectSelection) => void; onClose: () => void; onOpen: OpenDdl;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const [maximized, setMaximized] = useState(false);
  useLayoutEffect(() => {
    dialog.current?.showModal();
    dialog.current?.querySelector<HTMLInputElement>("input[type=search]")?.focus();
  }, []);
  return <dialog className="cell-dialog object-catalog" ref={dialog} aria-labelledby={titleId} onClose={onClose}
    data-inspector={!("sources" in view)} data-maximized={maximized}>
    {"sources" in view ? <>
      <header className="cell-dialog-header"><h2 id={titleId}>{t("Find objects")}</h2><CloseCatalog /></header>
      <ObjectSearch sources={view.sources} onSelect={onSelect} />
    </> : <ObjectDetails key={`${view.source.key}:${view.relation.oid}:${view.column ?? ""}`} {...view}
      titleId={titleId} onOpen={onOpen} maximized={maximized} toggle={() => setMaximized(value => !value)} />}
  </dialog>;
}
