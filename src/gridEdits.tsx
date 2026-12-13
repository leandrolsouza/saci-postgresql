import { GridImport } from "./GridImport";
import { ident, literal, qualified } from "./gridTools";
import { useEffect } from "react";
import type { ForeignKey } from "./catalog";
import { t } from "./i18n";
import { invoke, isTauri } from "@tauri-apps/api/core";
import { ArrowDownLeft, ArrowUpRight, ChevronRight, KeyRound, Pencil, Plus, Search, Table2, Trash2, Undo2, X } from "lucide-react";
import { GridContext } from "./protection";
import { useContext, useLayoutEffect, useId, useRef, useState, type ComponentProps, type FormEvent } from "react";
import type { CatalogScope, Column, RelationTarget } from "./catalog";
import type { ResultGrid } from "./ResultGrid";

type Row = (string | null)[];
export type EditMetadata = {
  oid: number;
  layout: string;
  primaryKey: number[];
  updateColumns: number[];
  insertColumns: number[] | null;
  requiredColumns: number[];
  canDelete: boolean;
};
export type EditablePage = {
  oid?: number;
  columns: Column[];
  rows: Row[];
  edit?: EditMetadata | null;
  valueContext?: string[];
};
type EditValue = { column: number; value: string | null };
type Change =
  | { kind: "update"; original: Row; values: EditValue[] }
  | { kind: "insert"; values: EditValue[] }
  | { kind: "delete"; original: Row };
type Draft = { scope: CatalogScope; edit: EditMetadata; columns: Column[]; changes: Map<string, Change> };

function rowKey(row: Row, columns: Column[], edit: EditMetadata) {
  return JSON.stringify(edit.primaryKey.map((number) => row[columns.findIndex((column) => column.number === number)]));
}

function showValue(value: string | null) {
  return value === null ? <em>NULL</em> : value === "" ? <em>{t("Empty text")}</em> : value;
}

const changeLabels = {
  get update() {
    return t("Update");
  },
  get insert() {
    return t("Insert");
  },
  get delete() {
    return t("Delete");
  },
};

function previewSql(draft: Draft, relation: RelationTarget) {
  const table = qualified(relation);
  const column = (n: number) => ident(draft.columns.find((c) => c.number === n)!.name);
  return [...draft.changes.values()]
    .map((change) => {
      if (change.kind === "insert")
        return (
          "INSERT INTO " +
          table +
          (change.values.length
            ? " (" +
              change.values.map((v) => column(v.column)).join(", ") +
              ") VALUES (" +
              change.values.map((v) => literal(v.value)).join(", ") +
              ");"
            : " DEFAULT VALUES;")
        );
      const where = draft.edit.primaryKey
        .map((n) => column(n) + " = " + literal(change.original[draft.columns.findIndex((c) => c.number === n)]))
        .join(" AND ");
      const snapshot = draft.columns.map((c) => {
        const name = ident(c.name);
        return "CASE WHEN " + name + " IS DISTINCT FROM NULL THEN pg_catalog.format('%s', " + name + ") END";
      });
      const guard =
        " AND ARRAY[" +
        snapshot.join(", ") +
        ']::text[] COLLATE pg_catalog."C" = ARRAY[' +
        change.original.map(literal).join(", ") +
        "]::text[]";
      return (
        (change.kind === "delete"
          ? "DELETE FROM " + table
          : "UPDATE " +
            table +
            " SET " +
            change.values.map((v) => column(v.column) + " = " + literal(v.value)).join(", ")) +
        " WHERE " +
        where +
        guard +
        ";"
      );
    })
    .join("\n");
}

type Link = ForeignKey & {
  fromTable: string;
  fromSchema: string;
  toTable: string;
  toSchema: string;
  fromNumbers: number[];
  toNumbers: number[];
};

