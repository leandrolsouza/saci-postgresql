import { expect, test, vi } from "vitest";
import { EditorState } from "@codemirror/state";
import { PostgreSQL } from "@codemirror/lang-sql";
import { CompletionContext } from "@codemirror/autocomplete";
import { createSqlCompletion } from "../src/sqlCompletion";

vi.mock("@tauri-apps/api/core", () => ({
  invoke: async (command: string) => {
    if (command === "completion_catalog") return {
      schemas: [{ oid: 1, name: "Sales" }],
      relations: [{ schemaOid: 1, oid: 2, name: "orders", kind: "r" }, { schemaOid: 1, oid: 3, name: "items", kind: "r" }],
      searchPath: ["Sales"], quotedKeywords: [],
    };
    if (command === "list_columns") return [{ name: "Order ID", number: 1, dataType: "int" }];
    if (command === "relation_foreign_keys") return [{
      name: "fk", fromOid: 2, toOid: 3, fromColumns: ["id", "tenant"], toColumns: ["order_id", "tenant"],
    }];
    throw Error(command);
  },
}));

async function suggest(doc: string) {
  const state = EditorState.create({ doc, extensions: [PostgreSQL.extension] });
  const source = createSqlCompletion({ tabId: 1, connectionId: "test" });
  const result = await source(new CompletionContext(state, doc.length, true));
  return result?.options.map(option => option.apply);
}
test("quotes columns through aliases in a named schema", async () => {
  expect(await suggest('SELECT * FROM "Sales".orders o WHERE o.')).toContain('"Order ID"');
});
test("composite foreign key with two aliases", async () => {
  expect(await suggest("SELECT * FROM orders o JOIN items i ON ")).toContain("o.id = i.order_id AND o.tenant = i.tenant");
});
