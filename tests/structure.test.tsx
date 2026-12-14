import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { invoke } from "@tauri-apps/api/core";
import { afterEach, expect, it, vi } from "vitest";
import { changes, newObject, type Structure } from "../src/structure";
import { StructureEditor } from "../src/StructureEditor";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(), isTauri: () => true }));
afterEach(cleanup);
afterEach(() => vi.clearAllMocks());
HTMLDialogElement.prototype.showModal ??= function () {
  this.open = true;
};

const table: Structure = {
  database: "dev",
  schema: 'a"b',
  name: "order",
  comment: "old",
  columns: [{ number: 1, name: "id", type: "integer", required: true, default: "1", comment: "", generated: false }],
  constraints: [],
  indexes: [],
  triggers: [],
};

it("uses the final column names in ordered keys, indexes and comments", () => {
  const draft = {
    ...table,
    comment: "",
    columns: [
      { ...table.columns[0], name: "key", type: "bigint", default: "", comment: "O'Brien" },
      { ...table.columns[0], number: -1, name: "new" },
    ],
  };
  const key = {
    ...newObject("constraints", "public"),
    kind: "FOREIGN KEY",
    target: "other",
    name: "fk",
    columns: [-1, 1],
    references: { "-1": "b", 1: "a" },
  };
  const idx = { ...newObject("indexes", "public"), name: "ix", columns: [1], unique: true };
  const trigger = { ...newObject("triggers", "public"), name: "audit", target: "log" };
  const sql = changes(table, draft, [key, idx, trigger]);
  expect(sql).toEqual([
    'ALTER TABLE "a""b"."order" RENAME COLUMN "id" TO "key"',
    'ALTER TABLE "a""b"."order" ALTER COLUMN "key" DROP DEFAULT',
    'ALTER TABLE "a""b"."order" ALTER COLUMN "key" TYPE bigint',
    `COMMENT ON COLUMN "a""b"."order"."key" IS 'O''Brien'`,
    'ALTER TABLE "a""b"."order" ADD COLUMN "new" integer DEFAULT 1 NOT NULL',
    'COMMENT ON TABLE "a""b"."order" IS NULL',
    'CREATE UNIQUE INDEX "ix" ON "a""b"."order" ("key")',
    'CREATE TRIGGER "audit" BEFORE INSERT ON "a""b"."order" FOR EACH ROW EXECUTE FUNCTION "public"."log"()',
    'ALTER TABLE "a""b"."order" ADD CONSTRAINT "fk" FOREIGN KEY ("new", "key") REFERENCES "public"."other" ("b", "a") ON DELETE NO ACTION',
  ]);
  expect(changes(table, table, [])).toEqual([]);
  expect(() => changes(table, table, [key])).toThrow();
});

it("opens all types with a value present and allows a custom type after picking one", async () => {
  vi.mocked(invoke).mockResolvedValueOnce({ table });
  const ui = render(<StructureEditor oid={42} scope={{ tabId: 2, connectionId: "dev" }} close={vi.fn()} />);
  const field = await ui.findByRole("combobox", { name: "Type" });
  fireEvent.click(field);
  fireEvent.click(ui.getByRole("option", { name: "text" }));
  expect(ui.getByDisplayValue("text")).toBe(field);
  expect(ui.queryByRole("listbox")).toBeNull();
  fireEvent.click(field);
  fireEvent.change(field, { target: { value: "int" } });
  expect(ui.queryByRole("option", { name: "text" })).toBeNull();
  fireEvent.keyDown(field, { key: "ArrowDown" });
  fireEvent.keyDown(field, { key: "Enter" });
  expect(ui.getByDisplayValue("smallint")).toBe(field);
  fireEvent.click(field);
  fireEvent.keyDown(field, { key: "Escape" });
  expect(ui.queryByRole("listbox")).toBeNull();
  fireEvent.change(field, { target: { value: "numeric(12,2)" } });
  fireEvent.click(ui.getByText("Review changes"));
  expect(ui.getByText(/ALTER COLUMN "id" TYPE numeric\(12,2\)/)).toBeTruthy();
});

it("focuses the appended row and keeps edits when switching sections and undoing removal", async () => {
  vi.mocked(invoke).mockResolvedValueOnce({ table });
  const ui = render(<StructureEditor oid={42} scope={{ tabId: 2, connectionId: "dev" }} close={vi.fn()} />);
  fireEvent.click(await ui.findByText("Add column"));
  const name = ui.getAllByLabelText("Name")[1];
  expect(document.activeElement).toBe(name);
  fireEvent.change(name, { target: { value: "notes" } });
  fireEvent.click(ui.getAllByRole("button", { name: "Remove object" })[0]);
  fireEvent.click(ui.getByLabelText("Undo"));
  fireEvent.click(ui.getByRole("button", { name: "Indexes" }));
  fireEvent.click(ui.getByRole("button", { name: "Columns" }));
  expect(ui.getByDisplayValue("notes")).toBeTruthy();
  fireEvent.click(ui.getByText("Review changes"));
  expect(ui.getByText('ALTER TABLE "a""b"."order" ADD COLUMN "notes" text;')).toBeTruthy();
});

it("applies only the reviewed statements on the original connection after confirmation", async () => {
  vi.mocked(invoke).mockResolvedValueOnce({ table, requireName: true }).mockResolvedValueOnce("applied");
  const refresh = vi.fn();
  const scope = { tabId: 2, connectionId: "original" };
  const ui = render(<StructureEditor oid={42} scope={scope} close={vi.fn()} refresh={refresh} />);
  fireEvent.change(await ui.findByLabelText("Table comment"), { target: { value: "next" } });
  fireEvent.click(ui.getByText("Review changes"));
  const statement = `COMMENT ON TABLE "a""b"."order" IS 'next'`;
  expect(ui.getByText(statement + ";")).toBeTruthy();
  fireEvent.click(ui.getByText("Apply changes"));
  expect(invoke).toHaveBeenCalledTimes(1);
  fireEvent.click(ui.getByText("Back"));
  expect(ui.getByDisplayValue("next")).toBeTruthy();
  fireEvent.click(ui.getByText("Review changes"));
  fireEvent.change(ui.getByLabelText("Type dev to confirm."), { target: { value: "dev" } });
  fireEvent.click(ui.getByText("Apply changes"));
  await waitFor(() => expect(refresh).toHaveBeenCalledOnce());
  expect(invoke).toHaveBeenLastCalledWith("apply_table_structure", {
    scope,
    oid: 42,
    original: table,
    statements: [statement],
    confirmation: "dev",
  });
});
