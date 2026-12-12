import { expect, it } from "vitest";
import { chains, type SessionRow } from "../src/Admin";
import { templates } from "../src/TableActions";
import { insights } from "../src/PlanViewer";

const session = (pid: number, ...blockers: number[]) => ({ pid, blockers }) as SessionRow;
it("traces branching locks, cycles, hidden PIDs and prepared transactions", () => {
  const rows = [session(1, 2, 3, 2), session(2, 1, 0), session(3, 42)];
  expect(chains(rows[0], rows)).toEqual([
    [1, 2, 1],
    [1, 2, 0],
    [1, 3, 42],
  ]);
});
it("caps the work even for highly connected chains", () => {
  const rows = Array.from({ length: 16 }, (_, i) => session(i, i + 1, i + 2, i + 3));
  expect(chains(rows[0], rows)).toHaveLength(100);
});
it("quotes generated SQL and never generates an unrestricted update", () => {
  const ddl = 'CREATE TABLE "odd" ("a" int)';
  const sql = templates({
    name: 'o"dd',
    schema: "my schema",
    kind: "r",
    columns: [{ number: 1, name: 'a"b', dataType: "int", notNull: false }],
    constraints: [],
    indexes: [],
    ddl,
  });
  expect(sql.SELECT).toBe('SELECT "a""b" FROM "my schema"."o""dd";');
  expect(sql.UPDATE).toContain("WHERE FALSE;");
  expect(sql.INSERT).toContain("VALUES ($1)");
  expect(sql.DDL).toBe(ddl);
});
it("accounts for loops in elapsed time but compares row counts per loop", () => {
  const root = { "Node Type": "Nested Loop", "Total Cost": 20, "Actual Total Time": 10 };
  const child = {
    "Node Type": "Index Scan",
    "Total Cost": 11,
    "Actual Total Time": 2,
    "Plan Rows": 20,
    "Actual Rows": 5,
    "Actual Loops": 3,
    "Shared Read Blocks": 23,
  };
  expect(insights(child, root)).toMatchObject({ percent: 60, delta: -15, hot: true, reads: 23 });
  expect(insights({ ...child, "Actual Loops": 0 }, root).delta).toBeUndefined();
  expect(insights(root, { "Node Type": "Sort" }).percent).toBeUndefined();
});
