import { ResultChart, type Grid } from "./ai/Report";
import { l } from "./ai/settings";
import { DiagnosticCopy } from "./Productivity";
import { t, formats } from "./i18n";
import { invoke, isTauri } from "@tauri-apps/api/core";
import { AlertCircle, Download, LoaderCircle, Table2, Terminal, type LucideIcon } from "lucide-react";
import { useId, useRef, useState, type ReactNode } from "react";
import type { CatalogScope, Column, RelationTarget } from "./catalog";
import { useGridEdits, type EditMetadata } from "./gridEdits";
import type { ExecutionPlan } from "./PlanViewer";
import { createPortal } from "react-dom";
import { ResultGrid, GridMenu } from "./ResultGrid";
import { ResultTabs } from "./ResultTabs";

type StatementResult = {
  columns: string[] | null;
  rows: (string | null)[][];
  rowCount: number;
  truncated: boolean;
  csvError: string | null;
};

export type TransactionState = "idle" | "open" | "aborted" | "unknown";

type Progress={rows:number;wire:number;grid:number;disk:number;quick:boolean};
function metrics(p:Progress){
  const kb=(n:number)=>formats().numbers.format(Math.ceil(n/1024));
  return t("{0} read · DataRow {1} KiB · Grid ≈{2} KiB · Temp {3} KiB",p.rows,kb(p.wire),kb(p.grid),kb(p.disk));
}
export type QueryResult = {
  aiPreview?: boolean;
  historyRecorded?:boolean;
  progress?:Progress;
  statements: StatementResult[];
  csvId: string | null;
  plan: ExecutionPlan | null;
  elapsedMs: number;
  error: string | null;
  errorPosition?: number | null;
  cancelled: boolean;
  transaction: TransactionState;
  historyError: string | null;
  executionId: string | null;
  editTarget: { relation: RelationTarget; edit: EditMetadata; columns: Column[]; valueContext: string[] } | null;
};

export function PanelAction({ label, icon: Icon, onClick, disabled }: {
  label: string;
  icon: LucideIcon;
  onClick?: () => void;
  disabled?: boolean;
}) {
  return (
    <span className="panel-action" title={label}>
      <button className="button button-secondary" type="button" aria-label={label} onClick={onClick} disabled={disabled}>
        <Icon size={16} aria-hidden="true" />
      </button>
    </span>
  );
}

function ExportMenu({ source, feedback }: { feedback: HTMLDivElement | null; source: { preview: Grid } | { tabId: number; csvId: string; index: number } }) {
  const [format,setFormat]=useState("csv");
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState("");
  const pending = useRef(false);

  async function save(format: string) {
    setFormat(format);
    if (pending.current) return;
    pending.current = true;
    setSaving(true);
    setSaved(false);
    setError("");
    try {
      setSaved(await ("preview" in source
        ? invoke<boolean>("export_preview", { columns: source.preview.columns, rows: source.preview.rows, format })
        : invoke<boolean>("export_csv", { tabId: source.tabId, resultId: source.csvId, statementIndex: source.index, format })));
    } catch (reason) {
      setError(t("Could not export. {0}", String(reason)));
    } finally {
      pending.current = false;
      setSaving(false);
    }
  }

  return (
    <>
      <GridMenu label={saving ? t("Saving…") : t("Export format")} caption={t("Export")}
        icon={saving ? LoaderCircle : Download} disabled={saving}
        items={["csv", "xlsx", "json"].map(value => ({ label: t("Export {0}", value.toUpperCase()), run: () => void save(value) }))} />
      {feedback && saved && createPortal(<span role="status">{t("Saved {0}", format.toUpperCase())}</span>, feedback)}
      {feedback && error && createPortal(<span className="csv-export-error" role="alert">{error}</span>, feedback)}
    </>
  );
}



