import { PreferencesContext } from "./preferences";
import { CopyButton } from "./CopyButton";
import { t, language } from "./i18n";
import { clipboardData, displayValue, CellContent } from "./gridTools";
import type { RelationTarget } from "./catalog";
import { createPortal } from "react-dom";
import { Check, Pin, Eye, ChevronDown, ChevronLeft, ChevronRight, Ellipsis, RotateCcw, Search, Table2, X, type LucideIcon, Copy, Columns3, Filter, Maximize2, Rows3 } from "lucide-react";
import { ContextMenu, menuPoint, type MenuAction, type MenuPoint } from "./ContextMenu";
import {
  memo,
  useCallback,
  useContext,
  useEffect,
  useId,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type DragEvent,
  type KeyboardEvent,
  type PointerEvent,
  type ReactNode,
  type Ref,
} from "react";

// PostgreSQL returns text here. Only apply date formatting to ISO-shaped values.
function globalFormat(value: string, display: string) {
  return display === "date" && !/^\d{4}-\d\d-\d\d(?:[ T]|$)/.test(value) ? "" : display;
}

type Row = (string | null)[];
type Cell = { row: number; column: number; value: string | null };
type GridColumn = { name: string; key: string; sourceIndex: number; defaultWidth: number };

function RecordViewer({ columns, row, index, indices, offset, relation, onRecord }: {
  columns: GridColumn[];
  row: Row;
  index: number;
  indices: number[];
  offset: number;
  relation?: RelationTarget;
  onRecord: (index?: number) => void;
}) {
  const { nullLabel } = useContext(PreferencesContext);
  const dialog = useRef<HTMLDialogElement>(null);
  const title = useId();
  const [query, setQuery] = useState("");
  const [hideNull, setHideNull] = useState(false);
  const [feedback, setFeedback] = useState<{ key?: string; message: string }>();
  useEffect(() => {
    if (!feedback) return;
    const timer = window.setTimeout(() => setFeedback(undefined), 1800);
    return () => window.clearTimeout(timer);
  }, [feedback]);
  const position = indices.indexOf(index);
  const term = query.trim().toLowerCase();
  const fields = columns.filter(({ name, sourceIndex }) => {
    const value = row[sourceIndex];
    return !(hideNull && value == null) && (!term || name.toLowerCase().includes(term) ||
      (value ?? nullLabel).toLowerCase().includes(term));
  });
  useLayoutEffect(() => { dialog.current?.showModal(); }, []);
  async function copyField(key: string, name: string, value: string) {
    try {
      await navigator.clipboard.writeText(value);
      setFeedback({ key, message: t("Copied") + " · " + name });
    } catch {
      setFeedback({ message: t("Copy failed") });
    }
  }
  function move(step: number) {
    setFeedback(undefined);
    onRecord(indices[position + step]);
  }
  return (
    <dialog className="cell-dialog column-settings record-viewer" ref={dialog} aria-labelledby={title}
      onClose={() => onRecord(undefined)}>
      <header className="object-header">
        <Rows3 className="object-symbol" size={21} aria-hidden="true" />
        <div className="object-identity">
          <h2 id={title} aria-live="polite">{t("View record")} #{offset + index + 1}</h2>
          <div>
            {relation && <span title={`${relation.schema}.${relation.name}`}>{relation.schema}.{relation.name}</span>}
            <span className="column-count" role="status">{t("Fields")} {fields.length}/{columns.length}</span>
          </div>
        </div>
        <button className="icon-button" type="button" aria-label={t("Close")} title={t("Close")}
          onClick={() => dialog.current?.close()}><X size={17} /></button>
      </header>
      <div className="column-tools">
        <div className="object-search-form">
          <label>
            <Search size={15} aria-hidden="true" />
            <input type="search" aria-label={t("Search fields or values")} placeholder={t("Search fields or values")}
              value={query} onChange={event => setQuery(event.target.value)} />
          </label>
        </div>
        <label className="checkbox"><input type="checkbox" checked={hideNull}
          onChange={event => setHideNull(event.target.checked)} />{t("Hide NULLs")}</label>
      </div>
      <div className="column-options" data-long={columns.length >= 10} key={index}>
        <div className="column-options-head" aria-hidden="true"><span>{t("Name")}</span><span>{t("Value")}</span></div>
        {!fields.length && <p className="object-empty">{t("No matching fields.")}</p>}
        <dl>
          {fields.map(({ key, name, sourceIndex }) => {
            const value = row[sourceIndex];
            return <div className="record-field" key={key}>
              <dt>{name}</dt>
              <dd>{value == null || value === ""
                ? <span className="record-empty">{value == null ? nullLabel : t("Empty string")}</span>
                : <code>{value}</code>}
                <button className="icon-button" type="button" title={feedback?.key === key ? t("Copied") : t("Copy value")}
                  aria-label={t("Copy value") + " · " + name} onClick={() => void copyField(key, name, value ?? "NULL")}>
                  {feedback?.key === key ? <Check size={16} aria-hidden="true" /> : <Copy size={15} aria-hidden="true" />}
                </button>
              </dd>
            </div>;
          })}
        </dl>
      </div>
      <footer className="dialog-actions">
        <div className="record-navigation">
          <button className="icon-button" type="button" disabled={position <= 0} title={t("Previous record")}
            aria-label={t("Previous record")} onClick={() => move(-1)}><ChevronLeft size={16} /></button>
          {position + 1} / {indices.length}
          <button className="icon-button" type="button" disabled={position < 0 || position >= indices.length - 1}
            title={t("Next record")} aria-label={t("Next record")} onClick={() => move(1)}><ChevronRight size={16} /></button>
        </div>
        <span role="status" title={feedback?.message}>{feedback?.message}</span>
        <button className="button button-primary" type="button" onClick={() => dialog.current?.close()}>{t("Close")}</button>
      </footer>
    </dialog>
  );
}
type DropTarget = { key: string; side: "before" | "after" };

