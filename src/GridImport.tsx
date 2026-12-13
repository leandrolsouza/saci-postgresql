import { Upload } from "lucide-react";
import { invoke, isTauri } from "@tauri-apps/api/core";
import { useEffect,type RefObject,useRef, useState } from "react";
import { t } from "./i18n";
import type { Column } from "./catalog";

type Row = (string | null)[];
type Value = { column: number; value: string | null };

export function GridImport({autoOpen,
  columns,
  required,
  remaining,
  stage,
  disabled,
}: {
  autoOpen:RefObject<boolean>;
  columns: Column[];
  required: number[];
  remaining: number;
  stage: (rows: Value[][]) => void;
  disabled: boolean;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(()=>{if(autoOpen.current&&!disabled){autoOpen.current=false;dialog.current?.showModal()}},[disabled,autoOpen]);
  const [data, setData] = useState<Row[]>([]);
  const [map, setMap] = useState<number[]>([]);
  const [header, setHeader] = useState(true);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  function configure(rows: Row[], hasHeader: boolean) {
    setData(rows);
    setHeader(hasHeader);
    setMap(
      rows[0]?.map((name, i) => (hasHeader ? columns.find((c) => c.name === name) : columns[i])?.number ?? 0) ?? [],
    );
  }
  async function load(paste: boolean) {
    if (!isTauri() || busy) return;
    setBusy(true);
    setError("");
    configure([], true);
    try {
      const rows = await invoke<Row[] | null>("import_rows", {
        paste: paste ? await navigator.clipboard.readText() : null,
      });
      if (rows)
        configure(rows, rows.length > 1 && (!paste || rows[0]?.every((name) => columns.some((c) => c.name === name))));
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  }
  const rows = data.slice(header ? 1 : 0);
  const targets = map.filter(Boolean);
  const valid =
    rows.length > 0 &&
    rows.length <= remaining &&
    targets.length &&
    targets.length === new Set(targets).size &&
    required.every((n) => targets.includes(n)) &&
    map.every((n, i) => !columns.find((c) => c.number === n)?.notNull || rows.every((r) => r[i] !== null));
  return (
    <>
      <button
        type="button"
        className="button button-secondary"
        title={t("Import")} aria-label={t("Import")}
        disabled={disabled}
        onClick={() => {
          configure([], true);
          setError("");
          dialog.current?.showModal();
        }}
      >
        <Upload size={15} aria-hidden="true" /><span>{t("Import")}</span>
      </button>
      <dialog ref={dialog} className="cell-dialog import-grid">
        <form method="dialog" className="cell-dialog-header">
          <h2>{t("Import")}</h2>
          <button disabled={busy}>{t("Close")}</button>
        </form>
        <p>{t("CSV (UTF-8, comma) or first XLSX sheet · 8 MiB · up to {0} new rows", remaining)}</p>
        <div className="grid-tools">
          <button disabled={busy} onClick={() => void load(false)}>
            {t("Choose file")}
          </button>
          <button disabled={busy} onClick={() => void load(true)}>
            {t("Paste from Excel")}
          </button>
          <label>
            <input
              type="checkbox"
              checked={header}
              disabled={busy}
              onChange={(e) => configure(data, e.target.checked)}
            />
            {t("First row contains headers")}
          </label>
        </div>
        {error && <p role="alert">{error}</p>}
        {data.length > 0 && (
          <>
            <div className="import-scroll">
              <table>
                <thead>
                  <tr>
                    {map.map((n, i) => (
                      <th key={i}>
                        {header ? data[0][i] : i + 1}
                        <select
                          aria-label={t("Destination column {0}", i + 1)}
                          value={n}
                          onChange={(e) => setMap(map.map((v, j) => (i === j ? +e.target.value : v)))}
                        >
                          <option value={0}>{t("Skip")}</option>
                          {columns.map((c) => (
                            <option key={c.number} value={c.number}>
                              {c.name}
                              {required.includes(c.number) ? " *" : ""}
                            </option>
                          ))}
                        </select>
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {rows.slice(0, 20).map((row, i) => (
                    <tr key={i}>
                      {row.map((v, j) => (
                        <td key={j}>{v === null ? <em>NULL</em> : v === "" ? '""' : v}</td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <p>{t("Preview of {0} rows (up to 20 shown)", rows.length)}</p>
            {!valid && <p role="alert">{t("Check row count, required fields, duplicate mappings and NULL values.")}</p>}
            <button
              className="button button-primary"
              disabled={!valid || busy || disabled}
              onClick={() => {
                stage(rows.map((row) => row.flatMap((value, i) => (map[i] ? [{ column: map[i], value }] : []))));
                dialog.current?.close();
                configure([], true);
              }}
            >
              {t("Stage inserts")}
            </button>
          </>
        )}
      </dialog>
    </>
  );
}
