import { useEffect, useRef, useState } from "react";
import { invoke, isTauri } from "@tauri-apps/api/core";
import {
  Plus,
  Trash2,
  Undo2,
  X,
  Table2,
  Columns3,
  KeyRound,
  ListTree,
  Zap,
  FileCode2,
  MessageSquare,
} from "lucide-react";
import type { CatalogScope } from "./catalog";
import { qualified } from "./gridTools";
import { t } from "./i18n";
import { changes, newObject, type Addition, type Field, type Group, type Snapshot, type Structure } from "./structure";
import { EditableSelect } from "./EditableSelect";
import "./structure.css";

const columnTypes = [
  "smallint",
  "integer",
  "bigint",
  "numeric",
  "real",
  "double precision",
  "text",
  "varchar(255)",
  "boolean",
  "date",
  "time",
  "timestamp",
  "timestamptz",
  "interval",
  "uuid",
  "json",
  "jsonb",
  "bytea",
];

function Remove({ undo, run }: { undo?: boolean; run: () => void }) {
  const Icon = undo ? Undo2 : Trash2;
  const label = undo ? t("Undo") : t("Remove object");
  return (
    <button className="icon-button" title={label} aria-label={label} onClick={run}>
      <Icon size={16} />
    </button>
  );
}

function ObjectForm({
  item,
  fields,
  update,
  remove,
}: {
  item: Addition;
  fields: Field[];
  update: (patch: Partial<Addition>) => void;
  remove: () => void;
}) {
  const trigger = item.group === "triggers";
  const foreign = item.kind === "FOREIGN KEY";
  const toggle = <T,>(values: T[], value: T) =>
    values.includes(value) ? values.filter((v) => v !== value) : [...values, value];
  return (
    <section className="structure-card">
      <div className="structure-row">
        <label>
          {t("Name")}
          <input value={item.name} onChange={(e) => update({ name: e.target.value })} />
        </label>
        {item.group === "constraints" && (
          <label>
            {t("Type")}
            <select value={item.kind} onChange={(e) => update({ kind: e.target.value })}>
              {["UNIQUE", "PRIMARY KEY", "FOREIGN KEY", "CHECK"].map((k) => (
                <option key={k}>{k}</option>
              ))}
            </select>
          </label>
        )}
        {item.group === "indexes" && (
          <label>
            <input type="checkbox" checked={item.unique} onChange={(e) => update({ unique: e.target.checked })} />{" "}
            UNIQUE
          </label>
        )}
        {trigger && (
          <label>
            {t("Timing")}
            <select value={item.timing} onChange={(e) => update({ timing: e.target.value })}>
              <option>BEFORE</option>
              <option>AFTER</option>
            </select>
          </label>
        )}
        <Remove run={remove} />
      </div>
      {(trigger || foreign) && (
        <div className="structure-row">
          <label>
            Schema
            <input value={item.schema} onChange={(e) => update({ schema: e.target.value })} />
          </label>
          <label>
            {trigger ? t("Trigger function (without parentheses)") : t("Referenced table")}
            <input value={item.target} onChange={(e) => update({ target: e.target.value })} />
          </label>
          {foreign && (
            <label>
              ON DELETE
              <select value={item.onDelete} onChange={(e) => update({ onDelete: e.target.value })}>
                {["NO ACTION", "RESTRICT", "CASCADE", "SET NULL", "SET DEFAULT"].map((v) => (
                  <option key={v}>{v}</option>
                ))}
              </select>
            </label>
          )}
        </div>
      )}
      {trigger ? (
        <div className="structure-row">
          <span>FOR EACH ROW</span>
          {["INSERT", "UPDATE", "DELETE"].map((event) => (
            <label key={event}>
              <input
                type="checkbox"
                checked={item.events.includes(event)}
                onChange={() => update({ events: toggle(item.events, event) })}
              />{" "}
              {event}
            </label>
          ))}
        </div>
      ) : item.kind === "CHECK" ? (
        <label>
          {t("SQL expression")}
          <textarea value={item.check} onChange={(e) => update({ check: e.target.value })} />
        </label>
      ) : (
        <div className="structure-row">
          {fields
            .filter((c) => !c.removed)
            .map((c) => {
              const order = item.columns.indexOf(c.number);
              return (
                <div key={c.number}>
                  <label>
                    <input
                      type="checkbox"
                      checked={order >= 0}
                      onChange={() => update({ columns: toggle(item.columns, c.number) })}
                    />
                    {order >= 0 && " " + (order + 1) + " · "} {c.name}
                  </label>
                  {foreign && order >= 0 && (
                    <label>
                      {t("Referenced column")}
                      <input
                        value={item.references[c.number] ?? ""}
                        onChange={(e) => update({ references: { ...item.references, [c.number]: e.target.value } })}
                      />
                    </label>
                  )}
                </div>
              );
            })}
        </div>
      )}
    </section>
  );
}