const indexWidth = 45;
const minColumnWidth = 84;
const maxColumnWidth = 1200;
const resizeStep = 16;

function clampColumnWidth(value: number) {
  return Math.min(maxColumnWidth, Math.max(minColumnWidth, Math.round(value)));
}

function gridColumns(columns: string[], rows: Row[], order?: string[]): GridColumn[] {
  const sample = rows.slice(0, 25);
  const occurrences = new Map<string, number>();
  const grid = columns.map((name, sourceIndex) => {
    const length = Math.max(name.length, ...sample.map((row) => row[sourceIndex]?.length ?? 4));
    const occurrence = (occurrences.get(name) ?? 0) + 1;
    occurrences.set(name, occurrence);
    return {
      name,
      key: JSON.stringify([name, occurrence]),
      sourceIndex,
      defaultWidth: Math.max(112, Math.min(320, length * 8 + 42)),
    };
  });
  if (!order) return grid;

  const ranks = new Map(order.map((key, index) => [key, index]));
  return grid.sort((left, right) => (ranks.get(left.key) ?? order.length) - (ranks.get(right.key) ?? order.length));
}

function dropSide(event: DragEvent<HTMLTableCellElement>) {
  const { left, width } = event.currentTarget.getBoundingClientRect();
  return event.clientX < left + width / 2 ? "before" : "after";
}

function fittedColumnWidth(header: HTMLTableCellElement, body: HTMLTableSectionElement) {
  const range = document.createRange();

  function measure(cell: HTMLTableCellElement, label: Element) {
    // Measure the full text and reserve the space used by the cell's controls and padding.
    range.selectNodeContents(label);
    return (
      range.getBoundingClientRect().width + cell.getBoundingClientRect().width - label.getBoundingClientRect().width
    );
  }

  const heading = header.querySelector(".result-column-name")!;
  let width = measure(header, heading);
  for (const row of body.rows) {
    const cell = row.cells[header.cellIndex];
    const label = cell?.querySelector(".result-cell > span");
    if (label) width = Math.max(width, measure(cell, label));
    if (width >= maxColumnWidth) break;
  }
  return Math.ceil(width);
}

