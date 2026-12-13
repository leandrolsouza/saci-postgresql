import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import { webcrypto } from "node:crypto";
import { SchemaCompare } from "../src/schemaCompare/SchemaCompare";
import { SavedComparisons } from "../src/schemaCompare/SavedComparisons";
import { Analysis, permitted } from "../src/schemaCompare/Analysis";
import { defaults, change } from "../src/ai/settings";

vi.mock("@tauri-apps/api/core", () => ({ isTauri: () => true, invoke: vi.fn(), Channel: class {} }));
HTMLDialogElement.prototype.showModal ??= function () {
  this.open = true;
};
afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});
const sources = ["dev", "qa"].map((key, tabId) => ({
  key: "direct:private-endpoint-" + key,
  label: key,
  environment: "",
  scope: { connectionId: key, tabId },
}));
const left = { id: "dev", schema: "sales" };
const right = { id: "qa", schema: "public" };
const diff = {
  kind: "table",
  name: "orders",
  source: "CREATE TABLE orders (id int)",
  target: null,
  parent: "",
  refs: [],
  manual: false,
  risk: 0,
  steps: [[30, "CREATE TABLE orders (id int)"] as [number, string]],
  requires: [],
};
const provider = {
  id: "local",
  kind: "Ollama" as const,
  name: "Ollama",
  url: "http://127.0.0.1:11434/v1",
  model: "mock",
};

it("compares files without connections, never authorizing direct execution", async () => {
  const data = { schema: "sales", version: 1, objects: [] };
  vi.mocked(invoke).mockImplementation(async (command) => {
    if (command === "open_schema_snapshot") return ["sales.sacischema", data];
    if (command === "compare_schemas") return { revision: "", prefix: "BEGIN;", changes: [diff] };
    throw Error(command);
  });
  const ui = render(<SchemaCompare initial={{ id: "", schema: "" }} sources={[]} open={vi.fn()} />);
  const button = (name: string) => ui.getByRole("button", { name }) as HTMLButtonElement;
  for (const side of ["Source", "Destination"]) {
    fireEvent.click(button("Open snapshot · " + side));
    await waitFor(() => expect(button("Open snapshot · " + side).disabled).toBe(false));
  }
  fireEvent.click(button("Compare"));
  await ui.findByText("Export SQL");
  expect(invoke).toHaveBeenCalledWith(
    "compare_schemas",
    expect.objectContaining({ source: { snapshot: data }, target: { snapshot: data } }),
  );
  expect(button("Export SQL").disabled).toBe(false);
  expect(button("Synchronize").disabled).toBe(true);
  expect(button("Open in SQL editor").disabled).toBe(true);
});

it("restores directions and options on new sessions without storing connection details", async () => {
  vi.stubGlobal("crypto", webcrypto);
  const config = { left, right, ignoreIndexes: true, ignoreConstraints: false };
  const load = vi.fn();
  const ui = render(<SavedComparisons sources={sources} disabled={false} config={config} load={load} />);
  fireEvent.click(ui.getByText("Save comparison"));
  fireEvent.change(ui.getByLabelText("Comparison name"), { target: { value: "Daily" } });
  fireEvent.click(ui.getByText("Save comparison"));
  await ui.findByText("Daily");
  expect(localStorage.getItem("saci.schemaComparisons.v1")).not.toContain("private-endpoint");
  ui.unmount();
  const restored = render(
    <SavedComparisons
      sources={sources.map((s) => ({
        ...s,
        scope: { ...s.scope, connectionId: s.scope.connectionId + "2" },
      }))}
      config={config}
      load={load}
      disabled={false}
    />,
  );
  fireEvent.change(restored.getByLabelText("Saved comparisons"), { target: { value: "Daily" } });
  await waitFor(() =>
    expect(load).toHaveBeenCalledWith({
      ...config,
      left: { ...left, id: "dev2" },
      right: { ...right, id: "qa2" },
    }),
  );
  fireEvent.click(restored.getByLabelText("Delete comparison"));
  fireEvent.click(restored.getByText("Delete comparison"));
  await waitFor(() => expect(restored.queryByText("Daily")).toBeNull());
});

it("checks both connection policies before sending metadata", () => {
  expect(permitted({ ...defaults, access: "off" }, left, [diff])).toBe(false);
  expect(permitted({ ...defaults, metadata: false }, left, [diff])).toBe(false);
  expect(permitted({ ...defaults, schema: "other" }, left, [diff])).toBe(false);
  expect(permitted({ ...defaults, tables: ["sales.other"] }, left, [diff])).toBe(false);
  change({
    enabled: true,
    preferred: "local",
    providers: [{ ...provider, url: "https://example.org" }],
    connections: { dev: { ...defaults, access: "any" } },
  });
  const ui = render(
    <Analysis left={left} right={right} keys={["dev", "qa"]} changes={[diff]} close={vi.fn()} />,
  );
  expect((ui.getByText("Send for analysis") as HTMLButtonElement).disabled).toBe(true);
  expect(invoke).not.toHaveBeenCalled();
});

it("only sends reviewed metadata on demand and never runs generated SQL", async () => {
  change({ enabled: true, preferred: "local", providers: [provider], connections: {} });
  vi.mocked(invoke).mockResolvedValue({ answer: "SELECT 1" });
  const ui = render(
    <Analysis left={left} right={right} keys={["dev", "qa"]} changes={[diff]} close={vi.fn()} />,
  );
  expect(invoke).not.toHaveBeenCalled();
  fireEvent.click(ui.getByText("Send for analysis"));
  await ui.findByText("SELECT 1");
  expect(invoke).toHaveBeenCalledTimes(1);
  expect(invoke).toHaveBeenCalledWith(
    "ai_chat",
    expect.objectContaining({ localOnly: true, prompt: expect.stringContaining('"reviewOnly": true') }),
  );
});
