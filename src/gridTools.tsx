import { useMemo, useState } from "react";
import { language, t } from "./i18n";
import type { RelationTarget } from "./catalog";

type Row = (string | null)[];
export const ident = (s: string) => '"' + s.replaceAll('"', '""') + '"';
export const literal = (s: string | null) =>
  s === null ? "NULL" : "E'" + s.replaceAll("\\", "\\\\").replaceAll("'", "''") + "'";
export const qualified = (target?: RelationTarget) =>
  target ? [ident(target.schema), ident(target.name)].join(".") : '"target_table"';

export function clipboardData(mode: string, names: string[], rows: Row[], target?: RelationTarget) {
  if (mode === "json") {
    const used = new Set<string>();
    const keys = names.map((name) => {
      let key = name,
        i = 1;
      while (used.has(key)) key = name + "_" + ++i;
      used.add(key);
      return key;
    });
    return JSON.stringify(
      rows.map((row) => Object.fromEntries(keys.map((key, i) => [key, row[i]]))),
      null,
      2,
    );
  }
  if (mode === "insert")
    return rows
      .map(
        (row) =>
          "INSERT INTO " +
          qualified(target) +
          " (" +
          names.map(ident).join(", ") +
          ") VALUES (" +
          row.map(literal).join(", ") +
          ");",
      )
      .join("\n");
  return (mode === "headers" ? [names, ...rows] : rows)
    .map((row) =>
      row
        .map((v) => (v === null ? "" : v === "" || /[\t\r\n"]/.test(v) ? '"' + v.replaceAll('"', '""') + '"' : v))
        .join("\t"),
    )
    .join("\r\n");
}

export function displayValue(value: string, format?: string) {
  if (!format) return value;
  if (format === "date") {
    const date = new Date(value.length === 10 ? value + "T00:00:00" : value);
    if (!Number.isFinite(+date)) return value;
    return value.length === 10 ? date.toLocaleDateString(language()) : date.toLocaleString(language());
  }
  if (!/^[+-]?\d+(\.\d+)?$/.test(value)) return value;
  const options: Intl.NumberFormatOptions =
    format === "number" ? { maximumFractionDigits: 20 } : { style: "currency", currency: format };
  // Modern Intl accepts decimal strings and avoids precision loss in large amounts.
  return (new Intl.NumberFormat(language(), options).format as unknown as (decimal: string) => string)(value);
}

// Whitespace only. Round-tripping through JS numbers would lose numeric precision.
export function prettyJson(text: string) {
  let depth = 0;
  return text.replace(/"(?:[^"\\]|\\.)*"|\s+|[{}\[\],:]/g, (token) => {
    if (token.startsWith('"')) return token;
    if (token === ":") return ": ";
    if (token.trim() === "") return "";
    const closing = token === "}" || token === "]";
    if (closing) depth--;
    else if (token !== ",") depth++;
    const indent = "\n" + "  ".repeat(Math.min(32, depth));
    return closing ? indent + token : token + indent;
  });
}

export function CellContent({ value }: { value: string }) {
  const [filter, setFilter] = useState("");
  const [status, setStatus] = useState("");
  const items = useMemo(() => {
    if (!/^\s*[\[{]/.test(value)) return [];
    try {
      const result: { path: string; value: string }[] = [];
      // Use the source token for numeric leaves to keep bigint and numeric precision.
      const tokens: string[] = [];
      const root = JSON.parse(value, (_key: string, v: unknown, ctx?: { source: string }) => {
        if (typeof v === "number") tokens.push(ctx?.source ?? String(v));
        return v;
      });
      let n = 0;
      function visit(v: unknown, path: string) {
        if (v && typeof v === "object" && Object.keys(v).length) {
          for (const [key, child] of Object.entries(v))
            visit(child, path + "[" + (Array.isArray(v) ? key : JSON.stringify(key)) + "]");
        } else
          result.push({
            path,
            value: typeof v === "number" ? tokens[n++] : typeof v === "string" ? v : JSON.stringify(v),
          });
      }
      visit(root, "$");
      return result;
    } catch {
      return [];
    }
  }, [value]);
  async function copy(s: string) {
    try {
      await navigator.clipboard.writeText(s);
      setStatus(t("Copied"));
    } catch {
      setStatus(t("Copy failed"));
    }
  }
  const matches = items.filter((item) => item.path.toLowerCase().includes(filter.toLowerCase()));
  return (
    <>
      <pre className="cell-value" tabIndex={0}>
        {items.length ? prettyJson(value) : value}
      </pre>
      {items.length > 0 && (
        <details className="json-properties" open>
          <summary>
            JSON · {t("Properties")} ({matches.length})
          </summary>
          <input
            type="search"
            aria-label={t("Find property")}
            placeholder={t("Find property")}
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
          />
          <span role="status">{status}</span>
          {matches.slice(0, 200).map((item) => (
            <div key={item.path}>
              <code>{item.path}</code>
              <button type="button" onClick={() => void copy(item.path)}>
                {t("Copy path")}
              </button>
              <code>{item.value}</code>
              <button type="button" onClick={() => void copy(item.value)}>
                {t("Copy value")}
              </button>
            </div>
          ))}
          {matches.length > 200 && t("Showing the first 200 matches.")}
        </details>
      )}
    </>
  );
}
