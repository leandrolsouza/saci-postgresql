import { useEffect, useRef, useState } from "react";
import { invoke, isTauri } from "@tauri-apps/api/core";
import { report } from "./Admin";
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
      <summary>{t("More objects")}</summary>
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
                  {title} ({rows.length})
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
export function TableActions({
  scope,
  relation,
  close,
  open,
  details,
}: {
  scope: CatalogScope;
  relation: CatalogRelation;
  close: () => void;
  open?: (r: RelationTarget) => void;
  details?: (r: CatalogRelation) => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [node, setNode] = useState<Node>(relation),
    [links, setLinks] = useState<Link[]>([]),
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
    setLinks([]);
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
  const edges = (out: boolean) =>
    links
      .filter((l) => (out ? l.fromOid : l.toOid) === node.oid)
      .map((l) => {
        const next = out
          ? { oid: l.toOid, schema: l.toSchema, name: l.toTable }
          : { oid: l.fromOid, schema: l.fromSchema, name: l.fromTable };
        return (
          <button key={l.name + ":" + next.oid} disabled={saving} onClick={() => setNode(next)}>
            <strong>
              {next.schema}.{next.name}
            </strong>
            <small>{l.name}</small>
            <small>
              {l.fromColumns.join(", ")} → {l.toColumns.join(", ")}
            </small>
          </button>
        );
      });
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
      <div className="cell-dialog-header">
        <h2>{qualified(node)}</h2>
        <button disabled={saving} onClick={close}>
          {t("Close")}
        </button>
      </div>
      <nav>
        <button
          disabled={!open || saving}
          onClick={() => {
            close();
            open?.({ schema: node.schema, name: node.name });
          }}
        >
          {t("Open data")}
        </button>
        <button
          disabled={!details || saving || !info}
          onClick={() => {
            if (info) {
              close();
              details?.({ ...relation, ...node, kind: info.kind });
            }
          }}
        >
          {t("Details and DDL")}
        </button>
        <button onClick={() => void copy(qualified(node))}>{t("Copy qualified name")}</button>
        <button
          disabled={saving || !open || !info || !["r", "p"].includes(info.kind)}
          onClick={() => {
            close();
            open?.({ schema: node.schema, name: node.name, importRows: true });
          }}
        >
          {t("Import CSV / XLSX")}
        </button>
      </nav>
      <nav>
        {info &&
          Object.entries(templates(info)).map(([key, value]) => (
            <button
              key={key}
              onClick={() => {
                setSql(value);
                setMessage("");
              }}
            >
              {key}
            </button>
          ))}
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
        <button disabled={saving} onClick={() => void save()}>
          {saving ? t("Saving…") : t("Export table")}
        </button>
      </nav>
      {error && <p role="alert">{error}</p>}
      <span role="status">{message}</span>
      {sql && (
        <>
          <pre>{sql}</pre>
          <button onClick={() => void copy(sql)}>{t("Copy SQL")}</button>
        </>
      )}
      <h3>{t("Relationships")}</h3>
      <div className="relation-map">
        <div>
          <small>{t("Referenced by")}</small>
          {edges(false)}
        </div>
        <strong>→ {node.name} →</strong>
        <div>
          <small>{t("References")}</small>
          {edges(true)}
        </div>
      </div>
      {node !== relation && (
        <button disabled={saving} onClick={() => setNode(relation)}>
          ↩ {relation.schema}.{relation.name}
        </button>
      )}
      <details>
        <summary>
          {t("Dependencies")} ({deps.length})
        </summary>
        {deps.map((d, i) => (
          <p key={i}>
            {d.kind === "out" ? "→" : "←"} {d.name}
          </p>
        ))}
      </details>
    </dialog>
  );
}