export function StructureEditor({
  scope,
  oid,
  close,
  refresh,
}: {
  scope: CatalogScope;
  oid: number;
  close: () => void;
  refresh?: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const nextId = useRef(-1);
  const focusNew = useRef(false);
  const previewSql = useRef<HTMLPreElement>(null);
  const [snapshot, setSnapshot] = useState<Snapshot>();
  const [draft, setDraft] = useState<Structure>();
  const [additions, setAdditions] = useState<Addition[]>([]);
  const [section, setSection] = useState<Group | "columns">("columns");
  const [review, setReview] = useState<string[]>();
  const [confirmation, setConfirmation] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [unconfirmed, setUnconfirmed] = useState(false);
  const { tabId, connectionId } = scope;
  useEffect(() => {
    previewSql.current?.focus();
  }, [review]);
  useEffect(() => {
    if (focusNew.current) {
      dialog.current
        ?.querySelector<HTMLInputElement>(".structure-card:last-of-type input, tbody tr:last-child input")
        ?.focus();
      focusNew.current = false;
    }
  }, [draft, additions]);
  useEffect(() => {
    dialog.current?.showModal();
    let active = true;
    if (isTauri())
      invoke<Snapshot>("table_structure", { scope: { tabId, connectionId }, oid }).then(
        (result) => {
          if (active) {
            setSnapshot(result);
            setDraft(result.table);
          }
        },
        (e) => {
          if (active) setError(String(e));
        },
      );
    return () => {
      active = false;
    };
  }, [tabId, connectionId, oid]);

  async function apply() {
    if (!review || !snapshot || busy || unconfirmed || !isTauri()) return;
    setBusy(true);
    setError("");
    try {
      const result = await invoke<string>("apply_table_structure", {
        scope,
        oid,
        original: snapshot.table,
        statements: review,
        confirmation,
      });
      if (result === "applied") close();
      else {
        setUnconfirmed(true);
        setError(t("Commit unconfirmed. Check the table before retrying."));
      }
      refresh?.();
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  }
  const titles = {
    columns: t("Columns"),
    constraints: t("Keys and constraints"),
    indexes: t("Indexes"),
    triggers: "Triggers",
  };
  const icons = { columns: Columns3, constraints: KeyRound, indexes: ListTree, triggers: Zap };
  const group = section === "columns" ? undefined : section;
  function editColumn(column: Field, patch: Partial<Field>) {
    if (draft) setDraft({ ...draft, columns: draft.columns.map((c) => (c === column ? { ...c, ...patch } : c)) });
  }
  function preview() {
    if (!snapshot || !draft) return;
    try {
      const statements = changes(snapshot.table, draft, additions);
      if (!statements.length) return setError(t("No pending changes."));
      setError("");
      setReview(statements);
    } catch (e) {
      setError((e as Error).message);
    }
  }
  return (
    <dialog
      className="cell-dialog structure-editor"
      ref={dialog}
      aria-label={t("Edit structure")}
      onCancel={(e) => {
        if (busy) e.preventDefault();
      }}
      onClose={close}
    >
      <header className="cell-dialog-header">
        <span className="structure-symbol">{review ? <FileCode2 size={21} /> : <Table2 size={21} />}</span>
        <div>
          <h2>{review ? t("Review changes") : t("Edit structure")}</h2>
          {draft && (
            <p>
              {draft.database} · {qualified(draft)}
            </p>
          )}
        </div>
        <button className="icon-button" disabled={busy} aria-label={t("Close")} onClick={close}>
          <X size={18} />
        </button>
      </header>
      {!draft || !snapshot ? (
        !error && <p role="status">{t("Loading…")}</p>
      ) : review ? (
        <>
          <p>{t("All changes will be applied in a single transaction.")}</p>
          {draft.columns.some((c) => c.removed && c.number > 0) && (
            <strong>{t("Dropped columns lose their data and dependent objects.")}</strong>
          )}
          <pre className="cell-value" ref={previewSql} tabIndex={0}>
            {review.join(";\n\n") + ";"}
          </pre>
          {snapshot.requireName && (
            <label>
              {t("Type {0} to confirm.", draft.database)}
              <input value={confirmation} disabled={busy} onChange={(e) => setConfirmation(e.target.value)} />
            </label>
          )}
        </>
      ) : (
        <>
          <nav aria-label={t("Edit structure")}>
            {(Object.keys(titles) as (keyof typeof titles)[]).map((key) => {
              const Icon = icons[key];
              const count =
                draft[key].filter((item) => !item.removed).length +
                additions.filter((item) => item.group === key).length;
              return (
                <button
                  key={key}
                  className="structure-tab"
                  aria-pressed={section === key}
                  onClick={() => setSection(key)}
                >
                  <Icon size={15} />
                  {titles[key]}
                  <small aria-hidden="true">{count}</small>
                </button>
              );
            })}
          </nav>
          {snapshot.readOnly && <p>{t("Read-only connection.")}</p>}
          {!group && (
            <label className="structure-comment">
              <MessageSquare size={15} />
              {t("Table comment")}
              <textarea
                rows={1}
                disabled={snapshot.readOnly}
                value={draft.comment}
                placeholder="—"
                onChange={(e) => setDraft({ ...draft, comment: e.target.value })}
              />
            </label>
          )}
          <div className="structure-scroll" key={section}>
            <fieldset className="structure-content" disabled={snapshot.readOnly}>
              {!group ? (
                <>
                  <table className="structure-grid" aria-label={t("Columns")}>
                    <colgroup>
                      <col style={{ width: 38 }} />
                      <col />
                      <col style={{ width: "24%" }} />
                      <col />
                      <col style={{ width: 82 }} />
                      <col />
                      <col style={{ width: 42 }} />
                    </colgroup>
                    <thead>
                      <tr>
                        <th scope="col">#</th>
                        <th scope="col">{t("Name")}</th>
                        <th scope="col">{t("Type")}</th>
                        <th scope="col">{t("Default")}</th>
                        <th scope="col">NOT NULL</th>
                        <th scope="col">{t("Comment")}</th>
                        <th scope="col" aria-label={t("Actions")} />
                      </tr>
                    </thead>
                    <tbody>
                      {draft.columns.map((c, index) => {
                        // Existing rows keep their position until commit. New rows are appended.
                        const original = snapshot.table.columns[index];
                        const changed =
                          !original ||
                          c.name !== original.name ||
                          c.type !== original.type ||
                          c.default !== original.default ||
                          c.required !== original.required ||
                          c.comment !== original.comment;
                        return (
                          <tr key={c.number} data-removed={c.removed} data-changed={changed}>
                            <th scope="row">{index + 1}</th>
                            <td>
                              <input
                                aria-label={t("Name")}
                                disabled={c.removed}
                                value={c.name}
                                title={c.name}
                                onChange={(e) => editColumn(c, { name: e.target.value })}
                              />
                            </td>
                            <td>
                              <EditableSelect
                                label={t("Type")}
                                disabled={c.removed || snapshot.readOnly}
                                options={columnTypes}
                                value={c.type}
                                onChange={(type) => editColumn(c, { type })}
                              />
                            </td>
                            <td>
                              <textarea
                                aria-label={t("Default")}
                                rows={1}
                                placeholder={c.generated ? "GENERATED" : "—"}
                                disabled={c.removed || c.generated}
                                value={c.default}
                                title={c.default}
                                onChange={(e) => editColumn(c, { default: e.target.value })}
                              />
                            </td>
                            <td>
                              <input
                                type="checkbox"
                                aria-label="NOT NULL"
                                disabled={c.removed}
                                checked={c.required}
                                onChange={(e) => editColumn(c, { required: e.target.checked })}
                              />
                            </td>
                            <td>
                              <textarea
                                rows={1}
                                disabled={c.removed}
                                aria-label={t("Column comment")}
                                placeholder="—"
                                value={c.comment}
                                title={c.comment}
                                onChange={(e) => editColumn(c, { comment: e.target.value })}
                              />
                            </td>
                            <td>
                              <Remove
                                undo={c.removed}
                                run={() =>
                                  c.number < 0
                                    ? setDraft({ ...draft, columns: draft.columns.filter((x) => x !== c) })
                                    : editColumn(c, { removed: !c.removed })
                                }
                              />
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </>
              ) : (
                <>
                  {!draft[group].length && !additions.some((item) => item.group === group) && (
                    <p className="structure-empty">{t("No objects in this section.")}</p>
                  )}
                  {draft[group].map((item) => {
                    const update = (patch: Partial<typeof item>) =>
                      setDraft({ ...draft, [group]: draft[group].map((x) => (x === item ? { ...x, ...patch } : x)) });
                    return (
                      <section className="structure-card" key={item.name} data-removed={item.removed}>
                        <div className="structure-row">
                          <b>{item.name}</b>
                          {item.locked ? (
                            <small>{t("Inherited or managed by a constraint")}</small>
                          ) : (
                            <>
                              {item.mode && (
                                <select
                                  aria-label={t("Trigger status")}
                                  value={item.mode}
                                  disabled={item.removed}
                                  onChange={(e) => update({ mode: e.target.value })}
                                >
                                  <option value="O">ENABLE</option>
                                  <option value="D">DISABLE</option>
                                  <option value="R">ENABLE REPLICA</option>
                                  <option value="A">ENABLE ALWAYS</option>
                                </select>
                              )}
                              <Remove undo={item.removed} run={() => update({ removed: !item.removed })} />
                            </>
                          )}
                        </div>
                        <code>{item.definition}</code>
                      </section>
                    );
                  })}
                  {additions.map(
                    (item, i) =>
                      item.group === group && (
                        <ObjectForm
                          key={i}
                          item={item}
                          fields={draft.columns}
                          update={(patch) => setAdditions(additions.map((x) => (x === item ? { ...x, ...patch } : x)))}
                          remove={() => setAdditions(additions.filter((x) => x !== item))}
                        />
                      ),
                  )}
                </>
              )}
            </fieldset>
          </div>
        </>
      )}
      {error && <p role="alert">{error}</p>}
      {snapshot && draft && (
        <footer>
          {!review && (
            <button
              disabled={snapshot.readOnly}
              className="button button-secondary structure-add"
              onClick={() => {
                focusNew.current = true;
                if (group) setAdditions([...additions, newObject(group, draft.schema)]);
                else
                  setDraft({
                    ...draft,
                    columns: [
                      ...draft.columns,
                      {
                        number: nextId.current--,
                        name: "",
                        type: "text",
                        default: "",
                        required: false,
                        generated: false,
                        comment: "",
                      },
                    ],
                  });
              }}
            >
              <Plus size={15} />
              {group === "indexes"
                ? t("Add index")
                : group === "constraints"
                  ? t("Add constraint")
                  : group === "triggers"
                    ? t("Add trigger")
                    : t("Add column")}
            </button>
          )}
          <button
            className="button button-secondary"
            disabled={busy}
            onClick={() => {
              if (review && !unconfirmed) {
                setReview(undefined);
                setConfirmation("");
                setError("");
              } else close();
            }}
          >
            {review && !unconfirmed ? t("Back") : t("Cancel")}
          </button>
          {review ? (
            <button
              key="apply"
              className="button button-primary"
              disabled={busy || unconfirmed || (snapshot.requireName && confirmation !== draft?.database)}
              onClick={(event) => {
                if (event.detail < 2) void apply();
              }}
            >
              {busy ? t("Saving…") : t("Apply changes")}
            </button>
          ) : (
            <button className="button button-primary" disabled={snapshot.readOnly} onClick={preview}>
              <FileCode2 size={15} />
              {t("Review changes")}
            </button>
          )}
        </footer>
      )}
    </dialog>
  );
}
