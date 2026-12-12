import { t, language } from "./i18n";
import { invoke } from "@tauri-apps/api/core";
import { Database, Search, X } from "lucide-react";
import { useEffect, useId, useLayoutEffect, useRef, useState, type FormEvent } from "react";
import { relationTypes, type CatalogRelation, type CatalogScope, type RelationDetails } from "./catalog";
import { loadCatalog } from "./sqlCompletion";

export type ObjectSource = { key: string; label: string; scope: CatalogScope };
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

  const term = searchable(query.trim());
  const matches = catalogs?.matches.filter(({ relation }) => searchable(`${relation.schema}.${relation.name}`).includes(term)) ?? [];
  const shown = matches.slice(0, 100);
  function selectFirst(event: FormEvent) {
    event.preventDefault();
    if (shown[0]) onSelect(shown[0]);
  }

  return <>
    <form className="object-search-form" onSubmit={selectFirst}>
      <label><Search size={16} aria-hidden="true" /><input type="search" aria-label={t("Table or view name")}
        placeholder={t("Table or view name")} value={query} onChange={(event) => setQuery(event.target.value)} /></label>
    </form>
    <div className="object-catalog-content">
      {!catalogs ? <p className="catalog-message" role="status">{t("Loading objects…")}</p> : <>
        {catalogs.failed.map((label) => <p key={label} className="catalog-error" role="alert">{t("Could not load the catalog for")} {label}.</p>)}
        {shown.length ? <ul className="object-search-results">
          {shown.map(({ source, relation }) => <li key={`${source.key}:${relation.oid}`}>
            <button className="object-search-result" type="button" onClick={() => onSelect({ source, relation })}>
              <strong>{relation.schema}.{relation.name}</strong>
              <small>{relationTypes[relation.kind]} · {source.label}</small>
            </button>
          </li>)}
        </ul> : <p className="catalog-message" role="status">{t("No tables or views found.")}</p>}
        {matches.length > shown.length && <p className="catalog-message">{t("Showing")} {shown.length} {t("of")} {matches.length} {t("objects. Type more characters to narrow the search.")}</p>}
      </>}
    </div>
  </>;
}

function Definitions({ label, rows, empty }: { label: string; rows: { name: string; definition: string; info?: string }[]; empty: string }) {
  return <section className="object-detail-section">
    <h3>{label}</h3>
    {rows.length ? <dl className="object-definitions">
      {rows.map(({ name, definition, info }) => <div key={name}>
        <dt>{name}{info && <small>{info}</small>}</dt><dd><code>{definition}</code></dd>
      </div>)}
    </dl> : <p className="catalog-message">{empty}</p>}
  </section>;
}

function ObjectDetails({ source, relation, column }: ObjectSelection) {
  const [details, setDetails] = useState<RelationDetails>();
  const [error, setError] = useState("");
  const [showDdl, setShowDdl] = useState(false);
  const highlighted = useRef<HTMLTableRowElement>(null);
  useEffect(() => {
    let active = true;
    invoke<RelationDetails>("relation_details", { scope: source.scope, oid: relation.oid }).then(
      (response) => { if (active) setDetails(response); },
      (error) => { if (active) setError(String(error)); },
    );
    return () => { active = false; };
  }, [source.scope, relation.oid]);
  useLayoutEffect(() => { highlighted.current?.scrollIntoView({ block: "nearest" }); }, [details, showDdl]);

  return <>
    <div className="object-details-toolbar">
      <span title={source.label}><Database size={14} aria-hidden="true" />{relationTypes[relation.kind]} · {source.label}</span>
      <div className="output-switch" role="group" aria-label={t("Object details")}>
        <button type="button" aria-pressed={!showDdl} onClick={() => setShowDdl(false)}>{t("Structure")}</button>
        <button type="button" aria-pressed={showDdl} onClick={() => setShowDdl(true)}>DDL</button>
      </div>
    </div>
    <div className="object-catalog-content">
      {error ? <p className="catalog-error" role="alert">{error}</p> : !details ?
        <p className="catalog-message" role="status">{t("Loading details…")}</p> : showDdl ? (
          <pre className="object-ddl" tabIndex={0} aria-label={t("Object DDL")}>{details.ddl}</pre>
        ) : <>
          <section className="object-detail-section">
            <h3>{t("Columns")}</h3>
            {details.columns.length ? <table className="object-columns">
              <thead><tr><th scope="col">{t("Name")}</th><th scope="col">{t("Type")}</th><th scope="col">{t("Nullable")}</th></tr></thead>
              <tbody>{details.columns.map((item) => <tr key={item.number} data-highlighted={item.name === column}
                ref={item.name === column ? highlighted : undefined}>
                <th scope="row">{item.name}</th><td>{item.dataType}</td><td>{item.notNull ? t("No") : t("Yes")}</td>
              </tr>)}</tbody>
            </table> : <p className="catalog-message">{t("No columns.")}</p>}
          </section>
          <Definitions label={t("Keys")} empty={t("No keys declared.")}
            rows={details.constraints.filter(({ kind }) => ["p", "f", "u"].includes(kind))
              .map((constraint) => ({ ...constraint, info: constraintKinds[constraint.kind] }))} />
          <Definitions label={t("Constraints")} empty={t("No additional constraints.")}
            rows={details.constraints.filter(({ kind }) => !["p", "f", "u"].includes(kind))
              .map((constraint) => ({ ...constraint, info: constraintKinds[constraint.kind] }))} />
          <Definitions label={t("Indexes")} empty={t("No indexes.")}
            rows={details.indexes.map((index) => ({ ...index, info: index.valid ? undefined : t("Invalid") }))} />
        </>}
    </div>
  </>;
}

export function ObjectCatalog({ view, onSelect, onClose }: { view: ObjectCatalogView; onSelect: (selection: ObjectSelection) => void; onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  useLayoutEffect(() => {
    dialog.current?.showModal();
    dialog.current?.querySelector<HTMLInputElement>("input[type=search]")?.focus();
  }, []);
  return <dialog className="cell-dialog object-catalog" ref={dialog} aria-labelledby={titleId} onClose={onClose}>
    <header className="cell-dialog-header">
      <h2 id={titleId}>{"sources" in view ? t("Find objects") : `${view.relation.schema}.${view.relation.name}`}</h2>
      <form method="dialog"><button className="icon-button" type="submit" aria-label={t("Close catalog")} title={t("Close")}><X size={17} aria-hidden="true" /></button></form>
    </header>
    {"sources" in view ? <ObjectSearch sources={view.sources} onSelect={onSelect} />
      : <ObjectDetails key={`${view.source.key}:${view.relation.oid}:${view.column ?? ""}`} {...view} />}
  </dialog>;
}
