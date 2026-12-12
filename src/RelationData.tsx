import { t } from "./i18n";
import { invoke, isTauri } from "@tauri-apps/api/core";
import { AlertCircle, ArrowDown, ArrowDownUp, ArrowUp, ChevronLeft, ChevronRight, Columns3, ListFilter, RefreshCw, Table2, X } from "lucide-react";
import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import type { CatalogScope, Column, RelationTarget } from "./catalog";
import { PanelAction } from "./QueryResults";
import { ResultGrid, type ResultGridHandle } from "./ResultGrid";
import { useGridEdits, type EditablePage } from "./gridEdits";

type Filter = { column: number } & (
  { operator: "equals" | "contains"; value: string } | { operator: "isNull" | "isNotNull" }
);
type Sort = { column: number; direction: "asc" | "desc" };
type PageSettings = { offset: number; pageSize: number; filters: Filter[]; sort?: Sort };
type RelationPage = EditablePage & { hasNext: boolean };
type PageResponse = { scope: CatalogScope; settings: PageSettings; revision: number } & (
  { page: RelationPage } | { error: string }
);

const operators = {
  get equals() { return t("Equals displayed text"); },
  get contains() { return t("Contains"); },
  get isNull() { return t("Is null"); },
  get isNotNull() { return t("Is not null"); },
} as const;

