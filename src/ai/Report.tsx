import { useState } from "react";

import { formats } from "../i18n";
import { l } from "./settings";

export type Grid = { columns: string[]; rows: (string | null)[][]; truncated: boolean };
export type Turn = {
  id: string;
  question: string;
  answer: string;
  sql: string;
  model: string;
  grid?: Grid;
  elapsedMs?: number;
  title?: string;
  parentId?: string;
  error?: string;
  tokens?: string;
  conversationId?: string;
  shared?: boolean;
  context?: string;
  at: number;
};
export function csv(grid: Grid) {
  return [grid.columns, ...grid.rows]
    .map((row) => row.map((cell) => (cell === null ? "" : '"' + cell.replaceAll('"', '""') + '"')).join(","))
    .join("\r\n");
}
export function report(turns: Turn[]) {
  // Keep model output and database values inert in Markdown viewers.
  function block(text: string, kind = "text") {
    const length = Math.max(3, ...Array.from(text.matchAll(/^ *~+/gm), (m) => m[0].trim().length + 1));
    const fence = "~".repeat(length);
    return fence + kind + "\n" + text + "\n" + fence;
  }
  return (
    "# Saci AI\n\n" +
    turns
      .map((t, i) => {
        const summary = t.grid
          ? metrics(t.grid)
              .map(
                (m) =>
                  m.name +
                  " · min " +
                  m.min +
                  " · max " +
                  m.max +
                  (m.delta === null || m.numbers.length < 2
                    ? ""
                    : " · Δ " + formats().metric.format(m.delta) + "%"),
              )
              .join("\n")
          : "";
        return [
          "## " + (i + 1) + " · " + new Date(t.at).toLocaleString(),
          block([t.question, t.model, t.answer].filter(Boolean).join("\n\n")),
          t.sql && block(t.sql, "sql"),
          t.error && block(t.error),
          t.grid?.truncated ? l("Limited preview", "Prévia limitada") : "",
          summary && block(summary),
          t.grid && block(csv(t.grid), "csv"),
        ]
          .filter(Boolean)
          .join("\n\n");
      })
      .join("\n\n")
  );
}
export function metrics(grid: Grid) {
  return grid.columns.flatMap((name, i) => {
    const values = grid.rows.map((row) => row[i]);
    if (!values.length || values.some((v) => !v?.trim() || !Number.isFinite(Number(v)))) return [];
    const numbers = values.map(Number);
    const first = numbers[0],
      last = numbers[numbers.length - 1];
    return [
      {
        name,
        i,
        numbers,
        first,
        last,
        min: Math.min(...numbers),
        max: Math.max(...numbers),
        delta: first === 0 ? null : (100 * (last - first)) / Math.abs(first),
      },
    ];
  });
}
export function ResultChart({ grid }: { grid: Grid }) {
  const [column, select] = useState<number>();
  const [category, label] = useState(0);
  const [from, start] = useState(0);
  const [to, end] = useState(grid.rows.length - 1);
  const series = metrics(grid);
  const m = series.find((x) => x.i === column) ?? series.find((x) => x.i !== category) ?? series[0];
  const n = formats().metric.format;
  const change =
    m && m.numbers[from] !== 0 ? (100 * (m.numbers[to] - m.numbers[from])) / Math.abs(m.numbers[from]) : null;

  return (
    <div className="ai-report">
      <div className="ai-row">
        <strong>
          {grid.rows.length} {grid.rows.length === 1 ? l("row", "linha") : l("rows", "linhas")}{" "}
          {grid.truncated && l("· limited preview", "· prévia limitada")}
        </strong>
        {!m && grid.rows.length > 1 && (
          <span>
            {l("No numeric column available for a chart.", "Não há coluna numérica para gerar o gráfico.")}
          </span>
        )}
      </div>
      {grid.rows.length === 1 && (
        <div className="ai-kpi">
          {grid.columns.slice(0, 6).map((c, i) => (
            <div key={i}>
              {c}
              <strong>{grid.rows[0][i] ?? "NULL"}</strong>
            </div>
          ))}
        </div>
      )}
      {m && grid.rows.length > 1 && (
        <>
          <div className="ai-row">
            <select
              aria-label={l("Category", "Categoria")}
              value={category}
              onChange={(e) => label(+e.target.value)}
            >
              {grid.columns.map((c, i) => (
                <option value={i} key={i}>
                  {c}
                </option>
              ))}
            </select>
            <select aria-label={l("Measure", "Medida")} value={m.i} onChange={(e) => select(+e.target.value)}>
              {series.map((c) => (
                <option key={c.i} value={c.i}>
                  {c.name}
                </option>
              ))}
            </select>
          </div>
          <details>
            <summary>{l("Compare periods", "Comparar períodos")}</summary>
            <div className="ai-row">
              {[from, to].map((value, index) => (
                <select
                  key={index}
                  aria-label={index ? l("End", "Fim") : l("Start", "Início")}
                  value={value}
                  onChange={(e) => (index ? end : start)(+e.target.value)}
                >
                  {grid.rows.map((row, i) => (
                    <option key={i} value={i}>
                      {row[category] ?? "NULL"} · {row[m.i]}
                    </option>
                  ))}
                </select>
              ))}
            </div>
            {l("Difference", "Diferença")} {n(m.numbers[to] - m.numbers[from])}
          </details>
          <div className="ai-kpi">
            <div>
              Min<strong>{n(m.min)}</strong>
            </div>
            <div>
              Max<strong>{n(m.max)}</strong>
            </div>
            <div>
              {grid.rows[from][category]} → {grid.rows[to][category]}
              <strong>{change === null ? "—" : n(change) + "%"}</strong>
            </div>
          </div>
          <div className="ai-bars">
            {m.numbers.slice(0, 30).map((v, i) => (
              <div key={i}>
                <span title={grid.rows[i][category] ?? "NULL"}>{grid.rows[i][category] ?? "NULL"}</span>
                <div>
                  <i
                    style={{
                      background: v < 0 ? "var(--danger)" : "var(--primary)",
                      width: (Math.abs(v) / (Math.max(Math.abs(m.min), Math.abs(m.max)) || 1)) * 100 + "%",
                    }}
                  />
                </div>
                <b>{n(v)}</b>
              </div>
            ))}
          </div>
          {grid.rows.length > 30 && (
            <small>{l("Chart shows first 30 rows", "Gráfico com as primeiras 30 linhas")}</small>
          )}
        </>
      )}
    </div>
  );
}
