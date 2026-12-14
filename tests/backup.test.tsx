import { StrictMode } from "react";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import { BackupDialog } from "../src/BackupDialog";

vi.mock("@tauri-apps/api/core", () => ({
  isTauri: () => true,
  invoke: vi.fn(),
  Channel: class {},
}));

const props = {
  scope: { tabId: 2, connectionId: "db2" },
  target: { host: "localhost", database: "shop", user: "qa", port: 5432, tls: false },
  close: vi.fn(), refresh: vi.fn(), quick: false,
};

beforeEach(() => {
  HTMLDialogElement.prototype.showModal = function () { this.open = true; };
  HTMLDialogElement.prototype.close = function () { this.open = false; };
  vi.mocked(invoke).mockImplementation(async command => {
    if (command === "inspect_archive") return { id: "archive", file: "qa.backup", entries: [[7, "TABLE DATA public orders"]] };
    if (command === "completion_catalog") return {
      schemas: [{ oid: 1, name: "warehouse" }],
      relations: [{ oid: 2, schemaOid: 1, kind: "r", name: "orders" }],
    };
    return "qa.backup";
  });
});
afterEach(() => { cleanup(); vi.clearAllMocks(); });

test("quick backup starts once with complete defaults on the selected connection", async () => {
  render(<StrictMode><BackupDialog {...props} quick /></StrictMode>);
  await screen.findByText(/Operation completed/);
  expect(invoke).toHaveBeenCalledTimes(1);
  expect(invoke).toHaveBeenCalledWith("run_backup", expect.objectContaining({
    scope: props.scope, mode: "full", operation: { kind: "dump", compression: 6, tables: [], schemas: [] },
  }));
});

test("an empty filter cannot become a full dump and the schema is preserved", async () => {
  render(<BackupDialog {...props} />);
  fireEvent.change(screen.getByLabelText("All objects"), { target: { value: "tables" } });
  const submit = within(screen.getByRole("contentinfo")).getByRole("button") as HTMLButtonElement;
  expect(submit.disabled).toBe(true);
  fireEvent.click(await screen.findByLabelText("warehouse.orders"));
  fireEvent.change(screen.getByLabelText("Archive contents"), { target: { value: "data" } });
  fireEvent.change(screen.getByLabelText("Compression level"), { target: { value: "0" } });
  fireEvent.click(submit);
  await screen.findByText(/Operation completed/);
  expect(invoke).toHaveBeenCalledWith("run_backup", expect.objectContaining({
    mode: "data", operation: { kind: "dump", compression: 0, schemas: [], tables: [["warehouse", "orders"]] },
  }));
});

test("selective restore requires destination confirmation and sends only checked IDs", async () => {
  render(<BackupDialog {...props} />);
  fireEvent.click(screen.getByRole("button", { name: "Restore backup" }));
  fireEvent.click(screen.getByText("Choose .backup file"));
  await screen.findByText("qa.backup");
  fireEvent.change(screen.getByLabelText("All objects"), { target: { value: "entries" } });
  fireEvent.click(screen.getByLabelText("TABLE DATA public orders"));
  const submit = within(screen.getByRole("contentinfo")).getByRole("button") as HTMLButtonElement;
  expect(submit.disabled).toBe(true);
  fireEvent.change(screen.getByLabelText(/Type shop/), { target: { value: "shop" } });
  fireEvent.click(submit);
  await waitFor(() => expect(props.refresh).toHaveBeenCalledOnce());
  expect(invoke).toHaveBeenCalledWith("run_backup", expect.objectContaining({
    scope: props.scope, operation: { kind: "restore", archive: "archive", ids: [7], confirmation: "shop" },
  }));
  expect(invoke).toHaveBeenCalledWith("release_archive", { id: "archive" });
});