type Point = [number, number];
type Selection = { anchor: Point; end: Point };
const between = (n: number, a: number, b: number) => n >= Math.min(a, b) && n <= Math.max(a, b);
const GridRows = memo(function GridRows({
  indices,
  selection,
  select,
  formats,
  sticky,
  record,
  copy,
  rows,
  grid,
  onOpenCell,
  onMenu,
  rowOffset,
  cellPending,
  rowDeleted,
}: {
  indices: number[];
  selection?: Selection;
  select: (point: Point, extend: boolean) => void;
  formats: Record<string, string>;
  sticky: (j: number) => React.CSSProperties | undefined;
  record: (i: number) => void;
  copy: () => void;
  locale: string;
  rows: Row[];
  grid: GridColumn[];
  onOpenCell: (cell: Cell) => void;
  onMenu: (point: MenuPoint, cell: Cell) => void;
  rowOffset: number;
  cellPending?: (row: number, column: number) => boolean;
  rowDeleted?: (row: number) => boolean;
}) {
  const { nullLabel, display } = useContext(PreferencesContext);
  const tabStop = useRef<HTMLButtonElement | null>(null);

  function navigate(event: KeyboardEvent<HTMLTableSectionElement>) {
    if (event.key === "Enter" && event.altKey && event.target instanceof HTMLButtonElement) {
      const tr = event.target.closest("tr");
      if (tr) {
        event.preventDefault();
        record(indices[tr.sectionRowIndex]);
      }
      return;
    }
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "c") {
      event.preventDefault();
      copy();
      return;
    }
    if (event.altKey || event.ctrlKey || event.metaKey || !(event.target instanceof HTMLButtonElement)) return;
    const cell = event.target.closest("td");
    if (!cell) return;
    const row = cell.parentElement as HTMLTableRowElement;
    const nextByKey = {
      ArrowLeft: row.cells[cell.cellIndex - 1],
      ArrowRight: row.cells[cell.cellIndex + 1],
      ArrowUp: event.currentTarget.rows[row.sectionRowIndex - 1]?.cells[cell.cellIndex],
      ArrowDown: event.currentTarget.rows[row.sectionRowIndex + 1]?.cells[cell.cellIndex],
    };
    if (!Object.hasOwn(nextByKey, event.key)) return;
    event.preventDefault();
    const next = nextByKey[event.key as keyof typeof nextByKey];
    if (next?.tagName === "TD") {
      if (event.shiftKey && !selection) select([row.sectionRowIndex, cell.cellIndex - 1], false);
      select([(next.parentElement as HTMLTableRowElement).sectionRowIndex, next.cellIndex - 1], event.shiftKey);
      next.querySelector("button")?.focus();
    }
  }

  return (
    <tbody onKeyDown={navigate}>
      {indices.map((i, r) => {
        const row = rows[i];
        return (
          <tr key={i} data-deleted={rowDeleted?.(i) || undefined}>
            <th
              scope="row"
              className="row-index"
              aria-label={rowDeleted?.(i) ? t("Row {0} · Pending deletion", rowOffset + i + 1) : undefined}
            >
              <button
                className="record-button"
                type="button"
                tabIndex={r === 0 ? 0 : -1}
                title={t("View record")}
                onClick={() => record(i)}
              >
                {rowOffset + i + 1}
              </button>
            </th>
            {grid.map(({ key, sourceIndex }, j) => {
              const value = row[sourceIndex];
              const pending = cellPending?.(i, sourceIndex);
              return (
                <td
                  key={key}
                  style={sticky(j)}
                  data-selected={
                    (selection &&
                      between(r, selection.anchor[0], selection.end[0]) &&
                      between(j, selection.anchor[1], selection.end[1])) ||
                    undefined
                  }
                  data-pending={pending || undefined}
                >
                  <button
                    className="result-cell"
                    type="button"
                    title={t("View full value")}
                    aria-haspopup="dialog"
                    aria-label={
                      pending
                        ? t("{0} · Pending change", value === "" ? t("Empty string") : (value ?? nullLabel))
                        : value === ""
                          ? t("Empty string")
                          : undefined
                    }
                    tabIndex={r === 0 && j === 0 ? 0 : -1}
                    ref={r === 0 && j === 0 ? tabStop : undefined}
                    onFocus={(event) => {
                      if (tabStop.current) tabStop.current.tabIndex = -1;
                      event.currentTarget.tabIndex = 0;
                      tabStop.current = event.currentTarget;
                    }}
                    onPointerDown={(e) => {
                      if (e.button === 0) select([r, j], e.shiftKey);
                    }}
                    onContextMenu={event => {
                      if (!selection || !between(r, selection.anchor[0], selection.end[0]) ||
                          !between(j, selection.anchor[1], selection.end[1])) select([r, j], false);
                      onMenu(menuPoint(event), { row: i, column: sourceIndex, value });
                    }}
                    onPointerEnter={(e) => {
                      if (e.buttons === 1 && selection) select([r, j], true);
                    }}
                    onClick={(e) => {
                      if (!e.shiftKey) onOpenCell({ row: i, column: sourceIndex, value });
                    }}
                  >
                    <span>
                      {value === null ? <em>{nullLabel}</em> : value === "" ? <em>""</em> : displayValue(value, formats[key] ?? globalFormat(value, display))}
                    </span>
                    <Maximize2 size={13} aria-hidden="true" />
                  </button>
                </td>
              );
            })}
          </tr>
        );
      })}
    </tbody>
  );
});

