import { expect, it, vi, beforeEach } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import { metadata, rank, splitReply } from "../src/ai/context";
import { csv, metrics, report } from "../src/ai/Report";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(), isTauri: () => false }));
beforeEach(() => vi.mocked(invoke).mockReset());

it("accepts a single fenced query, never a partial stream or competing alternatives", () => {
  const code = "\x60\x60\x60sql\r\nSELECT count(*) FROM public.clientes;\r\n\x60\x60\x60";
  expect(splitReply("Contagem\n" + code).sql).toBe("SELECT count(*) FROM public.clientes;");
  expect(splitReply(code.slice(0, -1)).sql).toBe("");
  expect(splitReply(code + "\n" + code).sql).toBe("");
  expect(splitReply("select 1").sql).toBe("");
});

it("prioritizes mentions and includes only relationships inside the metadata scope", async () => {
  const tables = Array.from({ length: 13 }, (_, oid) => ({ oid, name: "item" + oid, schema: "public" }));
  expect(rank(tables, "@public.item12")[0].oid).toBe(12);
  const load = metadata({ tabId: 1, connectionId: "test" });
  vi.mocked(invoke).mockImplementation(async (name) => {
    return name === "list_columns"
      ? [{ name: "id", dataType: "int" }]
      : [
          { fromOid: 12, toOid: 10, fromColumns: ["id"], toColumns: ["id"] },
          { fromOid: 12, toOid: 99 },
        ];
  });
  const result = await load(tables, "@public.item12");
  expect(result[0].foreignKeys).toEqual([[["id"], "public.item10", ["id"]]]);
  await load(tables, "@public.item12");
  expect(vi.mocked(invoke).mock.calls.filter(([name]) => name === "list_columns")).toHaveLength(9);
});

it("compares periods in result order and preserves exact values and nulls in exports", () => {
  const grid = {
    columns: ["period", "count", "note"],
    rows: [
      ["Feb", "50", null],
      ["Mar", "60", ""],
    ],
    truncated: true,
  };
  expect(metrics(grid)).toMatchObject([{ first: 50, last: 60, delta: 20 }]);
  expect(csv(grid)).toContain('"Feb","50",\r\n"Mar","60",""');
  expect(
    report([{ question: "Compare", id: "x", at: 1, model: "test", sql: "select 1", answer: "example", grid }]),
  ).toContain(csv(grid));
  expect(
    metrics({
      ...grid,
      rows: [
        ["Feb", "0", null],
        ["Mar", "60", ""],
      ],
    })[0].delta,
  ).toBeNull();
});
