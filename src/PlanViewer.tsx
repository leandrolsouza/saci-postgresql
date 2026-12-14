import { t, formats } from "./i18n";
import { AlertCircle, ChevronRight, ListTree } from "lucide-react";
import { useState, type ReactNode } from "react";

export type ExplainMode = "explain" | "analyze";
type PlanNode = {
  "Node Type": string;
  "Relation Name"?: string;
  "Index Name"?: string;
  "Plan Rows"?: number;
  "Total Cost"?: number;
  "Actual Rows"?: number;
  "Shared Read Blocks"?: number;
  "Temp Read Blocks"?: number;
  "Actual Loops"?: number;
  "Rows Removed by Filter"?: number;
  "Actual Total Time"?: number;
  Plans?: PlanNode[];
  [key: string]: unknown;
};

type PlanReport = {
  Plan: PlanNode;
  "Planning Time"?: number;
  "Execution Time"?: number;
};

export type ExecutionPlan = PlanReport[];

type Sample = { at: number; plan: ExecutionPlan; sql?: string };
const metric = (n?: number) => (n === undefined ? "—" : formats().metric.format(n));
export function insights(node: PlanNode, root: PlanNode) {
  const estimate = node["Plan Rows"],
    actual = node["Actual Rows"];
  const time = node["Actual Total Time"],
    total = root["Actual Total Time"];
  const delta =
    actual !== undefined && estimate !== undefined && node["Actual Loops"] !== 0 ? actual - estimate : undefined;
  const percent = time !== undefined && total ? (100 * time * (node["Actual Loops"] ?? 1)) / total : undefined;
  return {
    delta,
    percent,
    hot: (node["Total Cost"] ?? 0) > 0 && (node["Total Cost"] ?? 0) >= (root["Total Cost"] ?? 0) * 0.5,
    reads: node["Shared Read Blocks"],
    temp: node["Temp Read Blocks"],
  };
}
function guidance(node: PlanNode) {
  const kind = node["Node Type"];
  if (kind === "Seq Scan") {
    const actual = node["Actual Rows"],
      removed = node["Rows Removed by Filter"];
    if (actual != null && removed != null && actual + removed >= 10000 && removed > actual * 9 && node.Filter)
      return t(
        "This scan discarded over 90% of at least 10,000 rows per loop. Check filter selectivity, statistics and existing indexes before testing an index.",
      );
    return t(
      "Reads the relation sequentially. Small tables and queries returning many rows can benefit. Check table size and selectivity before considering an index.",
    );
  }
  if (kind.includes("Index"))
    return t("Uses an index to locate rows. Check heap fetches, block reads and repeated loops.");
  if (kind.includes("Sort")) return t("Orders rows. Check the sort method and temporary blocks for disk spills.");
  if (kind === "Nested Loop") return t("Repeats the inner operation for each outer row. Check loops and estimates.");
  if (kind.includes("Hash")) return t("Builds or probes a hash table. More than one batch can increase temporary I/O.");
  if (kind.includes("Merge Join")) return t("Combines ordered inputs. Check whether sorting them dominates the plan.");
  if (kind.includes("Aggregate")) return t("Reduces rows into groups. Compare the estimated and actual group counts.");
  if (kind.includes("Limit")) return t("Stops when enough rows have been returned. Child nodes may finish early.");
  if (kind.includes("Gather")) return t("Collects parallel worker results. Inclusive worker times can overlap.");
  return t("Inspect input rows, output rows and loops. Costs include children and are not milliseconds.");
}
function Comparison({ samples }: { samples: Sample[] }) {
  const [left, setLeft] = useState(1),
    [right, setRight] = useState(0);
  function summary(s: Sample) {
    const r = s.plan[0],
      n = r.Plan;
    return [
      n["Node Type"],
      metric(n["Total Cost"]),
      metric(n["Plan Rows"]),
      metric(n["Actual Rows"]),
      metric(r["Execution Time"]),
      metric(n["Shared Read Blocks"]),
      metric(n["Temp Read Blocks"]),
    ];
  }
  const a = summary(samples[left]),
    b = summary(samples[right]);
  function operations(node: PlanNode, path = "1"): string[] {
    const label = [path, node["Node Type"], node["Relation Name"], node["Index Name"]].filter(Boolean).join(" ");
    return [
      label +
        " · " +
        t("Cost") +
        " " +
        metric(node["Total Cost"]) +
        " · " +
        metric(node["Plan Rows"]) +
        " → " +
        metric(node["Actual Rows"]),
      ...(node.Plans ?? []).flatMap((child, i) => operations(child, path + "." + (i + 1))),
    ];
  }
  const before = operations(samples[left].plan[0].Plan),
    after = operations(samples[right].plan[0].Plan);
  function picker(value: number, change: (n: number) => void, label: string) {
    return (
      <select aria-label={label} value={value} onChange={(e) => change(+e.target.value)}>
        {samples.map((s, i) => (
          <option key={i} value={i}>
            #{samples.length - i} · {new Date(s.at).toLocaleTimeString()} ·{" "}
            {s.plan[0]["Execution Time"] === undefined ? "EXPLAIN" : "ANALYZE"}
          </option>
        ))}
      </select>
    );
  }
  return (
    <details className="plan-history">
      <summary>
        {t("Compare plans")} ({samples.length})
      </summary>
      <div className="plan-compare">
        {picker(left, setLeft, t("First plan"))} → {picker(right, setRight, t("Second plan"))}
      </div>
      {samples[left].sql !== samples[right].sql && <div className="plan-pair">
        <pre>{samples[left].sql}</pre><pre>{samples[right].sql}</pre>
      </div>}
      <table>
        <tbody>
          {[
            t("Root operation"),
            t("Total cost"),
            t("Estimated rows"),
            t("Actual rows"),
            t("Execution (ms)"),
            t("Shared blocks read"),
            t("Temporary blocks read"),
          ].map((label, i) => (
            <tr key={label} data-changed={a[i] !== b[i]}>
              <th>{label}</th>
              <td>{a[i]}</td>
              <td>{b[i]}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <div className="plan-pair">
        {[before, after].map((rows, i) => (
          <pre key={i}>{rows.join("\n")}</pre>
        ))}
      </div>
    </details>
  );
}

function PlanBranch({
  root,
  node,
  id,
  depth,
  selected,
  select,
}: {
  root: PlanNode;
  node: PlanNode;
  id: string;
  depth: number;
  selected: string;
  select: (id: string, node: PlanNode) => void;
}) {
  const [expanded, setExpanded] = useState(depth < 2);
  const stats = insights(node, root);
  const children = node.Plans ?? [];
  const relation = node["Relation Name"] ?? node["Index Name"];
  return (
    <li>
      <div className="plan-branch">
        {children.length > 0 ? (
          <button
            type="button"
            className="plan-expander"
            aria-expanded={expanded}
            aria-label={`${expanded ? t("Collapse") : t("Expand")} ${node["Node Type"]}`}
            onClick={() => setExpanded(!expanded)}
          >
            <ChevronRight size={14} />
          </button>
        ) : (
          <span className="plan-expander" aria-hidden="true" />
        )}
        <button
          type="button"
          className="plan-node"
          data-hot={stats.hot}
          aria-pressed={selected === id}
          onClick={() => select(id, node)}
        >
          <span className="plan-node-label">
            {node["Node Type"]}
            {relation && <small>{relation}</small>}
            <small>
              {stats.percent !== undefined && " · " + metric(stats.percent) + "%"}
              {stats.delta !== undefined && stats.delta !== 0 && " · Δ " + metric(stats.delta)}
              {!!stats.reads && " · " + t("Reads {0}", metric(stats.reads))}
            </small>
          </span>
          {node["Total Cost"] !== undefined && (
            <small className="plan-cost">
              {t("Cost")} {formats().metric.format(node["Total Cost"])}
            </small>
          )}
        </button>
      </div>
      {expanded && children.length > 0 && (
        <ul className="plan-children">
          {children.map((child, index) => (
            <PlanBranch
              root={root}
              key={index}
              id={`${id}.${index}`}
              node={child}
              depth={depth + 1}
              selected={selected}
              select={select}
            />
          ))}
        </ul>
      )}
    </li>
  );
}

function PlanContent({ plan }: { plan: ExecutionPlan }) {
  const root = plan[0]?.Plan;
  const [selected, setSelected] = useState<{ id: string; node: PlanNode } | null>(null);
  const [format, setFormat] = useState<"tree" | "json">("tree");
  const node = selected?.node ?? root;
  const stats = node && root ? insights(node, root) : undefined;
  const metrics = [
    { label: t("Total cost"), value: root?.["Total Cost"] },
    { label: t("Estimated rows"), value: root?.["Plan Rows"] },
    { label: t("Actual rows"), value: root?.["Actual Rows"] },
    { label: t("Planning"), value: plan[0]?.["Planning Time"], unit: " ms" },
    { label: t("Execution"), value: plan[0]?.["Execution Time"], unit: " ms" },
  ];
  return (
    <>
      {root && (
        <div className="plan-toolbar">
          <dl className="plan-metrics">
            {metrics.map(
              ({ label, value, unit }) =>
                value !== undefined && (
                  <div key={label}>
                    <dt>{label}</dt>
                    <dd>
                      {formats().metric.format(value)}
                      {unit}
                    </dd>
                  </div>
                ),
            )}
          </dl>
          <div className="output-switch" role="group" aria-label={t("Plan format")}>
            <button type="button" aria-pressed={format === "tree"} onClick={() => setFormat("tree")}>
              {t("Tree")}
            </button>
            <button type="button" aria-pressed={format === "json"} onClick={() => setFormat("json")}>
              JSON
            </button>
          </div>
        </div>
      )}
      {format === "json" || !root || !node ? (
        <pre className="plan-json" tabIndex={0} aria-label={t("Plan JSON")}>
          {JSON.stringify(plan, null, 2)}
        </pre>
      ) : (
        <div className="plan-body">
          <ul className="plan-tree" aria-label={t("Plan operations")}>
            <PlanBranch
              root={root}
              node={root}
              id="root"
              depth={0}
              selected={selected?.id ?? "root"}
              select={(id, node) => setSelected({ id, node })}
            />
          </ul>
          <section className="plan-details" aria-label={t("Operation details")}>
            <h3>{node["Node Type"]}</h3>
            <p className="plan-guide">{guidance(node)}</p>
            {stats && (
              <div className="plan-guide">
                {stats.hot && <strong>{t("High inclusive cost")} · </strong>}
                {stats.delta !== undefined && (
                  <span>
                    {t("Actual minus estimated rows")} {metric(stats.delta)} ·{" "}
                  </span>
                )}
                {stats.percent !== undefined && (
                  <span>
                    {t("Inclusive time")} {metric(stats.percent)}% ·{" "}
                  </span>
                )}
                {stats.reads !== undefined && (
                  <span>
                    {t("Shared blocks read")} {stats.reads} · {t("Temporary blocks read")} {stats.temp ?? 0}
                  </span>
                )}
              </div>
            )}
            <dl>
              {Object.entries(node)
                .filter(([name]) => name !== "Node Type" && name !== "Plans")
                .map(([name, value]) => (
                  <div key={name}>
                    <dt>{name}</dt>
                    <dd>
                      {typeof value === "number"
                        ? formats().metric.format(value)
                        : typeof value === "string"
                          ? value
                          : JSON.stringify(value)}
                    </dd>
                  </div>
                ))}
            </dl>
          </section>
        </div>
      )}
    </>
  );
}

import { DiagnosticCopy } from "./Productivity";

export function PlanViewer({
  samples,
  analyze,
  mode,
  database,
  plan,
  error,
  cancelled,
  running,
  cancelling,
  viewSwitch,
  layoutAction,
}: {
  samples?: Sample[];
  analyze?: () => void;
  mode: ExplainMode;
  database?: string;
  plan?: ExecutionPlan | null;
  error: string;
  cancelled: boolean;
  running: boolean;
  cancelling: boolean;
  viewSwitch?: ReactNode;
  layoutAction: ReactNode;
}) {
  return (
    <section className="panel result-panel" aria-labelledby="plan-title" aria-busy={running}>
      <div className="panel-header">
        <h2 className={viewSwitch ? "output-title-hidden" : "panel-title"} id="plan-title">
          <ListTree size={17} />
          {t("Execution plan")}
        </h2>
        {viewSwitch}
        {database && (
          <span className="result-database" title={t("Plan database: {0}", database)}>
            {database}
          </span>
        )}
        <div className="result-tools">
          {plan && analyze && <button className="button button-secondary" onClick={analyze}>{t("Analyze with Saci AI")}</button>}
          <span className="elapsed">{mode === "analyze" ? "EXPLAIN ANALYZE" : "EXPLAIN"}</span>
          {layoutAction}
        </div>
      </div>
      {error && (
        <div className="error query-error" role="alert">
          <AlertCircle size={16} />
          <span>{error}</span>
          <DiagnosticCopy text={error} />
        </div>
      )}
      {plan && samples && samples.length > 1 && <Comparison samples={samples} />}
      {plan && <PlanContent plan={plan} />}
      {cancelled && (
        <p className="result-notice" role="status">
          {t("Plan generation canceled.")}
        </p>
      )}
      {running && (
        <p className="result-notice" role="status">
          {cancelling ? t("Waiting for cancellation…") : t("Generating plan…")}
        </p>
      )}
    </section>
  );
}