function CellRelationships({ links, oid, page, row, column, open }: {
  links: Link[];
  oid?: number;
  page: EditablePage;
  row: number;
  column: number;
  open: (target: RelationTarget) => void;
}) {
  const [query, setQuery] = useState("");
  const related = links.flatMap(link => [true, false].flatMap(out => {
    if (oid !== (out ? link.fromOid : link.toOid)) return [];
    const numbers = out ? link.fromNumbers : link.toNumbers;
    if (!numbers.includes(page.columns[column]?.number)) return [];
    const filters = numbers.flatMap((n, i) => {
      const value = page.rows[row]?.[page.columns.findIndex(c => c.number === n)];
      return value == null ? [] : [{ column: (out ? link.toNumbers : link.fromNumbers)[i], operator: "equals" as const, value }];
    });
    if (filters.length !== numbers.length) return [];
    const name = out ? link.toTable : link.fromTable;
    const schema = out ? link.toSchema : link.fromSchema;
    return [{ target: { name, schema, filters }, out, link }];
  }));
  if (!related.length) return null;
  const term = query.trim().toLowerCase();
  const matches = related.filter(({ target, link }) =>
    [target.schema + "." + target.name, link.name, ...link.fromColumns, ...link.toColumns]
      .some(text => text.toLowerCase().includes(term)));
  return <section className="cell-relations">
    <header>
      <h3>{t("Relationships")} <span>{matches.length}{term && "/" + related.length}</span></h3>
      {related.length > 3 && <div className="object-search-form">
        <label>
          <Search size={15} aria-hidden="true" />
          <input type="search" placeholder={t("Filter relationships")} aria-label={t("Filter relationships")}
            value={query} onChange={event => setQuery(event.target.value)} />
        </label>
      </div>}
    </header>
    <div className="cell-links" data-long={related.length > 6}>
      {!matches.length && <p className="object-empty">{t("No matching relationships.")}</p>}
      {matches.map(({ target, out, link }) => {
        const Icon = out ? ArrowUpRight : ArrowDownLeft;
        const direction = out ? t("References") : t("Referenced by");
        return <button type="button" key={JSON.stringify([link.fromOid, link.name, out])}
          title={direction + " · " + link.name} onClick={() => open(target)}>
          <Icon size={16} aria-label={direction} />
          <span>
            <strong><span>{target.schema}.</span>{target.name}</strong>
            <small>{link.name}</small>
          </span>
          <code>{link.fromColumns.join(", ")} → {link.toColumns.join(", ")}</code>
          <ChevronRight size={15} aria-hidden="true" />
        </button>;
      })}
    </div>
  </section>;
}

