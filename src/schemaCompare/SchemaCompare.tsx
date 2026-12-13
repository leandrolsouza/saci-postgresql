import { useEffect, useMemo, useState } from "react";
import { Channel, invoke, isTauri } from "@tauri-apps/api/core";
import { SyncDialog } from "./SyncDialog";
import { ArrowLeftRight, Download, FileCode2, Settings2, FolderOpen, Save, Sparkles } from "lucide-react";
import { SavedComparisons } from "./SavedComparisons";
import { Analysis } from "./Analysis";
import { diffWordsWithSpace } from "diff";
import type { ObjectSource } from "../ObjectCatalog";
import type { Schema } from "../catalog";
import { t } from "../i18n";
import { initialSelection, label, migration, status, type Change, type Comparison } from "./plan";
import "./schemaCompare.css";

type SnapshotFile = { name: string; data: { version: number; schema: string; objects: unknown[] } };
export type Side = { id: string; schema: string; file?: SnapshotFile };
export type Source = ObjectSource & {
  database?: string;
  endpoint?: string;
  readOnly?: boolean;
  aiKey?: string;
  private?: boolean;
};
function resolve(
  side: Side,
  sources: Source[],
): (Omit<Source, "scope"> & { scope?: Source["scope"] }) | undefined {
  if (side.file) return { key: side.id, label: side.file.name, environment: "", readOnly: true };
  return sources.find((s) => s.scope.connectionId === side.id);
}
const kinds = {
  ownership: "Sequence ownership",
  table: "Table",
  column: "Column",
  sequence: "Sequence",
  view: "View",
  index: "Index",
  primaryKey: "Primary key",
  foreignKey: "Foreign key",
  unique: "Unique",
  check: "Check",
} as const;
const filters = {
  all: "Differences",
  add: "Added",
  alter: "Changed",
  remove: "Removed",
  equal: "Identical",
} as const;
const risks = ["Low", "Moderate", "High", "Destructive"] as const;
const symbols = { add: "+", alter: "~", remove: "−", equal: "=" };
const quote = (s: string) => '"' + s.replaceAll('"', '""') + '"';

function Picker({
  sources,
  side,
  set,
  origin,
  runFile,
}: {
  sources: ObjectSource[];
  side: Side;
  set: (s: Side) => void;
  origin: boolean;
  runFile: (work: () => Promise<string | undefined>) => void;
}) {
  const [schemas, update] = useState<Schema[]>([]);
  const [error, fail] = useState("");
  const scope = sources.find((s) => s.scope.connectionId === side.id)?.scope;
  useEffect(() => {
    let active = true;
    update([]);
    fail("");
    if (scope && isTauri())
      invoke<Schema[]>("list_schemas", { scope }).then(
        (rows) => {
          if (!active) return;
          const options = rows.filter((s) => !s.name.startsWith("pg_") && s.name !== "information_schema");
          update(options);
          if (!side.schema) set({ ...side, schema: options[0]?.name ?? "" });
          else if (!options.some((s) => s.name === side.schema)) {
            fail(t("Schema unavailable."));
            set({ ...side, schema: "" });
          }
          if (!options.length) fail(t("No schemas available."));
        },
        (e) => {
          if (active) fail(String(e));
        },
      );
    return () => {
      active = false;
    };
  }, [scope?.connectionId, scope?.tabId]);
  const title = origin ? t("Source") : t("Destination");
  function loadFile() {
    runFile(async () => {
      const file = await invoke<[string, SnapshotFile["data"]] | null>("open_schema_snapshot");
      if (file) {
        const [name, data] = file;
        set({ id: crypto.randomUUID(), schema: data.schema, file: { name, data } });
      }
      return undefined;
    });
  }
  function saveFile() {
    if (!scope || !side.schema) return;
    runFile(async () => {
      const name = await invoke<string | null>("save_schema_snapshot", {
        endpoint: { scope, schema: side.schema },
      });
      return name ? t("Snapshot saved · {0}", name) : undefined;
    });
  }
  return (
    <div className="sc-picker">
      <strong>
        {title}
        <button
          className="icon-button"
          disabled={!isTauri()}
          onClick={loadFile}
          aria-label={t("Open snapshot · {0}", title)}
          title={t("Open snapshot · {0}", title)}
        >
          <FolderOpen size={15} />
        </button>
        <button
          className="icon-button"
          disabled={!scope || !side.schema || !isTauri()}
          onClick={saveFile}
          aria-label={t("Save snapshot · {0}", title)}
          title={t("Save snapshot · {0}", title)}
        >
          <Save size={15} />
        </button>
      </strong>
      <select
        title={sources.find((s) => s.scope.connectionId === side.id)?.label}
        aria-label={title}
        value={scope || side.file ? side.id : ""}
        onChange={(e) => set({ id: e.target.value, schema: "" })}
      >
        <option disabled value="">
          {t("Choose a connection")}
        </option>
        {side.file && <option value={side.id}>{side.file.name}</option>}
        {sources.map((s) => (
          <option key={s.key} value={s.scope.connectionId}>
            {[s.environment, s.label].filter(Boolean).join(" · ")}
          </option>
        ))}
      </select>
      <select
        aria-label={origin ? t("Source schema") : t("Destination schema")}
        value={side.schema}
        disabled={!!side.file || !schemas.length}
        onChange={(e) => set({ ...side, schema: e.target.value })}
      >
        <option disabled value="">
          {t("Choose a schema")}
        </option>
        {side.file && <option>{side.schema}</option>}
        {schemas.map((s) => (
          <option key={s.oid}>{s.name}</option>
        ))}
      </select>
      {error && <span role="alert">{error}</span>}
    </div>
  );
}

