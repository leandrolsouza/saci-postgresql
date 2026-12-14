import { Fragment, useEffect, useRef, useState } from "react";
import { invoke, isTauri } from "@tauri-apps/api/core";
import { Permissions } from "./Permissions";
import { ShieldCheck, ArrowDownLeft, ArrowUpRight, Boxes, ChevronRight, Copy, Download, FileCode2, Table2, Upload, X, Undo2 } from "lucide-react";
import { relationTypes } from "./catalog";
import { report } from "./Admin";
import { StructureEditor } from "./StructureEditor";
import { ident, qualified } from "./gridTools";
import { t } from "./i18n";
import type { CatalogRelation, CatalogScope, RelationDetails, RelationTarget, ForeignKey } from "./catalog";

type Link = ForeignKey & { fromTable: string; fromSchema: string; toTable: string; toSchema: string };
type Node = RelationTarget & { oid: number };
type Entry = { kind: string; name: string };

export function ExtraObjects({ scope }: { scope: CatalogScope }) {
  const [items, setItems] = useState<Entry[]>(),
    [error, setError] = useState(""),
    [search, setSearch] = useState("");
  const groups = {
    database: t("Databases"),
    function: t("Functions"),
    procedure: t("Procedures"),
    sequence: t("Sequences"),
    type: t("Types"),
    domain: t("Domains"),
    extension: t("Extensions"),
    user: t("Users"),
    role: t("Roles without login"),
  };
  return (
    <details
      className="extra-catalog"
      onToggle={(e) => {
        if (e.currentTarget.open && !items) {
          setError("");
          report<Entry>(scope, "objects").then(setItems, (e) => setError(String(e)));
        }
      }}
    >
      <summary><ChevronRight size={12}/><Boxes size={14}/>{t("More objects")}</summary>
      {error ? (
        <p role="alert">{error}</p>
      ) : !items ? (
        t("Loading…")
      ) : (
        <>
          <input
            type="search"
            aria-label={t("Filter objects")}
            placeholder={t("Filter objects")}
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
          {Object.entries(groups).map(([kind, title]) => {
            const rows = items.filter((r) => r.kind === kind && r.name.toLowerCase().includes(search.toLowerCase()));
            return (
              <details key={kind}>
                <summary>
                  <ChevronRight size={12}/>{title} ({rows.length})
                </summary>
                {rows.map((r, i) => (
                  <p key={i}>{r.name}</p>
                ))}
              </details>
            );
          })}
        </>
      )}
    </details>
  );
}

export function templates(r: RelationDetails) {
  const table = qualified(r),
    columns = r.columns.map((c) => ident(c.name));
  const params = columns.map((_, i) => "$" + (i + 1));
  return {
    SELECT: "SELECT " + columns.join(", ") + " FROM " + table + ";",
    INSERT: "INSERT INTO " + table + " (" + columns.join(", ") + ") VALUES (" + params.join(", ") + ");",
    UPDATE: "UPDATE " + table + " SET " + columns.map((c, i) => c + " = " + params[i]).join(", ") + " WHERE FALSE;",
    DDL: r.ddl,
  };
}
function identifierLabel(name: string) {
  return name.split("_").map((part, i) => (
    <Fragment key={i}>{i > 0 && <>_<wbr /></>}{part}</Fragment>
  ));
}

