import { invoke, isTauri } from "@tauri-apps/api/core";
import { useEffect, useRef, useState } from "react";
import type { CatalogScope } from "./catalog";
import type { Statement } from "./QueryMonitor";
import { formats, t } from "./i18n";

export type Counter = Omit<Statement, "sql" | "truncated">;
type History = { enabled: boolean; times: number[]; samples: Counter[][] };
type Range = [number, number, number, number];
type Capture = { statements: Statement[]; at: Date; refresh?: number };
type Request = { kind: "save"; at: number; rows: Counter[] } | { kind: "load"; times: Range } | { kind: "clear" | "list" };

function latest(times: number[]): Range {
  const [end = 0, middle = 0, start = 0] = times;
  return [start, middle, middle, end];
}

export function usePerformanceHistory(scope: CatalogScope | undefined, snapshot: Capture, available: boolean) {
  const [history, setHistory] = useState<History>();
  const [range, setRange] = useState<Range>();
  const [samples, setSamples] = useState<Counter[][]>();
  const [error, setError] = useState("");
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  const last = useRef<{ at: number; refresh?: number } | undefined>(undefined);
  const active = !!scope && isTauri();

  async function request(action: Request) {
    setBusy(true);
    setError("");
    try {
      const result = await invoke<History>("performance_history", { scope, action });
      if (range && !range.every(time => result.times.includes(time))) {
        setRange(latest(result.times));
        setSamples(undefined);
      }
      setHistory({ ...result, samples: [] });
      if (action.kind === "load") setSamples(result.samples);
      if (!result.enabled) {
        setRange(undefined);
        setSamples(undefined);
      }
      if (action.kind === "clear") {
        setSamples(undefined);
        setRange(undefined);
        setConfirm(false);
      }
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  }

  function capture() {
    const at = snapshot.at.getTime();
    if (!active || busy || (last.current?.at === at && last.current.refresh === snapshot.refresh)) return;
    last.current = { at, refresh: snapshot.refresh };
    if (!available) {
      void request({ kind: "list" });
      return;
    }
    const rows = snapshot.statements.slice(0, 10000).map(({sql, truncated, ...counter}) => counter);
    void request({ kind: "save", at, rows });
  }

  useEffect(() => {
    if (!last.current || last.current.refresh !== snapshot.refresh ||
        snapshot.at.getTime() - last.current.at >= 60_000) capture();
  }, [snapshot, busy, available]);

  const times = history?.times ?? [];
  const valid = range && range[0] < range[1] && range[2] < range[3] &&
    (range[0] !== range[2] || range[1] !== range[3]) && range.every(time => times.includes(time));
  function select(selection: Range, i: number) {
    return <label>{[t("Start A"), t("End A"), t("Start B"), t("End B")][i]}{" "}
      <select value={selection[i]} disabled={busy} onChange={e => {
        const next: Range = [...selection];
        next[i] = Number(e.target.value);
        setRange(next);
        setSamples(undefined);
      }}>
        {times.map(at => <option key={at} value={at}>{formats().dates.format(at)}</option>)}
      </select>
    </label>;
  }
  const controls = active && <>
    {error && <small role="alert">{t("Performance history")}: {error}</small>}
    {history?.enabled === false && <small>{t("History is disabled.")}</small>}
    {history?.enabled && <div className="admin-controls performance-history">
      <button disabled={busy || !times.length} aria-pressed={!!range} onClick={() => {
        setSamples(undefined);
        setConfirm(false);
        setRange(range ? undefined : latest(times));
      }}>{t("Performance history")} ({times.length})</button>
      {!range && available && <small>{t("Captures on opening, manual refresh and once per minute while refreshing.")}</small>}
      {range && (confirm ? <>
        <span>{t("Clear performance history for this connection?")}</span>
        <button disabled={busy} onClick={() => void request({ kind: "clear" })}>{t("Confirm clear")}</button>
        <button disabled={busy} onClick={() => setConfirm(false)}>{t("Cancel")}</button>
      </> : <>
        {times.length >= 3 ? <>
          {[0, 1, 2, 3].map(i => <span key={i}>{select(range, i)}</span>)}
          <button disabled={busy || !valid} onClick={() => void request({ kind: "load", times: range })}>{t("Compare")}</button>
          {valid && <small>A · {formats().metric.format((range[1] - range[0]) / 1000)} s · B · {formats().metric.format((range[3] - range[2]) / 1000)} s</small>}
          {!valid && <small>{t("Choose distinct periods with each end after its start.")}</small>}
        </> : <small>{t("Comparing periods requires at least three captures.")}</small>}
        <button disabled={busy || !times.length} onClick={() => setConfirm(true)}>{t("Clear history")}</button>
      </>)}
    </div>}
  </>;
  return { controls, capture, samples, browsing: !!range, busy: active && busy };
}
