import { test, expect } from "vitest";
import { positionOffset } from "../src/editorTools";
import { emptyFilter, filterHistory, type HistoryEntry } from "../src/QueryHistory";

test("server positions account for non-BMP characters and end of input", () => {
  const sql = "SELECT '💡', missing";
  expect(positionOffset(sql, 13)).toBe(sql.indexOf("missing"));
  expect(positionOffset(sql, Array.from(sql).length + 1)).toBe(sql.length);
});

test("history combines filters, then groups by connection and mode and keeps the slowest", () => {
  const make = (id: string, elapsedMs: number, profileId = "a"): HistoryEntry => ({
    id,
    elapsedMs,
    sql: "select version()",
    status: "error",
    mode: "query",
    recordedAt: new Date(2026, 11, 12, 12).getTime(),
    connection: {
      profileId,
      profileName: null,
      target: { host: "localhost", user: "u", port: 5432, database: "db", tls: true },
    },
  });
  const entries: HistoryEntry[] = [
    make("1", 50),
    make("2", 70),
    make("3", 10),
    make("4", 60, "b"),
    make("5", 500),
    { ...make("6", 75), status: "success" },
    { ...make("7", 80), recordedAt: 0 },
    { ...make("8", 55), sql: "select 1" },
  ];
  const { results, counts } = filterHistory(
    entries,
    {
      ...emptyFilter,
      from: "2026-12-12",
      until: "2026-12-12",
      min: "20",
      max: "100",
      slow: true,
      group: true,
      status: "error",
      search: "VERSION",
    },
    (e) => e.connection.profileId!,
  );
  expect(results.map((row) => row.id)).toEqual(["2", "4"]);
  expect(counts.get("2")).toBe(2);
  expect(entries[0].id).toBe("1");
});