export function RelationData({ onRelated,relation, scope, database, active, columnWidths, onColumnWidthsChange, columnOrder, onColumnOrderChange }: {
  onRelated:(target:RelationTarget)=>void;
  relation: RelationTarget;
  scope?: CatalogScope;
  database?: string;
  active: boolean;
  columnWidths?: ReadonlyMap<string, number>;
  onColumnWidthsChange: (widths: [string, number][]) => void;
  columnOrder?: string[];
  onColumnOrderChange: (order: string[]) => void;
}) {
  const [settings, setSettings] = useState<PageSettings>({ offset: 0, pageSize: 50, filters: relation.filters??[] });
  const [revision, setRevision] = useState(0);
  const [response, setResponse] = useState<PageResponse>();
  const [filterColumn, setFilterColumn] = useState<Column>();
  const [operator, setOperator] = useState<Filter["operator"]>("equals");
  const [value, setValue] = useState("");
  const dialog = useRef<HTMLDialogElement>(null);
  const grid = useRef<ResultGridHandle>(null);
  const titleId = useId();
  const filterTitleId = useId();
  const current = scope && response?.scope === scope && response.settings === settings && response.revision === revision ? response : undefined;
  const page = current && "page" in current ? current.page : undefined;
  const busy = Boolean(scope && !current);
  const offset = settings.offset;
  const edits = useGridEdits({ onRelated,relation, scope, database, page, busy, onApplied: () => {
    setSettings((previous) => ({ ...previous, offset: 0 }));
    setRevision((previous) => previous + 1);
  } });

  useEffect(() => {
    if (!active || !scope || !isTauri()) return;
    let cancelled = false;
    invoke<RelationPage>("read_relation_page", { scope, request: { relation, ...settings } }).then(
      (page) => { if (!cancelled) setResponse({ scope, settings, revision, page }); },
      (error) => { if (!cancelled) setResponse({ scope, settings, revision, error: String(error) }); },
    );
    return () => { cancelled = true; };
  }, [active, scope, relation, settings, revision]);

  function updateFilter(column: number, filter?: Filter) {
    setSettings((previous) => ({ ...previous, offset: 0,
      filters: [...previous.filters.filter((item) => item.column !== column), ...(filter ? [filter] : [])],
    }));
  }

  function openFilter(column: Column) {
    const existing = settings.filters.find((filter) => filter.column === column.number);
    setFilterColumn(column);
    setOperator(existing?.operator ?? "equals");
    setValue(existing && "value" in existing ? existing.value : "");
    dialog.current?.showModal();
  }

  function submitFilter(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!filterColumn) return;
    const column = filterColumn.number;
    updateFilter(column, operator === "equals" || operator === "contains" ? { column, operator, value } : { column, operator });
    dialog.current?.close();
  }

  function toggleSort(column: number) {
    setSettings((previous) => {
      const currentSort = previous.sort?.column === column ? previous.sort.direction : undefined;
      const sort = currentSort === "desc" ? undefined : { column, direction: currentSort === "asc" ? "desc" : "asc" } as const;
      return { ...previous, offset: 0, sort };
    });
  }

  function movePage(direction: -1 | 1) {
    setSettings((previous) => ({ ...previous, offset: Math.max(0, previous.offset + direction * previous.pageSize) }));
  }

  const knownColumns = response && "page" in response ? response.page.columns : undefined;
  const sortColumn = page?.columns.findIndex((column) => column.number === settings.sort?.column) ?? -1;
  const relationName = `${relation.schema}.${relation.name}`;

  return (
    <section className="panel result-panel relation-data" aria-busy={busy} aria-labelledby={titleId}>
      <header className="panel-header">
        <h2 className="panel-title relation-data-title" id={titleId}><Table2 size={17} aria-hidden="true" /><span title={relationName}>{relationName}</span></h2>
        {database && <span className="result-database" title={database}>{database}</span>}
        <div className="result-tools">
          {edits.toolbar}
          {settings.sort && <button className="button button-secondary" type="button"
            onClick={() => setSettings((previous) => ({ ...previous, offset: 0, sort: undefined }))}>{t("Clear sorting")}</button>}
          <PanelAction label={t("Refresh data")} icon={RefreshCw} disabled={!scope || busy} onClick={() => setRevision((value) => value + 1)} />
          <PanelAction label={t("Fit columns")} icon={Columns3} disabled={!page?.columns.length} onClick={() => grid.current?.fitAllColumns()} />
        </div>
      </header>
      {edits.notice && <p className="data-edit-notice" role="status">{edits.notice}</p>}

      {settings.filters.length > 0 && <div className="data-filters" role="group" aria-label={t("Active filters")}>
        {settings.filters.map((filter) => {
          const name = knownColumns?.find((column) => column.number === filter.column)?.name ?? t("Column {0}", filter.column);
          const label = `${name} · ${operators[filter.operator]}${"value" in filter ? ` · ${filter.value || '""'}` : ""}`;
          return <button type="button" className="data-filter" key={filter.column} aria-label={t("Remove filter from {0}", name)} title={label}
            onClick={() => updateFilter(filter.column)}><span>{label}</span><X size={13} aria-hidden="true" /></button>;
        })}
      </div>}

      {relation.importRows&&page&&!page.edit?.insertColumns&&<p className="result-notice">{t("Import requires an editable table with insert privileges.")}</p>}
      {!scope ? <p className="empty-state">{t("Reconnect to this tab's database to open the data.")}</p> : current && "error" in current ? (
        <div className="error query-error" role="alert"><AlertCircle size={16} aria-hidden="true" /><span>{current.error}</span></div>
      ) : page ? (
        <ResultGrid relation={relation} ref={grid} columns={page.columns.map((column) => column.name)} rows={edits.rows ?? page.rows} truncated={false} rowOffset={offset}
          columnWidths={columnWidths} onColumnWidthsChange={onColumnWidthsChange} columnOrder={columnOrder} onColumnOrderChange={onColumnOrderChange}
          sort={settings.sort && sortColumn >= 0 ? { column: sortColumn, direction: settings.sort.direction === "asc" ? "ascending" : "descending" } : undefined}
          cellPending={edits.cellPending} rowDeleted={edits.rowDeleted} cellActions={edits.cellActions}
          onFilterValue={(index, value) => {
            const column = page.columns[index].number;
            updateFilter(column, value === null ? { column, operator: "isNull" } : { column, operator: "equals", value });
          }}
          columnActions={(index) => {
            const column = page.columns[index];
            const direction = settings.sort?.column === column.number ? settings.sort.direction : undefined;
            const Icon = direction === "asc" ? ArrowUp : direction === "desc" ? ArrowDown : ArrowDownUp;
            const orderLabel = direction === "desc" ? t("Remove sorting from {0}", column.name)
              : t("Sort {0} in {1} order", column.name, direction === "asc" ? t("descending") : t("ascending"));
            return <>
              <button className="icon-button" type="button" aria-label={orderLabel} title={orderLabel} onClick={() => toggleSort(column.number)}>
                <Icon size={13} aria-hidden="true" />
              </button>
              <button className="icon-button" type="button" aria-label={t("Filter {0}", column.name)} title={t("Filter {0}", column.name)}
                data-filtered={settings.filters.some((filter) => filter.column === column.number)} onClick={() => openFilter(column)}>
                <ListFilter size={13} aria-hidden="true" />
              </button>
            </>;
          }} />
      ) : <p className="empty-state" role="status">{t("Loading data…")}</p>}

      {scope && <footer className="result-footer data-pagination">
        <label>{t("Rows per page")}
          <select value={settings.pageSize} onChange={(event) => {
            const pageSize = Number(event.target.value);
            setSettings((previous) => ({ ...previous, offset: 0, pageSize }));
          }}>
            {[10, 25, 50, 100, 200].map((size) => <option key={size} value={size}>{size}</option>)}
          </select>
        </label>
        <div className="data-page-controls" role="group" aria-label={t("Pagination")}>
          <PanelAction icon={ChevronLeft} label={t("Previous page")} disabled={busy || offset === 0} onClick={() => movePage(-1)} />
          <span role="status">{t("Page")} {offset / settings.pageSize + 1}{page && page.rows.length > 0 && ` · ${t("rows")} ${offset + 1}–${offset + page.rows.length}`}</span>
          <PanelAction icon={ChevronRight} label={t("Next page")} disabled={!page?.hasNext} onClick={() => movePage(1)} />
        </div>
      </footer>}

      <dialog className="cell-dialog data-filter-dialog" aria-labelledby={filterTitleId} ref={dialog}>
        <form onSubmit={submitFilter}>
          <h2 id={filterTitleId}>{t("Filter")} {filterColumn?.name}</h2>
          <label>{t("Condition")}
            <select value={operator} onChange={(event) => setOperator(event.target.value as Filter["operator"])}>
              {Object.entries(operators).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
            </select>
          </label>
          {(operator === "equals" || operator === "contains") && <label>{t("Value")}
            <input value={value} required={operator === "contains"} onChange={(event) => setValue(event.target.value)} />
          </label>}
          <div className="dialog-actions">
            <button className="button button-secondary" type="button" onClick={() => dialog.current?.close()}>{t("Cancel")}</button>
            <button className="button button-primary" type="submit">{t("Apply filter")}</button>
          </div>
        </form>
      </dialog>

      {edits.dialogs}
    </section>
  );
}
