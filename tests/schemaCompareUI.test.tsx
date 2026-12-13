import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { invoke } from "@tauri-apps/api/core";
import { afterEach, expect, it, vi } from "vitest";
import { SchemaCompare } from "../src/schemaCompare/SchemaCompare";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(), isTauri: () => true, Channel: class {} }));
afterEach(cleanup);
// jsdom does not implement the native dialog API.
HTMLDialogElement.prototype.showModal ??= function () {
  this.open = true;
};

it("uses a confirmed rename for export and opens the destination editor without running it", async () => {
  const sources = ["dev", "qa"].map((key, tabId) => ({
    key,
    scope: { connectionId: key, tabId },
    label: key,
    environment: "",
  }));
  const open = vi.fn();
  const col = { kind: "column", parent: "order", manual: false, requires: [], refs: [] };
  vi.mocked(invoke).mockImplementation(async (command) => {
    if (command === "list_schemas") return [{ name: "public", oid: 1 }];
    if (command === "compare_schemas")
      return {
        prefix: "BEGIN;",
        changes: [
          { ...col, name: 'n"ew', source: '"n""ew" text', target: null, risk: 0, steps: [[35, "ADD"]] },
          { ...col, name: "old", source: null, target: '"old" text', risk: 3, steps: [[85, "DROP"]] },
        ],
      };
    if (command === "save_sql_file") return "migration.sql";
    throw Error(command);
  });
  const ui = render(
    <SchemaCompare sources={sources} initial={{ id: "dev", schema: "public" }} open={open} />,
  );
  const button = (name: string) => ui.getByRole("button", { name });
  await waitFor(() => expect(button("Compare").hasAttribute("disabled")).toBe(false));
  fireEvent.click(button("Compare"));
  const rename = await ui.findByRole("button", { name: /Use RENAME COLUMN/ });
  expect((ui.getByLabelText("order.old") as HTMLInputElement).checked).toBe(false);
  fireEvent.click(rename);
  fireEvent.click(button("Export SQL"));
  await ui.findByText("migration.sql");
  fireEvent.click(button("Open in SQL editor"));
  const sql = open.mock.calls[0][1];
  expect(sql).toContain('ALTER TABLE "public"."order" RENAME COLUMN "old" TO "n""ew";');
  expect(sql).not.toContain("DROP");
  expect(open).toHaveBeenCalledWith("qa", sql, "dev");
  expect(invoke).toHaveBeenCalledWith("save_sql_file", { sql });
  fireEvent.click(button("Undo rename"));
  expect(ui.getByLabelText("order.old")).toBeTruthy();
  fireEvent.click(button("Swap sides"));
  expect((ui.getByLabelText("Source") as HTMLSelectElement).value).toBe("qa");
  expect(ui.queryByText("Export SQL")).toBeNull();
});

it.each(["commit", "rollback", "verification failed", "read only"])("synchronization · %s", async (mode) => {
  const sources = ["dev", "qa"].map((key, tabId) => ({
    key,
    scope: { connectionId: key, tabId },
    label: key,
    environment: "",
    database: key,
    readOnly: mode === "read only",
  }));
  const commit = vi.fn();
  const running = vi.fn();
  let comparisons = 0;
  let finish!: () => void;
  const pending = new Promise<void>((resolve) => {
    finish = resolve;
  });
  let request: unknown;
  vi.mocked(invoke).mockImplementation(async (command, args) => {
    if (command === "list_schemas") return [{ oid: 1, name: "public" }];
    if (command === "compare_schemas") {
      comparisons++;
      if (comparisons > 1 && mode === "verification failed") throw Error("offline");
      return {
        revision: "snapshot",
        prefix: "BEGIN;",
        changes:
          comparisons === 1
            ? [
                {
                  kind: "table",
                  parent: "",
                  name: "orders",
                  source: null,
                  target: "orders",
                  manual: false,
                  requires: [],
                  refs: [],
                  risk: 3,
                  steps: [[90, "DROP TABLE orders"]],
                },
              ]
            : [],
      };
    }
    if (command === "synchronize_schema") {
      request = args;
      await pending;
      if (mode === "rollback") throw Error("Transaction rolled back.");
      return;
    }
    throw Error(command);
  });
  const ui = render(
    <SchemaCompare
      sources={sources}
      initial={{ id: "dev", schema: "public" }}
      open={vi.fn()}
      onRunning={running}
      onCommit={commit}
    />,
  );
  const button = (name: string) => ui.getByRole("button", { name }) as HTMLButtonElement;
  await waitFor(() => expect(button("Compare").disabled).toBe(false));
  fireEvent.click(button("Compare"));
  fireEvent.click(await ui.findByLabelText("orders"));
  if (mode === "read only") {
    expect(button("Synchronize").disabled).toBe(true);
    return;
  }
  fireEvent.click(button("Synchronize"));
  expect(ui.getByText(/Data may be lost/)).toBeTruthy();
  fireEvent.click(button("Cancel"));
  expect(request).toBeUndefined();
  fireEvent.click(button("Synchronize"));
  const input = ui.getByLabelText(/Type the database name/);
  fireEvent.change(input, { target: { value: "dev" } });
  expect(button("Apply changes").disabled).toBe(true);
  fireEvent.change(input, { target: { value: "qa" } });
  fireEvent.click(button("Apply changes"));
  expect(request).toMatchObject({
    target: { scope: sources[1].scope },
    request: { database: "qa", ordered: [0], preview: ["DROP TABLE orders"], revision: "snapshot" },
  });
  expect(running).toHaveBeenCalledWith(true);
  expect(ui.getByRole("progressbar")).toBeTruthy();
  finish();
  await waitFor(() => expect(running).toHaveBeenLastCalledWith(false));
  if (mode === "rollback") {
    expect(ui.getByText(/Transaction rolled back/)).toBeTruthy();
    expect(commit).not.toHaveBeenCalled();
    expect(comparisons).toBe(1);
  } else {
    expect(commit).toHaveBeenCalledWith("qa");
    expect(comparisons).toBe(2);
    expect(ui.getByText(mode === "commit" ? /Remaining differences: 0/ : /verification failed/)).toBeTruthy();
  }
});