export function QueryResults({
  chart,
  progress,onRelated,sessionId, scope, database, result, index, onIndexChange, error, running, cancelling, editDisabled, visible = true,
  columnWidths, onColumnWidthsChange, onResetColumnWidths, columnOrder, onColumnOrderChange, viewSwitch, layoutAction,
  emptyHint = t("Click Run to see results here."),
}: {
  chart?: boolean;
  progress?:Progress;
  onRelated:(target:RelationTarget)=>void;
  sessionId?: number;
  scope?: CatalogScope;
  database?: string;
  result?: QueryResult;
  index: number;
  onIndexChange: (index: number) => void;
  error: string;
  running: boolean;
  cancelling: boolean;
  editDisabled?: boolean;
  visible?: boolean;
  columnWidths?: ReadonlyMap<string, number>;
  onColumnWidthsChange: (widths: [string, number][]) => void;
  onResetColumnWidths?: () => void;
  columnOrder?: string[];
  onColumnOrderChange: (order: string[]) => void;
  viewSwitch?: ReactNode;
  layoutAction: ReactNode;
  emptyHint?: string;
}) {
  const selected = result?.statements[index];
  const total = result?.statements.length ?? 0;
  const panelId = useId();
  const [toolbar, setToolbar] = useState<HTMLDivElement | null>(null);
  const [feedback, setFeedback] = useState<HTMLDivElement | null>(null);
  const target = result?.editTarget;
  const data = selected?.columns ? {columns:selected.columns, rows:selected.rows, truncated:selected.truncated} : undefined;
  const edits = useGridEdits({ onRelated,relation: target?.relation, scope, database, query: true, disabled: editDisabled,
    page: target && selected ? { ...target, rows: selected.rows } : undefined,
  });
  if (!visible) return edits.dialogs;
  return (
    <section className="panel result-panel query-results" aria-labelledby="result-title" aria-busy={running}>
      <div className="panel-header">
        <h2 id="result-title" className={viewSwitch ? "output-title-hidden" : "panel-title"}><Table2 size={17} /> {t("Results")}</h2>
        {viewSwitch}
        {!chart && data && <div className="grid-toolbar-host" ref={setToolbar} />}
        <div className="result-tools">
          {!chart && edits.toolbar}
          {result?.aiPreview && data && isTauri() && <ExportMenu feedback={feedback} source={{preview:data}} />}
          {sessionId !== undefined && selected?.columns && !selected.csvError && result?.csvId && (
            <ExportMenu feedback={feedback} key={`${result.csvId}:${index}`} source={{tabId:sessionId,csvId:result.csvId,index}} />
          )}
          {layoutAction}
        </div>
      </div>
      {total > 1 && <ResultTabs total={total} index={index} onIndexChange={onIndexChange} panelId={panelId} />}
      <div className="result-content" id={panelId} role={total > 1 ? "tabpanel" : undefined}
        aria-labelledby={total > 1 ? `${panelId}-tab-${index}` : undefined} tabIndex={total > 1 && !selected?.columns ? 0 : undefined}>
        {error && <div className="error query-error" role="alert"><AlertCircle size={16} /><span>{error}</span><DiagnosticCopy text={error}/></div>}
        {selected?.csvError && <div className="error query-error" role="alert"><AlertCircle size={16} /><span>{t("Could not prepare CSV.")} {selected.csvError}</span></div>}
        {result?.cancelled && <p className="result-notice" role="status">{t("Query canceled.")}</p>}
        {edits.notice && <p className="data-edit-notice" role="status">{edits.notice} {edits.needsRefresh && t("Run the query again to refresh the results.")}</p>}
        {result?.progress?.quick && <strong className="result-notice">{t("Quick preview · Exports contain only the limited result.")}</strong>}
        {running && progress && <div role="status" className="result-footer">{metrics(progress)}</div>}
        {chart && data ? <ResultChart key={index} grid={data} /> : selected?.columns ? (
          <ResultGrid relation={target?.relation} key={index} toolbarHost={toolbar} feedbackHost={feedback} onResetColumnWidths={onResetColumnWidths} columns={selected.columns} rows={edits.rows ?? selected.rows} truncated={selected.truncated}
            cellActions={edits.cellActions} cellPending={edits.cellPending}
            columnWidths={columnWidths} onColumnWidthsChange={onColumnWidthsChange}
            columnOrder={columnOrder} onColumnOrderChange={onColumnOrderChange} />
        ) : selected ? (
          <div className="empty-state"><span className="empty-icon"><Terminal size={22} /></span><strong>{t("Statement complete")}</strong><p>{t("Rows affected:")} {formats().numbers.format(selected.rowCount)}</p></div>
        ) : !result?.cancelled && (!error || running) && (
          <div className="empty-state" role="status">
            <span className="empty-icon"><Table2 size={22} /></span>
            <strong>{running ? (cancelling ? t("Waiting for PostgreSQL to finish the query…") : t("Running query…")) : result ? t("No results") : t("No queries run")}</strong>
            {!running && !result && <p>{emptyHint}</p>}
          </div>
        )}
        {(result || database) && <div className="result-footer query-summary">
          {selected?.columns && <span role="status">{selected.truncated && result?.aiPreview ? l("Limited preview","Prévia limitada")+" · "+selected.rows.length : selected.truncated ? t("Showing {0} of {1} rows", formats().numbers.format(selected.rows.length), formats().numbers.format(selected.rowCount)) : `${formats().numbers.format(selected.rows.length)} ${selected.rows.length === 1 ? t("row") : t("rows")}`}</span>}
          {result && <span>{formats().numbers.format(result.elapsedMs)} ms</span>}
          {database && <span className="result-database" title={t("Result database: {0}", database)}>{database}</span>}
          <div className="grid-feedback" ref={setFeedback} />
          {result?.progress && <span className="query-metrics" title={metrics(result.progress)}>{metrics(result.progress)}</span>}
        </div>}
      </div>
      {edits.dialogs}
    </section>
  );
}