function InsertFields({ columns, edit, fields, onValue }: {
  columns: Column[];
  edit: EditMetadata;
  fields: Map<number, string | null>;
  onValue: (column: number, value: string | null | undefined) => void;
}) {
  const [filter, setFilter] = useState("");
  const [requiredOnly, setRequiredOnly] = useState(false);
  const term = filter.trim().toLowerCase();
  const available = columns.filter(column => edit.insertColumns?.includes(column.number));
  const required = new Set(edit.requiredColumns);
  const visible = available.filter(column => (!requiredOnly || required.has(column.number)) &&
    column.name.toLowerCase().includes(term));

  return <>
    <div className="insert-tools">
      <div className="object-search-form">
        <label>
          <Search size={15} aria-hidden="true" />
          <input type="search" placeholder={t("Filter columns")} aria-label={t("Filter columns")}
            value={filter} onChange={event => setFilter(event.target.value)}
            onKeyDown={event => { if (event.key === "Enter") event.preventDefault(); }} />
        </label>
      </div>
      {required.size > 0 && <button type="button" aria-pressed={requiredOnly}
        onClick={() => setRequiredOnly(!requiredOnly)}>
        <span aria-hidden="true">*</span> {t("Required fields")} ({required.size})
      </button>}
      <small role="status">{t("Columns")} {visible.length}/{available.length}</small>
    </div>
    <div className="insert-list" data-long={available.length >= 10}>
      <div className="insert-head" aria-hidden="true">
        <span>{t("Name")}</span><span>{t("Type")}</span><span>{t("Value")}</span>
      </div>
      {!visible.length && <p className="object-empty">{available.length ? t("No matching columns.") : t("No columns.")}</p>}
      {visible.map(column => {
        const value = fields.get(column.number);
        const mode = value === undefined ? "default" : value === null ? "null" : "value";
        return <div key={column.number} className="data-insert-field" role="group" aria-label={column.name}>
          <div className="insert-name">
            {edit.primaryKey.includes(column.number) && <KeyRound size={13} aria-label={t("Primary key")} />}
            <strong>{column.name}</strong>
            {required.has(column.number) && <span title={t("Required field")} aria-label={t("Required field")}>*</span>}
          </div>
          <code title={column.dataType}>{column.dataType}</code>
          <select aria-label={t("Value type for {0}", column.name)} value={mode}
            onChange={event => onValue(column.number,
              event.target.value === "default" ? undefined : event.target.value === "null" ? null : "")}>
            <option value="default">{t("Default value")}</option>
            {!column.notNull && <option value="null">NULL</option>}
            <option value="value">{t("Enter value")}</option>
          </select>
          {typeof value === "string" && <textarea rows={1} aria-label={t("Value for {0}", column.name)}
            placeholder={t("Value for {0}", column.name)} value={value}
            onChange={event => onValue(column.number, event.target.value)} />}
        </div>;
      })}
    </div>
  </>;
}