export function TableActions({
  onQuery,
  scope,
  relation,
  close,
  open,
  details,
  refresh,
}: {
  onQuery?: (sql: string) => void;
  refresh?: () => void;
  scope: CatalogScope;
  relation: CatalogRelation;
  close: () => void;
  open?: (r: RelationTarget) => void;
  details?: (r: CatalogRelation) => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [permissions, setPermissions] = useState(false);
  const [editing, setEditing] = useState(false);
  const heading = useRef<HTMLHeadingElement>(null);
  const [node, setNode] = useState<Node>(relation),
    [links, setLinks] = useState<Link[]>(),
    [deps, setDeps] = useState<Entry[]>([]);
  const [info, setInfo] = useState<RelationDetails>(),
    [sql, setSql] = useState(""),
    [error, setError] = useState(""),
    [message, setMessage] = useState("");
  const [saving, setSaving] = useState(false),
    [format, setFormat] = useState("csv");
  useEffect(() => {
    dialog.current?.showModal();
  }, []);
  useEffect(() => {
    if (!isTauri()) return;
    let stale = false;
    setInfo(undefined);
    setSql("");
    setError("");
    setMessage("");
    setLinks(undefined);
    setDeps([]);
    function fail(e: unknown) {
      if (!stale) setError(String(e));
    }
    invoke<RelationDetails>("relation_details", { scope, oid: node.oid }).then((r) => {
      if (!stale) setInfo(r);
    }, fail);
    report<{ direction: string; name: string }>(scope, "dependencies", node.oid).then((rows) => {
      if (!stale) setDeps(rows.map((r) => ({ kind: r.direction, name: r.name })));
    }, fail);
    invoke<Link[]>("relation_foreign_keys", { scope, oids: [node.oid] }).then((rows) => {
      if (!stale) setLinks(rows);
    }, fail);
    return () => {
      stale = true;
    };
  }, [scope, node]);
  async function copy(text: string) {
    try {
      await navigator.clipboard.writeText(text);
      setMessage(t("Copied"));
    } catch {
      setMessage(t("Copy failed"));
    }
  }
  async function save() {
    if (!isTauri() || saving) return;
    setSaving(true);
    setMessage("");
    setError("");
    try {
      if (await invoke<boolean>("export_table", { scope, relation: node, format }))
        setMessage(t("Saved {0}", format.toUpperCase()));
    } catch (e) {
      setError(String(e));
    } finally {
      setSaving(false);
    }
  }
  function navigate(next: Node) {
    setNode(next);
    heading.current?.focus();
    dialog.current?.scrollTo(0, 0);
  }
  const edges = (out: boolean) =>
    (links ?? [])
      .filter((l) => (out ? l.fromOid : l.toOid) === node.oid)
      .map((l) => {
        const next = out
          ? { oid: l.toOid, schema: l.toSchema, name: l.toTable }
          : { oid: l.fromOid, schema: l.fromSchema, name: l.fromTable };
        return (
          <button className="relation-link" key={l.name + ":" + next.oid} disabled={saving} onClick={() => navigate(next)}>
            <Table2 size={15} aria-hidden="true" />
            <span>
              <strong><span>{next.schema}.</span>{identifierLabel(next.name)}</strong>
              <code>{l.fromColumns.join(", ")} → {l.toColumns.join(", ")}</code>
              <small title={l.name}>{identifierLabel(l.name)}</small>
            </span>
            <ChevronRight size={15} aria-hidden="true" />
          </button>
        );
      });
  const incoming = edges(false);
  const outgoing = edges(true);
  if (permissions) return <Permissions scope={scope} target={node} close={close} onQuery={onQuery} />;
  if (editing) return <StructureEditor scope={scope} oid={node.oid} close={close} refresh={refresh} />;
  return (
    <dialog
      ref={dialog}
      className="cell-dialog table-actions"
      aria-label={t("Table actions")}
      onClose={close}
      onCancel={(e) => {
        if (saving) e.preventDefault();
      }}
    >
      <header className="object-header">
        <Table2 className="object-symbol" size={22} aria-hidden="true" />
        <div className="object-identity">
          <h2 ref={heading} tabIndex={-1} title={qualified(node)}><span>{node.schema}.</span>{identifierLabel(node.name)}</h2>
          <div>{info ? relationTypes[info.kind] : t("Table actions")}</div>
        </div>
        <button className="icon-button" title={t("Copy qualified name")} aria-label={t("Copy qualified name")}
          onClick={() => void copy(qualified(node))}><Copy size={16} /></button>
        <button className="icon-button" disabled={saving} onClick={close} title={t("Close")} aria-label={t("Close")}>
          <X size={18} />
        </button>
      </header>
      <nav aria-label={t("Table actions")}>
        <button
          className="button button-primary"
          disabled={!open || saving}
          onClick={() => {
            close();
            open?.({ schema: node.schema, name: node.name });
          }}
        >
          <Table2 size={15} />{t("Open data")}
        </button>
        <button
          className="button button-secondary"
          disabled={!details || saving || !info}
          onClick={() => {
            if (info) {
              close();
              details?.({ ...relation, ...node, kind: info.kind });
            }
          }}
        >
          <FileCode2 size={15} />{t("Details and DDL")}
        </button>
        {info && ["r", "p"].includes(info.kind) && !node.schema.startsWith("pg_") && node.schema !== "information_schema" &&
          <button className="button button-secondary" disabled={saving} onClick={() => setEditing(true)}>
            <Table2 size={15} />{t("Edit structure")}
          </button>}
        <button className="button button-secondary" title={t("Import CSV / XLSX")} aria-label={t("Import CSV / XLSX")}
          disabled={saving || !open || !info || !["r", "p"].includes(info.kind)}
          onClick={() => {
            close();
            open?.({ schema: node.schema, name: node.name, importRows: true });
          }}
        >
          <Upload size={15} />{t("Import")}
        </button>
        <button className="button button-secondary" disabled={saving || !isTauri() || !open || !info || !["r", "p"].includes(info.kind)}
          onClick={() => {
            close();
            open?.({schema: node.schema, name: node.name, bulkColumns: info?.columns});
          }}>
          <Upload size={15} />{t("Bulk import (COPY)")}
        </button>
        <button className="button button-secondary" disabled={saving} onClick={() => setPermissions(true)}>
          <ShieldCheck size={15} />{t("Permissions")}
        </button>
        <div className="table-export">
          <select
            aria-label={t("Export format")}
            value={format}
            disabled={saving}
            onChange={(e) => setFormat(e.target.value)}
          >
            <option value="csv">CSV</option>
            <option value="json">JSON</option>
            <option value="xlsx">XLSX</option>
          </select>
          <button className="button button-secondary" disabled={saving} onClick={() => void save()} title={t("Export table")} aria-label={t("Export table")}>
            <Download size={15} />{saving ? t("Saving…") : t("Export")}
          </button>
        </div>
      </nav>
      <div className="table-body">
        {error && <p role="alert">{error}</p>}
        <span role="status">{message}</span>
        {info && <div className="table-templates" role="group" aria-label={t("SQL templates")}>
          <h3>{t("SQL templates")}</h3>
          {Object.entries(templates(info)).map(([key, value]) => (
            <button key={key} aria-pressed={!!sql && sql === value}
              onClick={() => { setSql(sql === value ? "" : value); setMessage(""); }}>
              {key}
            </button>
          ))}
          {sql && <button className="button button-secondary" onClick={() => void copy(sql)}>
            <Copy size={14} />{t("Copy SQL")}
          </button>}
        </div>}
        {sql && <pre tabIndex={0}>{sql}</pre>}
        <div className="relation-heading">
          <h3>{t("Relationships")}</h3>
          {node !== relation && (
            <button disabled={saving} onClick={() => navigate(relation)}>
              <Undo2 size={14} />{relation.schema}.{relation.name}
            </button>
          )}
        </div>
        {!links && !error && <p role="status">{t("Loading…")}</p>}
        {links && <div className="relation-map">
          <section>
            <h4><ArrowDownLeft size={16} />{t("Referenced by")}<span>{incoming.length}</span></h4>
            {incoming.length ? incoming : <p>{t("No incoming references")}</p>}
          </section>
          <section>
            <h4><ArrowUpRight size={16} />{t("References")}<span>{outgoing.length}</span></h4>
            {outgoing.length ? outgoing : <p>{t("No outgoing references")}</p>}
          </section>
        </div>}
        <details key={node.oid}>
          <summary>
            {t("Dependencies")} ({deps.length})
          </summary>
          {deps.map((d, i) => (
            <p key={i}>
              {d.kind === "out" ? "→" : "←"} {d.name}
            </p>
          ))}
        </details>
      </div>
    </dialog>
  );
}
