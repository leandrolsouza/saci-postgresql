import { useState } from "react";
import { formats, t } from "./i18n";
import type { CatalogScope } from "./catalog";
import { usePerformanceHistory, type Counter } from "./PerformanceHistory";

export type Statement = {
  id: string;
  userid: number;
  top: boolean;
  since: string | null;
  sql: string | null;
  truncated: boolean;
  calls: number;
  total: number;
  reads: number;
};
type Snapshot = { at: Date; statements: Statement[]; refresh?: number };
type Metric = "calls" | "mean" | "total" | "reads";
const key = (s: Counter) => [s.userid, s.id, s.top].join("/");
const index = <T extends Counter>(rows: T[]) => new Map(rows.map(s => [key(s), s]));

export function metrics(end: Counter, start?: Counter) {
  if (start && (start.since !== end.since || end.calls < start.calls ||
      end.total < start.total || end.reads < start.reads)) return;
  const calls = end.calls - (start?.calls ?? 0);
  const total = end.total - (start?.total ?? 0);
  return { calls, total, reads: end.reads - (start?.reads ?? 0), mean: calls ? total / calls : null };
}

function display(metric: Metric, n: number | null) {
  if (n === null) return "—";
  if (metric === "total" && n >= 1000) return formats().metric.format(n / 1000) + " s";
  return formats().metric.format(n) + (metric === "total" || metric === "mean" ? " ms" : "");
}

export function QueryMonitor({ scope, snapshot, search, onOpen, error }: {
  error?: string;
  scope?: CatalogScope;
  snapshot: Snapshot;
  search: string;
  onOpen?: (sql: string) => void;
}) {
  const [order, sort] = useState<Metric>("total");
  const [limit, setLimit] = useState(50);
  const [start, setStart] = useState<Snapshot>();
  const [split, setSplit] = useState<Snapshot>();
  const history = usePerformanceHistory(scope, snapshot, !error);
  const saved = history.samples;
  const first = saved ? index(saved[0]) : start && index(start.statements);
  const second = saved ? index(saved[1]) : split && index(split.statements);
  const baseline = saved ? index(saved[2]) : second ?? first;
  const live = saved && index(snapshot.statements);
  const columns = {
    calls: t("Executions"), mean: t("Mean time"), total: t("Total time"), reads: t("Shared blocks read"),
  };
  const rows = (saved?.[3] ?? snapshot.statements).slice(0, 10000).flatMap(end => {
    const id = key(end);
    const currentRow = live?.get(id);
    const s = "sql" in end ? end as Statement
      : { ...end, sql: currentRow?.since === end.since ? currentRow.sql : null, truncated: currentRow?.truncated ?? false };
    const a = first?.get(id), b = second?.get(id);
    const from = baseline?.get(id);
    const current = !baseline || from ? metrics(end, from) : undefined;
    const previous = a && b && metrics(b, a);
    if (!current || (second && !previous)) return [];
    if (!current.calls && !previous?.calls) return [];
    return [{ s, id, current, previous }];
  }).filter(({s, id}) => (id + " " + (s.sql ?? "")).toLowerCase().includes(search.toLowerCase()))
    .sort((a, b) => (b.current[order] ?? -1) - (a.current[order] ?? -1));
  const duration = (a: Snapshot, b: Snapshot) => formats().metric.format((b.at.getTime() - a.at.getTime()) / 1000) + " s";
  if (error && !history.browsing) return <><p role="alert">{error}</p>{history.controls}</>;
  return <>
    {error && <small role="alert">{error}</small>}
    {history.controls}
    {!history.browsing && <div className="admin-controls">
      <strong>pg_stat_statements</strong>
      {!start ? <button disabled={history.busy} onClick={() => { history.capture(); setStart(snapshot); }}>{t("Start period A")}</button> : <>
        <small>A · {duration(start, split ?? snapshot)}</small>
        {split ? <small>B · {duration(split, snapshot)}</small> :
          <button disabled={history.busy || snapshot === start} onClick={() => { history.capture(); setSplit(snapshot); }}>{t("Start period B")}</button>}
        <button onClick={() => { setStart(undefined); setSplit(undefined); }}>{t("Show cumulative totals")}</button>
      </>}
    </div>}
    {history.browsing && !saved ? <small>{t("Choose saved captures and compare the two periods.")}</small> : <>
    <small>{saved ? t("Saved counters · SQL is shown only when still available in the live report.") : start ? t("Refresh to measure activity. Only entries with continuous counters are compared.") :
      t("Rank by column. Review SQL and replace parameters like $1 before EXPLAIN.")}</small>
    {snapshot.statements.length > 10000 && <small>{t("Limited to the top 10,000 by cumulative time.")}</small>}
    <div className="admin-scroll">
      <table className="statement-list">
        <thead><tr><th>SQL</th>
          {(Object.keys(columns) as Metric[]).map(m => <th key={m} aria-sort={order === m ? "descending" : "none"}>
            <button aria-pressed={order === m} onClick={() => sort(m)}>{columns[m]}{order === m && " ↓"}</button>
          </th>)}
          <th></th>
        </tr></thead>
        <tbody>{rows.slice(0, limit).map(({ s, id, current, previous }) => (
          <tr key={id}>
            <td><small>#{s.id} · UID {s.userid}{!s.top && " · " + t("Nested statement")}</small>
              {s.sql && <pre>{s.sql}{s.truncated && "…"}</pre>}
            </td>
            {(Object.keys(columns) as Metric[]).map(m => {
              const value = current[m], prior = previous?.[m];
              const diff = prior && value !== null ? 100 * (value - prior) / prior : null;
              return <td key={m}>
                {previous && "B · "}{display(m, value)}
                {previous && <small>A · {display(m, previous[m])}</small>}
                {diff !== null && <small>{diff > 0 ? "+" : ""}{formats().metric.format(diff)}%</small>}
              </td>;
            })}
            <td>{s.truncated ? <small>{t("SQL truncated")}</small> : s.sql && onOpen &&
              <button onClick={() => onOpen(s.sql!)}>{t("Open in SQL editor")}</button>}</td>
          </tr>
        ))}</tbody>
      </table>
      {!rows.length && <p role="status">{t("No visible statements for this period and filter.")}</p>}
      {rows.length > limit && <button onClick={() => setLimit(limit + 50)}>{t("More")} ({rows.length - limit})</button>}
    </div>
    </>}
  </>;
}