export function useGridEdits({
  onRelated,
  relation,
  scope,
  database,
  page,
  busy,
  disabled,
  query,
  onApplied,
}: {
  onRelated: (target: RelationTarget) => void;
  relation?: RelationTarget;
  scope?: CatalogScope;
  database?: string;
  page?: EditablePage;
  busy?: boolean;
  disabled?: boolean;
  query?: boolean;
  onApplied?: () => void;
}) {
  const importOnce=useRef(!!relation?.importRows);
  const [needsRefresh, setNeedsRefresh] = useState(false);
  const relationName = relation && `${relation.schema}.${relation.name}`;
  const [draft, setDraft] = useState<Draft>();
  const [cell, setCell] = useState<{ row: Row; column: Column }>();
  const [editValue, setEditValue] = useState("");
  const [isNull, setIsNull] = useState(false);
  const [insertion, setInsertion] = useState<{ key: string; fields: Map<number, string | null> }>();
  const [saving, setSaving] = useState(false);
  const [unconfirmed, setUnconfirmed] = useState(false);
  const [saveError, setSaveError] = useState<string>();
  const [notice, setNotice] = useState<string>();
  const editDialog = useRef<HTMLDialogElement>(null);
  const insertDialog = useRef<HTMLDialogElement>(null);
  const reviewDialog = useRef<HTMLDialogElement>(null);
  const applying = useRef(false);
  const nextInsert = useRef(0);
  const editTitleId = useId();
  const insertTitleId = useId();
  const reviewTitleId = useId();
  const edit = page?.edit;
  const oid = page?.oid ?? edit?.oid;
  const [links, setLinks] = useState<Link[]>([]);
  useEffect(() => {
    setLinks([]);
    if (!scope || !oid || !isTauri()) return;
    let stale = false;
    invoke<Link[]>("relation_foreign_keys", { scope, oids: [oid] }).then(
      (keys) => {
        if (!stale) setLinks(keys ?? []);
      },
      () => {},
    );
    return () => {
      stale = true;
    };
  }, [scope, oid]);
  const matchesDraft = Boolean(
    draft &&
      scope?.connectionId === draft.scope.connectionId &&
      scope?.tabId === draft.scope.tabId &&
      edit?.oid === draft.edit.oid &&
      edit.layout === draft.edit.layout,
  );
  const pending = draft?.changes.size ?? 0;
  const context = useContext(GridContext);
  const report = context?.report,
    id = context?.id;
  useLayoutEffect(() => {
    if (!report || id === undefined || !pending) return;
    report(id, pending);
    return () => report(id, 0);
  }, [pending, id, report]);
  useLayoutEffect(() => {
    if (!context || !draft) return;
    context.work.set(context.id, {
      sessionId: draft.scope.tabId,
      count: pending,
      saving,
      discard: () => discard(),
      review: () => reviewDialog.current?.showModal(),
    });
    return () => {
      context.work.delete(context.id);
    };
  });
  const canStage = Boolean(edit && (!draft || matchesDraft) && !saving && !unconfirmed && !disabled && !needsRefresh);
  const rowChanges =
    page && edit && draft && matchesDraft
      ? page.rows.map((row) => draft.changes.get(rowKey(row, page.columns, edit)))
      : undefined;

  function openEdit(row: Row, column: Column, value: string | null) {
    setCell({ row, column });
    setEditValue(value ?? "");
    setIsNull(value === null);
    editDialog.current?.showModal();
  }

  function setChanges(changes: Draft["changes"]) {
    if (!scope || !page || !edit || !canStage) return;
    setDraft(changes.size ? { scope, edit, columns: page.columns, changes } : undefined);
    setNotice(undefined);
    setSaveError(undefined);
  }

  function stageEdit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!cell || !page || !edit || !canStage) return;
    const key = rowKey(cell.row, page.columns, edit);
    if (pending >= 200 && !draft?.changes.has(key)) return;
    const changes = new Map(draft?.changes);
    const existing = changes.get(key);
    if (existing?.kind === "delete") return;
    const update = existing?.kind === "update" ? existing : { original: cell.row, values: [] };
    const original = update.original[page.columns.findIndex(({ number }) => number === cell.column.number)];
    const value = isNull ? null : editValue;
    const values = update.values.filter(({ column }) => column !== cell.column.number);
    if (value !== original) values.push({ column: cell.column.number, value });
    if (values.length > 0) changes.set(key, { kind: "update", original: update.original, values });
    else changes.delete(key);
    setChanges(changes);
    editDialog.current?.close();
  }

  function stageDeletion(row: Row) {
    if (!page || !edit?.canDelete || !canStage) return;
    const key = rowKey(row, page.columns, edit);
    if (pending >= 200 && !draft?.changes.has(key)) return;
    const changes = new Map(draft?.changes);
    const existing = changes.get(key);
    changes.set(key, { kind: "delete", original: existing?.kind === "update" ? existing.original : row });
    setChanges(changes);
  }

  function openInsert(key?: string) {
    if (!edit?.insertColumns || !canStage || (key === undefined && pending >= 200)) return;
    const existing = key === undefined ? undefined : draft?.changes.get(key);
    const fields =
      existing?.kind === "insert"
        ? new Map(existing.values.map(({ column, value }) => [column, value]))
        : new Map<number, string | null>(edit.requiredColumns.map((column) => [column, ""]));
    setInsertion({ key: key ?? `insert-${nextInsert.current++}`, fields });
    insertDialog.current?.showModal();
  }

  function setInsertValue(column: number, value: string | null | undefined) {
    setInsertion((previous) => {
      if (!previous) return previous;
      const fields = new Map(previous.fields);
      if (value === undefined) fields.delete(column);
      else fields.set(column, value);
      return { ...previous, fields };
    });
  }

  function stageInsertion(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!insertion || !edit?.insertColumns || !canStage) return;
    if (pending >= 200 && !draft?.changes.has(insertion.key)) return;
    const changes = new Map(draft?.changes);
    changes.set(insertion.key, {
      kind: "insert",
      values: [...insertion.fields].map(([column, value]) => ({ column, value })),
    });
    setChanges(changes);
    insertDialog.current?.close();
  }

  function discard(key?: string) {
    if (applying.current || !draft) return;
    const changes = new Map(draft.changes);
    if (key === undefined) changes.clear();
    else changes.delete(key);
    setDraft(changes.size ? { ...draft, changes } : undefined);
    if (!unconfirmed || !changes.size) setSaveError(undefined);
    if (!changes.size) {
      setUnconfirmed(false);
      reviewDialog.current?.close();
    }
  }

  async function applyChanges() {
    if (!draft || !scope || !matchesDraft || disabled || needsRefresh || unconfirmed || applying.current || !isTauri())
      return;
    applying.current = true;
    setSaving(true);
    setSaveError(undefined);
    try {
      const outcome = await invoke<"applied" | "unconfirmed">("apply_relation_changes", {
        scope,
        request: {
          relation,
          oid: draft.edit.oid,
          layout: draft.edit.layout,
          projection: query ? draft.columns.map(({ number }) => number) : undefined,
          valueContext: page?.valueContext,
          changes: [...draft.changes.values()],
        },
      });
      if (outcome === "unconfirmed") {
        if (query) setNeedsRefresh(true);
        setUnconfirmed(true);
        setSaveError(
          t(
            "The database did not confirm the save. Check the database and discard this batch before preparing another.",
          ),
        );
        return;
      }
      setDraft(undefined);
      setNotice(pending === 1 ? t("1 change applied.") : t("{0} changes applied.", pending));
      if (query) setNeedsRefresh(true);
      onApplied?.();
      reviewDialog.current?.close();
    } catch (error) {
      setSaveError(String(error));
    } finally {
      applying.current = false;
      setSaving(false);
    }
  }

  const rows =
    page && rowChanges
      ? page.rows.map((row, index) => {
          const update = rowChanges[index];
          return update?.kind === "update"
            ? page.columns.map((column, i) => {
                const changed = update.values.find((value) => value.column === column.number);
                return changed ? changed.value : row[i];
              })
            : row;
        })
      : page?.rows;

  const cellPending =
    page && rowChanges
      ? (row: number, index: number) => {
          const change = rowChanges[row];
          return change?.kind === "update" && change.values.some(({ column }) => column === page.columns[index].number);
        }
      : undefined;

  const rowDeleted = rowChanges && ((row: number) => rowChanges[row]?.kind === "delete");

  const editActions: ComponentProps<typeof ResultGrid>["cellActions"] =
    page && edit && canStage
      ? ({ row, column, value }, close) => {
          const original = page.rows[row];
          const field = page.columns[column];
          const change = rowChanges?.[row];
          if (!original || !field || (pending >= 200 && !change)) return null;
          if (change?.kind === "delete")
            return (
              <button
                className="button button-secondary"
                type="button"
                onClick={() => {
                  close();
                  discard(rowKey(original, page.columns, edit));
                }}
              >
                <Undo2 size={14} aria-hidden="true" />{t("Undo deletion")}
              </button>
            );
          return (
            <>
              {edit.updateColumns.includes(field.number) && (
                <button
                  className="button button-primary"
                  type="button"
                  onClick={() => {
                    close();
                    openEdit(original, field, value);
                  }}
                >
                  <Pencil size={14} aria-hidden="true" />{t("Edit value")}
                </button>
              )}
              {edit.canDelete && (
                <button
                  className="button button-cancel"
                  type="button"
                  onClick={() => {
                    close();
                    stageDeletion(original);
                  }}
                >
                  <Trash2 size={14} aria-hidden="true" />{change?.kind === "update" ? t("Replace edit with deletion") : t("Mark row for deletion")}
                </button>
              )}
            </>
          );
        }
      : undefined;

  const cellActions: typeof editActions =
    (editActions || links.length) && page
      ? (cell, close) => (
          <>
            {editActions?.(cell, close)}
            <CellRelationships links={links} oid={oid} page={page} row={cell.row} column={cell.column}
              open={target => { close(); onRelated(target); }} />
          </>
        )
      : undefined;
  const toolbar = (
    <>
      {page && edit?.insertColumns && (
        <GridImport autoOpen={importOnce}
          key={edit.oid}
          disabled={!canStage || pending >= 200}
          remaining={200 - pending}
          columns={page.columns.filter((c) => edit.insertColumns?.includes(c.number))}
          required={edit.requiredColumns}
          stage={(rows) => {
            const changes = new Map(draft?.changes);
            for (const values of rows) changes.set("insert-" + nextInsert.current++, { kind: "insert", values });
            setChanges(changes);
          }}
        />
      )}

      {edit?.insertColumns && (
        <button
          className="button button-secondary"
          type="button"
          disabled={!canStage || pending >= 200}
          title={t("Insert row")} aria-label={t("Insert row")}
          onClick={() => openInsert()}
        >
          <Plus size={15} aria-hidden="true" /><span>{t("Insert row")}</span>
        </button>
      )}
      {pending > 0 && (
        <button className="button button-primary" type="button" onClick={() => reviewDialog.current?.showModal()}>
          {t("Review changes (")}
          {pending})
        </button>
      )}
    </>
  );

  const dialogs = (
    <>
      <dialog className="cell-dialog data-edit-dialog insert-dialog" aria-labelledby={insertTitleId} ref={insertDialog}
        onClose={() => setInsertion(undefined)}>
        <form onSubmit={stageInsertion}>
          <header className="object-header">
            <Table2 className="object-symbol" size={21} aria-hidden="true" />
            <div className="object-identity">
              <h2 id={insertTitleId}>{t("Insert row")}</h2>
              <div>
                {relationName && <span title={relationName}>{relationName}</span>}
                {database && <span className="result-database" title={database}>{database}</span>}
              </div>
            </div>
            <button className="icon-button" type="button" title={t("Close")} aria-label={t("Close")}
              onClick={() => insertDialog.current?.close()}><X size={17} /></button>
          </header>
          {insertion && page && edit?.insertColumns &&
            <InsertFields columns={page.columns} edit={edit} fields={insertion.fields} onValue={setInsertValue} />}
          <footer className="dialog-actions">
            <small>{t("Review changes before saving to the database.")}</small>
            <button className="button button-secondary" type="button" onClick={() => insertDialog.current?.close()}>
              {t("Cancel")}
            </button>
            <button className="button button-primary" type="submit" disabled={!canStage}>
              <Plus size={15} aria-hidden="true" />{t("Stage insert")}
            </button>
          </footer>
        </form>
      </dialog>

      <dialog className="cell-dialog data-edit-dialog" aria-labelledby={editTitleId} ref={editDialog}>
        <form onSubmit={stageEdit}>
          <h2 id={editTitleId}>
            {t("Edit")} {cell?.column.name}
          </h2>
          <label>
            {t("New value")} <span className="data-edit-type">{cell?.column.dataType}</span>
            <textarea value={editValue} disabled={isNull} onChange={(event) => setEditValue(event.target.value)} />
          </label>
          {!cell?.column.notNull && (
            <label className="data-edit-check">
              <input type="checkbox" checked={isNull} onChange={(event) => setIsNull(event.target.checked)} />{" "}
              {t("Set to NULL")}
            </label>
          )}
          <div className="dialog-actions">
            <button className="button button-secondary" type="button" onClick={() => editDialog.current?.close()}>
              {t("Cancel")}
            </button>
            <button className="button button-primary" type="submit">
              {t("Stage change")}
            </button>
          </div>
        </form>
      </dialog>

      <dialog
        className="cell-dialog data-review-dialog"
        aria-labelledby={reviewTitleId}
        ref={reviewDialog}
        onCancel={(event) => {
          if (applying.current) event.preventDefault();
        }}
      >
        <div className="cell-dialog-header">
          <div>
            <h2 id={reviewTitleId}>{t("Review changes")}</h2>
            <p>
              {relationName}
              {database && ` · ${database}`}
            </p>
          </div>
          <button
            className="button button-secondary"
            type="button"
            disabled={saving}
            onClick={() => reviewDialog.current?.close()}
          >
            {t("Back")}
          </button>
        </div>
        <p className="data-review-note">{t("All changes will be applied in a single transaction.")}</p>
        {saveError && (
          <p className="error data-edit-error" role="alert">
            {saveError}
          </p>
        )}
        {!matchesDraft && (
          <p className="data-review-note">
            {busy
              ? t("Wait for the data to load before applying changes.")
              : t("The table source or structure changed. Discard this batch and start a new one.")}
          </p>
        )}
        {disabled && (
          <p className="data-review-note">
            {t("Finish the query transaction and confirm the connection before applying changes.")}
          </p>
        )}
        {draft && relation && (
          <details className="data-review-details">
            <summary>{t("SQL preview")}</summary>
            <pre className="cell-value">{previewSql(draft, relation)}</pre>
          </details>
        )}
        <ul className="data-review-list">
          {draft &&
            [...draft.changes].map(([key, change]) => (
              <li key={key}>
                <div className="data-review-row">
                  <strong>
                    {changeLabels[change.kind]}
                    {change.kind !== "insert" &&
                      ` · ${draft.edit.primaryKey
                        .map((number) => {
                          const index = draft.columns.findIndex((column) => column.number === number);
                          return `${draft.columns[index].name} = ${change.original[index]}`;
                        })
                        .join(" · ")}`}
                  </strong>
                  <div className="data-review-actions">
                    {change.kind === "insert" && (
                      <button
                        className="button button-secondary"
                        type="button"
                        disabled={!canStage}
                        onClick={() => openInsert(key)}
                      >
                        {t("Edit insert")}
                      </button>
                    )}
                    <button
                      className="button button-secondary"
                      type="button"
                      disabled={saving}
                      onClick={() => discard(key)}
                    >
                      {t("Discard")} {changeLabels[change.kind].toLowerCase()}
                    </button>
                  </div>
                </div>
                {change.kind === "delete" && (
                  <details className="data-review-details">
                    <summary>{t("View row data")}</summary>
                    <dl>
                      {draft.columns.map((column, index) => (
                        <div key={column.number}>
                          <dt>{column.name}</dt>
                          <dd>
                            <span>{t("Value")}</span>
                            <code>{showValue(change.original[index])}</code>
                          </dd>
                        </div>
                      ))}
                    </dl>
                  </details>
                )}
                {change.kind === "insert" && change.values.length === 0 && (
                  <p className="data-review-note">{t("Uses the table defaults.")}</p>
                )}
                {change.kind !== "delete" && change.values.length > 0 && (
                  <dl>
                    {change.values.map(({ column, value }) => {
                      const index = draft.columns.findIndex(({ number }) => number === column);
                      return (
                        <div key={column}>
                          <dt>{draft.columns[index].name}</dt>
                          {change.kind === "update" && (
                            <dd>
                              <span>{t("Before")}</span>
                              <code>{showValue(change.original[index])}</code>
                            </dd>
                          )}
                          <dd>
                            <span>{change.kind === "update" ? t("After") : t("Value")}</span>
                            <code>{showValue(value)}</code>
                          </dd>
                        </div>
                      );
                    })}
                  </dl>
                )}
              </li>
            ))}
        </ul>
        <div className="dialog-actions">
          <button
            className="button button-secondary"
            type="button"
            disabled={saving || !pending}
            onClick={() => discard()}
          >
            {t("Discard all")}
          </button>
          <button
            className="button button-primary"
            type="button"
            disabled={saving || !pending || !matchesDraft || disabled || needsRefresh || unconfirmed}
            onClick={() => void applyChanges()}
          >
            {saving ? t("Applying…") : t("Apply changes")}
          </button>
        </div>
      </dialog>
    </>
  );

  return { toolbar, dialogs, notice, pending, needsRefresh, rows, cellActions, cellPending, rowDeleted };
}