export function GridMenu({ label, icon: Icon, items, disabled, caption, className = "" }: {
  label: string;
  icon: LucideIcon;
  items: (MenuAction | null)[];
  disabled?: boolean;
  caption?: string;
  className?: string;
}) {
  const [point, setPoint] = useState<MenuPoint>();
  const close = useCallback(() => setPoint(undefined), []);
  return <>
    <button type="button" className={`button grid-command ${className}`} title={label} aria-label={label}
      aria-haspopup="menu" aria-expanded={!!point} disabled={disabled} onClick={event => {
        const trigger = event.currentTarget;
        const { left, bottom } = trigger.getBoundingClientRect();
        setPoint({ trigger, x: left, y: bottom + 3 });
      }}>
      <Icon size={16} aria-hidden="true" />
      {caption && <span>{caption}</span>}
    </button>
    {point && <ContextMenu point={point} label={label} items={items} close={close} />}
  </>;
}

export type ResultGridHandle = { fitAllColumns: () => void };

export function ResultGrid({
  toolbarHost, feedbackHost, onResetColumnWidths,
  relation,
  columns,
  rows,
  truncated,
  columnWidths,
  onColumnWidthsChange,
  columnOrder,
  onColumnOrderChange,
  columnActions,
  sort,
  rowOffset = 0,
  onFilterValue,
  cellActions,
  cellPending,
  rowDeleted,
  ref,
}: {
  toolbarHost?: HTMLDivElement | null;
  feedbackHost?: HTMLDivElement | null;
  onResetColumnWidths?: () => void;
  relation?: RelationTarget;
  columns: string[];
  rows: Row[];
  truncated: boolean;
  columnWidths?: ReadonlyMap<string, number>;
  onColumnWidthsChange: (widths: [string, number][]) => void;
  columnOrder?: string[];
  onColumnOrderChange: (order: string[]) => void;
  columnActions?: (column: number) => ReactNode;
  sort?: { column: number; direction: "ascending" | "descending" };
  rowOffset?: number;
  onFilterValue?: (column: number, value: string | null) => void;
  cellActions?: (cell: Cell, close: () => void) => ReactNode;
  cellPending?: (row: number, column: number) => boolean;
  rowDeleted?: (row: number) => boolean;
  ref?: Ref<ResultGridHandle>;
}) {
  const { nullLabel, display } = useContext(PreferencesContext);
  const all = useMemo(() => gridColumns(columns, rows, columnOrder), [columns, rows, columnOrder]);
  const [hidden, setHidden] = useState<string[]>([]);
  const [formats, setFormats] = useState<Record<string, string>>({});
  const [freeze, setFreeze] = useState(0);
  const [search, setSearch] = useState("");
  const [selection, setSelection] = useState<Selection>();
  const [mode, setMode] = useState("headers");
  const [status, setStatus] = useState("");
  const [menu, setMenu] = useState<{ point: MenuPoint; cell: Cell }>();
  const closeMenu = useCallback(() => setMenu(undefined), []);
  const [record, setRecord] = useState<number>();
  const settings = useRef<HTMLDialogElement>(null);
  const settingsTitle = useId();
  const [columnFilter, setColumnFilter] = useState("");
  const grid = useMemo(() => all.filter((c) => !hidden.includes(c.key)), [all, hidden]);
  const frozen = new Set(grid.slice(0, freeze).map(column => column.key));
  const filterTerm = columnFilter.trim().toLowerCase();
  const filteredColumns = filterTerm ? all.filter(column => column.name.toLowerCase().includes(filterTerm)) : all;
  const indices = useMemo(
    () =>
      rows.flatMap((row, i) =>
        !search || grid.some((c) => (row[c.sourceIndex] ?? nullLabel).toLowerCase().includes(search.toLowerCase()))
          ? [i]
          : [],
      ),
    [rows, search, grid, nullLabel],
  );
  function select(end: Point, extend: boolean) {
    setSelection((prev) => ({ anchor: extend && prev ? prev.anchor : end, end }));
    setStatus("");
  }
  function copy(format = mode) {
    const cols = grid.filter((_, j) => !selection || between(j, selection.anchor[1], selection.end[1]));
    const values = indices
      .filter((_, r) => !selection || between(r, selection.anchor[0], selection.end[0]))
      .map((i) => cols.map((c) => rows[i][c.sourceIndex]));
    return writeClipboard(clipboardData(format, cols.map(c => c.name), values, relation));
  }
  async function writeClipboard(text: string) {
    try {
      await navigator.clipboard.writeText(text);
      setStatus(t("Copied"));
    } catch {
      setStatus(t("Copy failed"));
    }
  }
  const widths = grid.map(({ key, defaultWidth }) => clampColumnWidth(columnWidths?.get(key) ?? defaultWidth));
  const rowNumberWidth = Math.max(indexWidth, String(rowOffset + rows.length).length * 8 + 25);
  function sticky(j: number): React.CSSProperties | undefined {
    if (j < freeze) return { position: "sticky", left: widths.slice(0, j).reduce((a, b) => a + b, 0) };
  }
  const table = useRef<HTMLTableElement>(null);
  const drag = useRef<{ pointerId: number; startX: number; width: number } | null>(null);
  const draggedColumn = useRef<string | null>(null);
  const [dropTarget, setDropTarget] = useState<DropTarget>();
  const dialog = useRef<HTMLDialogElement>(null);
  const [cell, setCell] = useState<Cell>();
  const dialogTitle = useId();

  function resize(column: number, value: number) {
    onColumnWidthsChange([[grid[column].key, clampColumnWidth(value)]]);
  }

  function fitColumns(indexes: number[]) {
    const headers = table.current?.tHead?.rows[0]?.cells;
    const body = table.current?.tBodies[0];
    if (!headers || !body) return;

    onColumnWidthsChange(
      indexes.map((index) => {
        // The first header is the row number, which has a fixed width.
        const width = fittedColumnWidth(headers[index + 1], body);
        return [grid[index].key, clampColumnWidth(width)];
      }),
    );
  }

  useImperativeHandle(ref, () => ({ fitAllColumns: () => fitColumns(grid.map((_, index) => index)) }));

  function moveColumn(source: string, target: string, side: DropTarget["side"]) {
    if (source === target) return;
    setSelection(undefined);
    const order = all.map(({ key }) => key);
    const next = order.filter((key) => key !== source);
    next.splice(next.indexOf(target) + (side === "after" ? 1 : 0), 0, source);
    if (next.some((key, index) => key !== order[index])) onColumnOrderChange(next);
  }

  function endColumnDrag() {
    draggedColumn.current = null;
    setDropTarget(undefined);
  }

  function trackColumnDrop(event: DragEvent<HTMLTableCellElement>, key: string) {
    if (!draggedColumn.current) return;
    if (draggedColumn.current === key) {
      setDropTarget(undefined);
      return;
    }
    event.preventDefault();
    event.dataTransfer.dropEffect = "move";
    const side = dropSide(event);
    setDropTarget((current) => (current?.key === key && current.side === side ? current : { key, side }));
  }

  function dropColumn(event: DragEvent<HTMLTableCellElement>, key: string) {
    const source = draggedColumn.current;
    if (!source) return;
    event.preventDefault();
    moveColumn(source, key, dropSide(event));
    endColumnDrag();
  }

  function moveColumnWithKeyboard(event: KeyboardEvent<HTMLSpanElement>, index: number) {
    if (!event.shiftKey || (event.key !== "ArrowLeft" && event.key !== "ArrowRight")) return;
    event.preventDefault();
    const right = event.key === "ArrowRight";
    const target = grid[index + (right ? 1 : -1)];
    if (target) moveColumn(grid[index].key, target.key, right ? "after" : "before");
  }

  function startResize(event: PointerEvent<HTMLSpanElement>, width: number) {
    if (event.button !== 0 || drag.current) return;
    event.preventDefault();
    event.currentTarget.focus({ preventScroll: true });
    event.currentTarget.setPointerCapture(event.pointerId);
    drag.current = { pointerId: event.pointerId, startX: event.clientX, width };
  }

  function resizeWithKeyboard(event: KeyboardEvent<HTMLSpanElement>, column: number) {
    if (event.key === "Enter") {
      event.preventDefault();
      fitColumns([column]);
      return;
    }
    if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
    event.preventDefault();
    resize(column, widths[column] + (event.key === "ArrowRight" ? resizeStep : -resizeStep));
  }

  const openCell = useCallback((cell: Cell) => {
    setCell(cell);
    dialog.current?.showModal();
  }, []);

  const copyLabel = selection ? t("Copy selection") : t("Copy grid");
  const options = [
    ["headers", "Excel · " + t("With headers")],
    ["plain", "Excel · " + t("Without headers")],
    ["json", "JSON"],
    ["insert", relation ? "INSERT" : "INSERT · target_table"],
  ];
  const copyItems = options.map(([value, label]) => ({
    label, icon: mode === value ? Check : undefined, disabled: !indices.length,
    run: () => { setMode(value); void copy(value); },
  }));
  const columnItems = [
    { label: t("Column settings"), icon: Columns3, run: () => settings.current?.showModal() },
    { label: t("Fit columns"), icon: Maximize2, run: () => fitColumns(grid.map((_, i) => i)) },
    { label: t("Reset widths"), icon: RotateCcw, disabled: !onResetColumnWidths, run: () => onResetColumnWidths?.() },
  ];
  function clearSelection() {
    setSelection(undefined);
    setStatus("");
  }
  function escapeSelection(event: KeyboardEvent) {
    if (selection && event.key === "Escape" && !event.defaultPrevented) {
      event.preventDefault();
      clearSelection();
    }
  }
  const feedback = <>
    {search && <span>{indices.length}/{rows.length}</span>}
    <span role="status">{status}</span>
  </>;
  const tools = (
    <div className="grid-tools" onKeyDown={escapeSelection}>
      <label className="grid-search">
        <Search size={14} aria-hidden="true" />
        <input type="search" placeholder={t("Search grid")} aria-label={t("Search grid")} value={search}
          onChange={event => { setSearch(event.target.value); clearSelection(); }} />
      </label>
      {selection && <button type="button" className="button grid-command grid-clear" aria-label={t("Clear selection")}
        title={t("Clear selection") + " (Esc)"} onClick={clearSelection}><X size={15} /></button>}
      {toolbarHost === undefined
        ? <button type="button" onClick={() => settings.current?.showModal()}>{t("Columns")}</button>
        : <GridMenu className="grid-columns" label={t("Columns")} icon={Columns3} items={columnItems} />}
      <div className="grid-copy">
        <button type="button" className="button grid-command" disabled={!indices.length} aria-label={copyLabel}
          title={copyLabel + " · " + options.find(([value]) => value === mode)?.[1]} onClick={() => void copy()}>
          <Copy size={15} aria-hidden="true" /><span>{selection ? copyLabel : t("Copy")}</span>
        </button>
        <GridMenu label={t("Copy format")} icon={ChevronDown} items={copyItems} disabled={!indices.length} />
      </div>
      {toolbarHost && <GridMenu className="grid-more" label={t("More")} icon={Ellipsis}
        items={[...columnItems, null, { label: copyLabel, icon: Copy, disabled: !indices.length, run: () => void copy() },
          ...copyItems.map(item => ({ ...item, label: t("Copy") + " · " + item.label }))]} />}
      {feedbackHost === undefined && feedback}
    </div>
  );

  return (
    <>
      {menu && <ContextMenu point={menu.point} label={t("Results grid")} close={closeMenu} items={[
        { label: t("Copy value"), icon: Copy, run: () => writeClipboard(menu.cell.value ?? "NULL") },
        { label: t("Copy row"), icon: Rows3, run: () => writeClipboard(clipboardData("plain",
          grid.map(c => c.name), [grid.map(c => rows[menu.cell.row][c.sourceIndex])])) },
        { label: t("Copy column name"), icon: Columns3, run: () => writeClipboard(columns[menu.cell.column]) },
        { label: t("Copy selection"), hint: "Ctrl+C", run: copy },
        null,
        { label: t("View full value"), icon: Maximize2, run: () => openCell(menu.cell) },
        { label: t("View record"), icon: Rows3, run: () => setRecord(menu.cell.row) },
        ...onFilterValue ? [{ label: t("Filter by this value"), icon: Filter,
          run: () => onFilterValue(menu.cell.column, menu.cell.value) }] : [],
      ]} />}
      {toolbarHost ? createPortal(tools, toolbarHost) : toolbarHost === undefined && tools}
      {feedbackHost && createPortal(feedback, feedbackHost)}
      <dialog className="cell-dialog column-settings" ref={settings} aria-labelledby={settingsTitle}
        onClose={() => setColumnFilter("")}>
        <header className="object-header">
          <Columns3 size={21} className="object-symbol" aria-hidden="true" />
          <div className="object-identity">
            <h2 id={settingsTitle}>{t("Columns")}</h2>
            <div>
              {relation && <span title={`${relation.schema}.${relation.name}`}>{relation.schema}.{relation.name}</span>}
              <span className="column-count" role="status">{t("{0} of {1} visible", grid.length, all.length)}</span>
            </div>
          </div>
          <button className="icon-button" type="button" aria-label={t("Close")} title={t("Close")}
            onClick={() => settings.current?.close()}><X size={17} /></button>
        </header>
        <div className="column-tools">
          <div className="object-search-form">
            <label>
              <Search size={15} aria-hidden="true" />
              <input type="search" placeholder={t("Filter columns")} aria-label={t("Filter columns")}
                value={columnFilter} onChange={event => setColumnFilter(event.target.value)} />
            </label>
          </div>
          <label className="column-freeze">
            <Pin size={14} aria-hidden="true" />{t("Freeze first columns")}
            <input type="number" min={0} max={grid.length} value={Math.min(freeze, grid.length)}
              onChange={event => setFreeze(Math.min(grid.length, Math.max(0, Math.floor(+event.target.value))))} />
          </label>
        </div>
        <div className="column-options" data-long={all.length >= 10}>
          <div className="column-options-head" aria-hidden="true">
            <span>{t("Name")}</span><span>{t("Display format")}</span>
          </div>
          {!filteredColumns.length && <p className="object-empty">{t("No matching columns.")}</p>}
          {filteredColumns.map(c => (
            <div className="column-option" key={c.key} data-hidden={hidden.includes(c.key)}>
              <label>
                <input
                  type="checkbox"
                  checked={!hidden.includes(c.key)}
                  disabled={grid.length === 1 && !hidden.includes(c.key)}
                  onChange={(e) => {
                    clearSelection();
                    setHidden(e.target.checked ? hidden.filter((k) => k !== c.key) : [...hidden, c.key]);
                  }}
                />
                <span>{c.name}</span>
                {frozen.has(c.key) && <Pin size={13} aria-label={t("Frozen column")} />}
              </label>
              <select
                aria-label={t("Format {0}", c.name)}
                value={formats[c.key] ?? "default"}
                onChange={(e) => {
                  const next = { ...formats };
                  if (e.target.value === "default") delete next[c.key];
                  else next[c.key] = e.target.value;
                  setFormats(next);
                }}
              >
                <option value="default">{t("Default")} · {display === "date" ? t("Date") : display === "number" ? t("Number") : t("Original")}</option>
                <option value="">{t("Original")}</option>
                <option value="date">{t("Date")}</option>
                <option value="number">{t("Number")}</option>
                <option>BRL</option>
                <option>USD</option>
                <option>EUR</option>
              </select>
            </div>
          ))}
        </div>
        <footer className="dialog-actions">
          <button className="button button-secondary" type="button" disabled={grid.length === all.length}
            onClick={() => { clearSelection(); setHidden([]); }}>
            <Eye size={15} aria-hidden="true" />{t("Show all columns")}
          </button>
          <button className="button button-primary" type="button" onClick={() => settings.current?.close()}>
            <Check size={15} aria-hidden="true" />{t("Done")}
          </button>
        </footer>
      </dialog>
      {record !== undefined && rows[record] && <RecordViewer columns={all} row={rows[record]} index={record}
        indices={indices} offset={rowOffset} relation={relation} onRecord={setRecord} />}
      <div className="grid-scroll" onKeyDown={escapeSelection} tabIndex={0} aria-label={t("Results grid")}>
        <table ref={table} style={{ width: widths.reduce((total, width) => total + width, rowNumberWidth) }}>
          <colgroup>
            <col style={{ width: rowNumberWidth }} />
            {grid.map(({ key }, index) => (
              <col key={key} style={{ width: widths[index] }} />
            ))}
          </colgroup>
          <thead>
            <tr>
              <th scope="col" className="row-index">
                #
              </th>
              {grid.map(({ name, key, sourceIndex }, index) => (
                <th
                  scope="col"
                  style={sticky(index)}
                  key={key}
                  data-drop-side={dropTarget?.key === key ? dropTarget.side : undefined}
                  aria-sort={sort?.column === sourceIndex ? sort.direction : undefined}
                  onDragOver={(event) => trackColumnDrop(event, key)}
                  onDrop={(event) => dropColumn(event, key)}
                >
                  <div className={columnActions ? "result-column-with-actions" : undefined}>
                    <span
                      className="result-column-name"
                      draggable
                      tabIndex={0}
                      aria-keyshortcuts="Shift+ArrowLeft Shift+ArrowRight"
                      title={t("{0} · Drag or use Shift + arrow to move", name)}
                      onDragStart={(event) => {
                        draggedColumn.current = key;
                        event.dataTransfer.effectAllowed = "move";
                        event.dataTransfer.setData("application/x-saci-column", "column");
                      }}
                      onDragEnd={endColumnDrag}
                      onKeyDown={(event) => moveColumnWithKeyboard(event, index)}
                    >
                      {name}
                    </span>
                    {columnActions && <div className="result-column-actions">{columnActions(sourceIndex)}</div>}
                  </div>
                  <span
                    className="column-resize"
                    role="separator"
                    tabIndex={0}
                    aria-orientation="vertical"
                    aria-label={t("Resize column {0}", name)}
                    aria-valuemin={minColumnWidth}
                    aria-valuemax={maxColumnWidth}
                    aria-valuenow={widths[index]}
                    aria-valuetext={`${widths[index]} pixels`}
                    aria-keyshortcuts="ArrowLeft ArrowRight Enter"
                    title={t("Drag to resize or double-click to fit content")}
                    onDoubleClick={() => fitColumns([index])}
                    onPointerDown={(event) => startResize(event, widths[index])}
                    onPointerMove={(event) => {
                      const start = drag.current;
                      if (start?.pointerId === event.pointerId)
                        resize(index, start.width + event.clientX - start.startX);
                    }}
                    onLostPointerCapture={(event) => {
                      if (drag.current?.pointerId === event.pointerId) drag.current = null;
                    }}
                    onKeyDown={(event) => resizeWithKeyboard(event, index)}
                  />
                </th>
              ))}
            </tr>
          </thead>
          <GridRows
            indices={indices}
            selection={selection}
            select={select}
            copy={() => void copy()}
            formats={formats}
            sticky={sticky}
            record={setRecord}
            locale={language()}
            key={JSON.stringify(grid.map(({ key }) => key))}
            rows={rows}
            grid={grid}
            onOpenCell={openCell}
            onMenu={(point, cell) => setMenu({ point, cell })}
            rowOffset={rowOffset}
            cellPending={cellPending}
            rowDeleted={rowDeleted}
          />
        </table>
        {rows.length === 0 && !truncated && <p className="grid-empty">{t("The query returned no rows.")}</p>}
      </div>
      <dialog className="cell-dialog cell-inspector" ref={dialog} aria-labelledby={dialogTitle} onClose={() => setCell(undefined)}>
        <header className="object-header">
          <Table2 size={21} className="object-symbol" aria-hidden="true" />
          <div className="object-identity">
            <h2 id={dialogTitle}>{t("Cell value")}</h2>
            {cell && (
              <div>
                {relation && <span title={`${relation.schema}.${relation.name}`}>{relation.schema}.{relation.name}</span>}
                <strong title={columns[cell.column]}>{columns[cell.column]}</strong>
                <small>{t("· Row")} {rowOffset + cell.row + 1}</small>
              </div>
            )}
          </div>
          <button type="button" className="icon-button" title={t("Close")} aria-label={t("Close")}
            onClick={() => dialog.current?.close()}><X size={17} /></button>
        </header>
        {cell && <div className="cell-content">
          <CopyButton label={t("Copy value")} text={cell.value ?? "NULL"} />
          {cell.value === null || cell.value === "" ? (
            <p className="cell-value-state">{cell.value === null ? nullLabel : t("Empty string")}</p>
          ) : (
            <CellContent key={cell.row + "-" + cell.column} value={cell.value} />
          )}
        </div>}
        {cell && (onFilterValue || cellActions) && (
          <div className="cell-actions">
            {onFilterValue && (
              <button
                className="button button-secondary"
                type="button"
                onClick={() => {
                  dialog.current?.close();
                  onFilterValue(cell.column, cell.value);
                }}
              >
                <Filter size={14} aria-hidden="true" />{t("Filter by this value")}
              </button>
            )}
            {cellActions?.(cell, () => dialog.current?.close())}
          </div>
        )}
      </dialog>
    </>
  );
}