function Definitions({ change: c }: { change: Change }) {
  const parts = useMemo(
    () => diffWordsWithSpace(c.target ?? "", c.source ?? "", { timeout: 100, maxEditLength: 1000 }),
    [c],
  );
  return (
    <div className="sc-defs">
      {[true, false].map((source) => (
        <section key={String(source)}>
          <strong>{source ? t("Source") : t("Destination")}</strong>
          <pre>
            {(source ? c.source : c.target) === null
              ? "—"
              : (parts?.map((p, i) =>
                  (source ? p.removed : p.added) ? null : (
                    <span key={i} className={p.added ? "sc-add" : p.removed ? "sc-remove" : ""}>
                      {p.value}
                    </span>
                  ),
                ) ?? (source ? c.source : c.target))}
          </pre>
        </section>
      ))}
    </div>
  );
}

export function SchemaCompare({
  sources,
  initial,
  open,
  onRunning,
  onCommit,
}: {
  sources: Source[];
  onRunning?: (running: boolean) => void;
  onCommit?: (id: string) => void;
  initial: Side;
  open: (id: string, sql: string, sourceId: string) => void;
}) {
  const [left, setLeft] = useState(initial);
  const [right, setRight] = useState<Side>({
    id: (sources.find((s) => s.scope.connectionId !== initial.id) ?? sources[0])?.scope.connectionId ?? "",
    schema: "",
  });
  const [options, setOptions] = useState(false);
  const [ignoreIndexes, indexes] = useState(false);
  const [ignoreConstraints, constraints] = useState(false);
  const [result, show] = useState<Comparison>();
  const [busy, wait] = useState(false);
  const [reviewing, review] = useState(false);
  const [summary, report] = useState("");
  const [message, notify] = useState("");
  const [selected, select] = useState(new Set<number>());
  const [filter, filterBy] = useState<keyof typeof filters>("all");
  const [search, find] = useState("");
  const [current, focus] = useState(0);
  const [page, view] = useState("diff");
  const [original, restore] = useState<{ result: Comparison; selected: Set<number> }>();
  const a = resolve(left, sources);
  const b = resolve(right, sources);
  const offline = !!(left.file || right.file);
  const [analysis, analyze] = useState(false);
  const [presetRevision, reload] = useState(0);
  const [filePending, setFilePending] = useState(false);
  async function runFile(work: () => Promise<string | undefined>) {
    if (busy || !isTauri()) return;
    setFilePending(true);
    wait(true);
    notify("");
    report("");
    try {
      report((await work()) ?? "");
    } catch (e) {
      notify(String(e));
    } finally {
      setFilePending(false);
      wait(false);
    }
  }
  const valid =
    a && b && left.schema && right.schema && (left.id !== right.id || left.schema !== right.schema);
  function reset() {
    report("");
    restore(undefined);
    show(undefined);
    notify("");
    filterBy("all");
    find("");
    view("diff");
  }
  async function compare(verifying = false) {
    if (!valid || !a || !b || !isTauri()) return;
    if (!verifying) reset();
    wait(true);
    try {
      const data = await invoke<Comparison>("compare_schemas", {
        source: left.file ? { snapshot: left.file.data } : { scope: a.scope, schema: left.schema },
        target: right.file ? { snapshot: right.file.data } : { scope: b.scope, schema: right.schema },
        ignoreIndexes,
        ignoreConstraints,
      });
      if (verifying) reset();
      show(data);
      select(initialSelection(data.changes));
      focus(0);
      return data;
    } catch (e) {
      show(undefined);
      notify(String(e));
    } finally {
      wait(false);
    }
  }
  const changes = result?.changes ?? [];
  const ids = changes
    .map((_, i) => i)
    .filter((i) => changes[i].source !== null || changes[i].target !== null);
  const matches = (i: number, f: keyof typeof filters) =>
    f === "all" ? status(changes[i]) !== "equal" : status(changes[i]) === f;
  const visible = ids.filter(
    (i) => matches(i, filter) && label(changes[i]).toLowerCase().includes(search.toLowerCase()),
  );
  const groups = new Map<string, number[]>();
  for (const i of visible) {
    const c = changes[i];
    const group = c.parent || (c.kind === "table" ? c.name : t(kinds[c.kind as keyof typeof kinds]));
    if (!groups.has(group)) groups.set(group, []);
    groups.get(group)!.push(i);
  }
  const id = visible.includes(current) ? current : visible[0];
  const c = changes[id];
  const title =
    [a?.environment, a?.label].filter(Boolean).join(" · ") +
    " / " +
    left.schema +
    " → " +
    [b?.environment, b?.label].filter(Boolean).join(" · ") +
    " / " +
    right.schema;
  const plan = result && valid ? migration(result, selected, title) : undefined;
  const sql = plan?.sql ?? "";
  const execution = plan?.execution;
  async function synchronize(update: (n: number) => void) {
    if (!isTauri() || !execution || !a || !b?.database || b.readOnly || !valid || offline) {
      review(false);
      return;
    }
    onRunning?.(true);
    report("");
    notify("");
    try {
      const progress = new Channel<number>();
      progress.onmessage = update;
      await invoke("synchronize_schema", {
        source: { scope: a.scope, schema: left.schema },
        target: { scope: b.scope, schema: right.schema },
        request: { ...execution, database: b.database, ignoreIndexes, ignoreConstraints },
        progress,
      });
    } catch (error) {
      notify(t("Synchronization stopped. Compare again before retrying.") + " " + String(error));
      show(undefined);
      review(false);
      onRunning?.(false);
      return;
    }
    try {
      update(execution.preview.length + 1);
      onCommit?.(right.id);
      const after = await compare(true);
      report(
        after
          ? t(
              "Migration committed. Remaining differences: {0}.",
              after.changes.filter((c) => status(c) !== "equal").length,
            )
          : t("Migration committed, but verification failed. Compare again."),
      );
    } finally {
      review(false);
      onRunning?.(false);
    }
  }
  async function save() {
    if (!isTauri() || !sql) return;
    try {
      notify((await invoke<string | null>("save_sql_file", { sql })) ?? "");
    } catch (e) {
      notify(String(e));
    }
  }
  function toggle(i: number) {
    const next = new Set(selected);
    if (next.has(i)) next.delete(i);
    else next.add(i);
    select(next);
  }
  const rename =
    c?.kind === "column" && status(c) === "add" && !c.manual
      ? ids.filter((i) => {
          const old = changes[i];
          return (
            old.kind === "column" &&
            !old.manual &&
            old.parent === c.parent &&
            status(old) === "remove" &&
            old.target?.slice(quote(old.name).length) === c.source?.slice(quote(c.name).length)
          );
        })
      : [];
  function renameColumn(i: number) {
    if (!result) return;
    restore({ result, selected });
    const old = changes[i];
    const updated = changes.slice();
    updated[id] = {
      ...c,
      renameFrom: i,
      target: old.target,
      risk: 2,
      steps: [
        [
          32,
          "ALTER TABLE " +
            quote(right.schema) +
            "." +
            quote(c.parent) +
            " RENAME COLUMN " +
            quote(old.name) +
            " TO " +
            quote(c.name),
        ],
      ],
    };
    updated[i] = { ...old, target: null, steps: [] };
    show({ ...result, changes: updated });
    const next = new Set(selected);
    next.delete(i);
    next.add(id);
    select(next);
    filterBy("all");
  }
  return (
    <div className="schema-compare panel" role="tabpanel" id="schema-comparison" aria-labelledby="schema-tab">
      {reviewing && b?.database && (
        <SyncDialog
          database={b.database}
          destination={[
            b.environment,
            b.label,
            b.endpoint && !b.label.endsWith(b.endpoint) && b.endpoint,
            right.schema,
          ]
            .filter(Boolean)
            .join(" · ")}
          destructive={[...selected].filter((i) => changes[i]?.risk === 3).length}
          sql={sql}
          total={execution?.preview.length ?? 0}
          apply={synchronize}
          cancel={() => review(false)}
        />
      )}
      <fieldset disabled={busy} className="sc-controls">
        <Picker
          key={"left" + presetRevision}
          runFile={runFile}
          sources={sources}
          side={left}
          origin
          set={(s) => {
            reset();
            setLeft(s);
          }}
        />
        <button
          className="icon-button"
          title={t("Swap sides")}
          aria-label={t("Swap sides")}
          onClick={() => {
            reset();
            setLeft(right);
            setRight(left);
          }}
        >
          <ArrowLeftRight size={18} />
        </button>
        <Picker
          key={"right" + presetRevision}
          runFile={runFile}
          sources={sources}
          side={right}
          origin={false}
          set={(s) => {
            reset();
            setRight(s);
          }}
        />
        <button
          className="icon-button"
          aria-expanded={options}
          aria-label={t("Comparison options")}
          title={t("Comparison options")}
          onClick={() => setOptions(!options)}
        >
          <Settings2 size={17} />
        </button>
        <button className="button button-primary" disabled={!valid || !isTauri()} onClick={() => compare()}>
          {busy && !filePending ? t("Comparing…") : t("Compare")}
        </button>
      </fieldset>
      <SavedComparisons
        sources={sources}
        disabled={busy}
        config={{ left, right, ignoreIndexes, ignoreConstraints }}
        load={(config) => {
          reset();
          reload((v) => v + 1);
          setLeft(config.left);
          setRight(config.right);
          indexes(config.ignoreIndexes);
          constraints(config.ignoreConstraints);
        }}
      />
      {offline && (
        <div className="sc-file-note">
          {t(
            "Review SQL from files before running it. Direct synchronization requires two live connections.",
          )}
        </div>
      )}
      {options && (
        <div className="sc-options">
          <label>
            <input
              type="checkbox"
              disabled={busy}
              checked={ignoreIndexes}
              onChange={() => {
                reset();
                indexes(!ignoreIndexes);
              }}
            />
            {t("Ignore index names")}
          </label>
          <label>
            <input
              type="checkbox"
              disabled={busy}
              checked={ignoreConstraints}
              onChange={() => {
                reset();
                constraints(!ignoreConstraints);
              }}
            />
            {t("Ignore constraint names")}
          </label>
          <small>
            {t(
              "Ignores ownership, privileges, comments, tablespaces and column order. Review external references and dependencies before running.",
            )}
          </small>
        </div>
      )}
      {summary && (
        <div className="sc-summary" role="status">
          {summary}
        </div>
      )}
      {message && <div role="alert">{message}</div>}
      {!result || !valid ? (
        <div className="sc-empty" role="status">
          <ArrowLeftRight size={32} />
          {!isTauri()
            ? t("Schema comparison requires the desktop app.")
            : busy
              ? filePending
                ? t("Loading…")
                : t("Comparing…")
              : !sources.length && !valid
                ? t("Open two snapshots or connect a database.")
                : valid
                  ? t("Compare schemas")
                  : t("Select two different schemas to compare their structure.")}
        </div>
      ) : (
        <>
          <div className="sc-bar">
            {(Object.keys(filters) as (keyof typeof filters)[]).map((f) => (
              <button key={f} aria-pressed={filter === f} onClick={() => filterBy(f)}>
                {t(filters[f])} · {ids.filter((i) => matches(i, f)).length}
              </button>
            ))}
            <input
              type="search"
              aria-label={t("Filter objects")}
              placeholder={t("Filter objects")}
              value={search}
              onChange={(e) => find(e.target.value)}
            />
          </div>
          <div className="sc-tree">
            {!visible.length && (
              <p role="status">
                {!search && filter === "all" ? t("No differences found.") : t("No matching objects.")}
              </p>
            )}
            {[...groups].map(([group, rows]) => (
              <details open key={group}>
                <summary>
                  {group} · {rows.length}
                </summary>
                {rows.map((i) => {
                  const item = changes[i];
                  return (
                    <div key={i} className="sc-row" data-current={id === i}>
                      <input
                        type="checkbox"
                        disabled={!item.steps.length}
                        aria-label={label(item)}
                        checked={selected.has(i)}
                        onChange={() => toggle(i)}
                      />
                      <button
                        onClick={() => {
                          focus(i);
                          view("diff");
                        }}
                      >
                        <b>{symbols[status(item)]}</b>
                        <span title={label(item)}>{item.name}</span>
                        <span>{t(kinds[item.kind as keyof typeof kinds])}</span>
                        <code>
                          {!item.steps.length
                            ? ""
                            : status(item) === "remove"
                              ? "DROP"
                              : status(item) === "alter"
                                ? "ALTER"
                                : item.parent && item.kind !== "index"
                                  ? "ADD"
                                  : "CREATE"}
                        </code>
                        <small data-risk={item.risk}>
                          {item.manual ? t("Manual review") : status(item) !== "equal" && t(risks[item.risk])}
                        </small>
                      </button>
                    </div>
                  );
                })}
              </details>
            ))}
          </div>
          <div className="sc-bar">
            <button aria-pressed={page === "diff"} onClick={() => view("diff")}>
              {t("Differences")}
            </button>
            <button aria-pressed={page === "sql"} onClick={() => view("sql")}>
              {t("Migration SQL")}
            </button>
            <button aria-pressed={page === "deps"} onClick={() => view("deps")}>
              {t("Dependencies")}
            </button>
            <button
              aria-label={t("Analyze with Saci AI")}
              disabled={!selected.size && !c}
              onClick={() => analyze(true)}
            >
              <Sparkles size={14} /> Saci AI
            </button>
            {analysis && (
              <Analysis
                changes={[...selected].map((i) => changes[i])}
                current={c}
                differences={ids.filter((i) => matches(i, "all")).map((i) => changes[i])}
                left={left}
                right={right}
                keys={[a?.aiKey, b?.aiKey]}
                close={() => analyze(false)}
              />
            )}
            {original && (
              <button
                onClick={() => {
                  show(original.result);
                  select(original.selected);
                  restore(undefined);
                }}
              >
                {t("Undo rename")}
              </button>
            )}
            {page === "diff" && rename.length === 1 && (
              <button onClick={() => renameColumn(rename[0])}>
                {t("Use RENAME COLUMN")} · {changes[rename[0]].name} → {c.name}
              </button>
            )}
          </div>
          <div className="sc-preview">
            {page === "diff" && c && <Definitions change={c} />}
            {page === "sql" && <pre>{sql || t("Select changes to generate SQL.")}</pre>}
            {page === "deps" && c && (
              <div>
                <strong>
                  {label(c)} · {t("Required changes")}
                </strong>
                <p>
                  {c.requires.map((i) => label(changes[i])).join(", ") ||
                    c.refs.join(", ") ||
                    t("No known dependencies.")}
                </p>
              </div>
            )}
          </div>
          {!!plan?.missing.length && (
            <div role="alert">
              {t("Select the required changes or deselect their dependents.")}{" "}
              {plan.missing.map((i) => label(changes[i])).join(", ")}
            </div>
          )}
          {[...selected].some((i) => changes[i].risk === 3) && (
            <div role="alert">{t("Review destructive changes before running.")}</div>
          )}
          <footer className="sc-bar">
            <button onClick={() => select(selected.size ? new Set() : initialSelection(changes))}>
              {selected.size ? t("Clear selection") : t("Select non-destructive changes")}
            </button>
            <span>{t("{0} selected", selected.size)}</span>
            <button className="button button-secondary" onClick={save} disabled={!sql}>
              <Download size={15} />
              {t("Export SQL")}
            </button>
            <button
              className="button button-secondary"
              onClick={() => open(right.id, sql, left.id)}
              disabled={!sql || !!right.file}
            >
              <FileCode2 size={15} />
              {t("Open in SQL editor")}
            </button>
            <button
              className="button button-primary"
              disabled={offline || !execution || !b?.database || b.readOnly || busy}
              title={b?.readOnly ? t("Read-only destination") : undefined}
              onClick={() => review(true)}
            >
              {t("Synchronize")}
            </button>
          </footer>
        </>
      )}
    </div>
  );
}
