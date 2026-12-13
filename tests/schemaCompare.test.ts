import { expect, it } from "vitest";
import { initialSelection, migration, type Change } from "../src/schemaCompare/plan";

function change(name: string, phase: number, requires: number[] = [], risk = 1): Change {
  return {
    kind: "view",
    name,
    parent: "",
    target: null,
    source: name,
    risk,
    requires,
    manual: false,
    steps: [[phase, name]],
    refs: [],
  };
}

it("orders a chain of views after its table and blocks incomplete selections", () => {
  const changes = [change("v2", 75, [1]), change("v1", 75, [2]), change("base", 30)];
  const result = { changes, prefix: "BEGIN;" };
  expect(migration(result, initialSelection(changes), "a\nb").sql).toBe(
    "-- Saci PostgreSQL · a b\n\nBEGIN;\n\nbase;\n\nv1;\n\nv2;\n\nCOMMIT;",
  );
  expect(migration(result, new Set([0, 1]), "test")).toEqual({ sql: "", missing: [2] });
});

it("never selects destructive changes or dependents of manual items by default", () => {
  const changes = [
    change("v2", 75, [1]),
    change("v1", 75, [2]),
    change("drop", 5, [], 3),
    { ...change("manual", 30), manual: true, steps: [] },
    change("dependent", 75, [3]),
    change("ok", 30),
  ];
  expect([...initialSelection(changes)]).toEqual([5]);
});

it("reports dependency cycles instead of emitting a partial script", () => {
  const changes = [change("a", 75, [1]), change("b", 75, [0])];
  expect(migration({ changes, prefix: "BEGIN;" }, new Set([0, 1]), "cycle").sql).toBe("");
});
