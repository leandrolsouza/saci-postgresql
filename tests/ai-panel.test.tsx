import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { invoke } from "@tauri-apps/api/core";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { Panel } from "../src/ai/Panel";
import { AiSettings, change, defaults, urls } from "../src/ai/settings";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(), isTauri: () => true, Channel: class {} }));

const provider = { kind: "Ollama" as const, id: "qa", name: "Test", url: urls.Ollama, model: "local" };
const props = {
  scope: { tabId: 4, connectionId: "scope" },
  name: "QA",
  connection: "db",
  session: "s",
  privateTab: false,
  save: vi.fn(),
  open: vi.fn(() => vi.fn()),
  settings: vi.fn(),
  close: vi.fn(),
  prepare: vi.fn(),
};
const prompt = "quantos clientes temos?";
const response = {
  answer: "Clientes\n\x60\x60\x60saci-query\nSELECT count(*) FROM public.clientes\n\x60\x60\x60",
};
const calls = (cmd: string) => vi.mocked(invoke).mock.calls.filter(([name]) => name === cmd);
function setup(auto: boolean, privateTab = false) {
  change({
    enabled: true,
    preferred: "qa",
    providers: [provider],
    connections: { db: { ...defaults, auto, metadata: false, history: true, record: true } },
  });
  const view = render(<Panel {...props} privateTab={privateTab} memory={new Map()} />);
  const send = (q: string) => {
    fireEvent.change(view.getByPlaceholderText("Ask Saci… @table"), { target: { value: q } });
    fireEvent.click(view.getByRole("button", { name: "Send" }));
  };
  return { view, send };
}
beforeEach(() => {
  vi.mocked(invoke)
    .mockReset()
    .mockImplementation(async (name, args) => {
      if (name === "ai_models")
        return (args as { provider: typeof provider }).provider.id === "qa" ? ["local", "other"] : ["second"];
      if (name === "ai_chat") return response;
      if (name === "ai_query") return { columns: ["count"], rows: [["1284"]], truncated: false };
      throw Error(name);
    });
});
afterEach(cleanup);

it("requires explicit execution by default, isolates the query and excludes results from follow-ups", async () => {
  const { view, send } = setup(false);
  expect(view.queryByRole("combobox", { name: "Mode" })).toBeNull();
  expect((view.getByRole("switch", { name: "Auto-run" }) as HTMLInputElement).checked).toBe(false);
  send(prompt);
  const run = await view.findByRole("button", { name: "Run" });
  expect(calls("ai_query")).toHaveLength(0);
  fireEvent.click(run);
  await view.findByText("Attach for analysis");
  expect(calls("ai_query")[0][1]).toMatchObject({
    request: { scope: props.scope, record: true, rows: 500, seconds: 30 },
  });
  send("E por estado?");
  await waitFor(() => expect(calls("ai_chat")).toHaveLength(2));
  const payload = calls("ai_chat")[1][1] as { prompt: string; localOnly: boolean };
  expect(payload.localOnly).toBe(true);
  expect(JSON.parse(payload.prompt).history[0].question).toBe(prompt);
  expect(payload.prompt).not.toContain("1284");
  expect(JSON.parse(payload.prompt).schema).toBeUndefined();
});

it("auto-runs only when enabled, keeps private SQL out of history and attaches results only on request", async () => {
  const { view, send } = setup(true, true);
  send(prompt);
  fireEvent.click(await view.findByText("Attach for analysis"));
  expect(calls("ai_query")[0][1]).toMatchObject({ request: { record: false } });
  send("analise");
  await waitFor(() => expect(calls("ai_chat")).toHaveLength(2));
  expect(JSON.parse((calls("ai_chat")[1][1] as { prompt: string }).prompt)).toMatchObject({
    reviewOnly: true,
    sample: { rows: [["1284"]] },
  });
  expect(calls("ai_query")).toHaveLength(1);
  expect(calls("ai_history")).toHaveLength(0);
});

it("keeps remote providers disabled on a new connection", () => {
  change({
    preferred: "qa",
    providers: [{ ...provider, url: urls.OpenAI, kind: "OpenAI" }],
    enabled: true,
    connections: {},
  });
  const view = render(<Panel {...props} scope={props.scope} memory={new Map()} />);
  expect(calls("ai_models")).toHaveLength(0);
  expect(view.getByText("Cloud access required")).toBeTruthy();
  expect(view.getByRole("button", { name: "Allow cloud" }).classList.contains("button-primary")).toBe(true);
  expect(calls("ai_chat")).toHaveLength(0);
});

it.each([
  "Gere um SQL para listar clientes",
  "Explique esta consulta",
  "Não execute, apenas mostre o código",
  "How do I count customers?",
])("keeps %s in review even if the provider asks to run", async (question) => {
  const { view, send } = setup(true);
  send(question);
  await view.findByRole("button", { name: "Run" });
  expect(calls("ai_query")).toHaveLength(0);
});

it("treats ordinary SQL blocks as examples even with auto-run enabled", async () => {
  const { view, send } = setup(false);
  fireEvent.click(view.getByRole("switch", { name: "Auto-run" }));
  vi.mocked(invoke).mockResolvedValueOnce({ answer: response.answer.replace("saci-query", "sql") });
  send(prompt);
  await view.findByRole("button", { name: "Run" });
  expect(calls("ai_query")).toHaveLength(0);
  send("E por estado?");
  await view.findByText("Attach for analysis");
  expect(calls("ai_query")).toHaveLength(1);
});

it("remembers the chat model per provider without changing its default", async () => {
  change({
    enabled: true,
    preferred: "qa",
    providers: [provider, { ...provider, id: "two", name: "Second", model: "second" }],
    connections: { db: { ...defaults, metadata: false } },
  });
  const view = render(<Panel {...props} memory={new Map()} />);
  const pick = (name: string, value: string) =>
    fireEvent.change(view.getByRole("combobox", { name }), { target: { value } });
  await view.findByRole("option", { name: "other" });
  pick("Model", "other");
  pick("Provider", "two");
  await view.findByRole("option", { name: "second" });
  expect(view.queryByRole("option", { name: "other" })).toBeNull();
  pick("Provider", "");
  await waitFor(() => expect(calls("ai_models")).toHaveLength(3));
  expect((view.getByLabelText("Model") as HTMLSelectElement).value).toBe("other");
  fireEvent.change(view.getByPlaceholderText("Ask Saci… @table"), { target: { value: prompt } });
  fireEvent.click(view.getByRole("button", { name: "Send" }));
  await view.findByRole("button", { name: "Run" });
  expect(calls("ai_chat")[0][1]).toMatchObject({ provider: { id: "qa", model: "other" } });
  expect(provider.model).toBe("local");
});

it("keeps the configured model available and retries a failed listing", async () => {
  vi.mocked(invoke).mockRejectedValueOnce(Error("offline"));
  const { view } = setup(false);
  await view.findByText(/Model list unavailable/);
  expect((view.getByLabelText("Model") as HTMLSelectElement).value).toBe("local");
  fireEvent.click(view.getByRole("button", { name: "Refresh models" }));
  await view.findByRole("option", { name: "other" });
});

it("isolates messages, attachments and exports by conversation and confirms deletion", async () => {
  const { view, send } = setup(true);
  const click = (name: string | RegExp) => fireEvent.click(view.getByRole("button", { name }));
  send(prompt);
  fireEvent.click(await view.findByText("Attach for analysis"));
  click("New conversation");
  expect(view.container.querySelector(".ai-question")).toBeNull();
  expect(view.queryByText(/Sending up to/)).toBeNull();
  send("Receita mensal");
  await view.findByText("Attach for analysis");
  const data = JSON.parse((calls("ai_chat")[1][1] as { prompt: string }).prompt);
  expect(data.history).toEqual([]);
  expect(data.sample).toBeUndefined();
  click("Recent conversations");
  click(/^quantos clientes/);
  expect(view.getByText(/Sending up to/)).toBeTruthy();
  click("More options");
  vi.mocked(invoke).mockResolvedValueOnce(true);
  click("Export report");
  const content = (calls("ai_export")[0][1] as { content: string }).content;
  expect(content).toContain(prompt);
  expect(content).not.toContain("Receita mensal");
  click("More options");
  click("Delete conversation");
  click("Confirm deletion");
  click("Recent conversations");
  expect(view.queryByText(prompt)).toBeNull();
  click(/^Receita mensal/);
  expect(view.container.querySelector(".ai-question")?.textContent).toBe("Receita mensal");
});

it("loads legacy encrypted turns as a single conversation and retains them when starting another", async () => {
  change({
    enabled: true,
    preferred: "qa",
    providers: [provider],
    connections: { db: { ...defaults, metadata: false, history: true } },
  });
  const turns = [{ id: "old", at: 1, question: "Antiga", model: "QA", sql: "", answer: "Resposta" }];
  vi.mocked(invoke).mockImplementation(async (name) => {
    if (name === "ai_models") return ["local"];
    if (name === "ai_history") return JSON.stringify({ connection: "db", turns });
    throw Error(name);
  });
  const view = render(<Panel {...props} profile="profile" memory={new Map()} />);
  await view.findByText("Resposta");
  fireEvent.click(view.getByRole("button", { name: "New conversation" }));
  expect(view.queryByText("Resposta")).toBeNull();
  const saved = JSON.parse((calls("ai_history").at(-1)?.[1] as { save: string }).save);
  expect(saved.turns).toEqual(turns);
  expect(saved.activeId).not.toBe("legacy");
  expect(saved.openIds).toEqual(["legacy", saved.activeId]);
  fireEvent.click(view.getByRole("button", { name: "Recent conversations" }));
  fireEvent.click(view.getByRole("button", { name: /^Antiga/ }));
  expect(view.getByText("Resposta")).toBeTruthy();
});

it("restores open tabs and reopens a closed conversation from encrypted history", async () => {
  change({
    enabled: true, preferred: "qa", providers: [provider],
    connections: { db: { ...defaults, metadata: false, history: true } },
  });
  const turns = ["First", "Second", "Third"].map((question, index) => ({
    id: String(index), conversationId: question, question, answer: "Reply " + index, at: index, model: "QA", sql: "",
  }));
  let stored = JSON.stringify({ connection: "db", activeId: "Second", openIds: ["First", "Second"], turns });
  vi.mocked(invoke).mockImplementation(async (name, args) => {
    if (name === "ai_models") return ["local"];
    if (name === "ai_history") {
      stored = (args as { save?: string }).save ?? stored;
      return stored;
    }
    throw Error(name);
  });
  const view = render(<Panel {...props} profile="profile" memory={new Map()} />);
  await view.findByText("Reply 1");
  expect(view.getAllByRole("tab")).toHaveLength(2);
  fireEvent.click(view.getByRole("button", { name: "Close chat · Second" }));
  expect(view.getByText("Reply 0")).toBeTruthy();
  expect(JSON.parse(stored).openIds).toEqual(["First"]);
  fireEvent.click(view.getByRole("button", { name: "Recent conversations" }));
  fireEvent.click(view.getByRole("button", { name: /^Third/ }));
  expect(view.getByText("Reply 2")).toBeTruthy();
  expect(JSON.parse(stored)).toMatchObject({ activeId: "Third", openIds: ["First", "Third"], turns });
});

it("formats Markdown answers without activating remote resources or HTML", async () => {
  const { view, send } = setup(false);
  vi.mocked(invoke).mockResolvedValueOnce({
    answer:
      "**Total** `42` ![remote](https://example.com/1) [link](https://example.com) <img src='https://example.com/x'>",
  });
  send(prompt);
  expect((await view.findByText("Total")).tagName).toBe("STRONG");
  expect(view.getByText("42").tagName).toBe("CODE");
  expect(view.container.querySelector(".ai-answer :is(img,a,iframe)")).toBeNull();
});

it("configures Bedrock by region and keeps the API key out of local settings", async () => {
  change({ providers: [], preferred: "", enabled: false, connections: {} });
  const view = render(<AiSettings />);
  const fill = (label: string, value: string) =>
    fireEvent.change(view.getByLabelText(label), { target: { value } });
  fill("API", "Amazon Bedrock");
  fill("AWS region", "sa-east-1");
  fireEvent.click(view.getByText("Test & list models"));
  expect(await view.findByText("Enter a Bedrock API key.")).toBeTruthy();
  expect(calls("ai_models")).toHaveLength(0);
  fill("Bedrock API key", "dummy-only-for-qa");
  vi.mocked(invoke).mockResolvedValueOnce(["demo.model:0"]);
  fireEvent.click(view.getByText("Test & list models"));
  await view.findByText("Connected · Models 1");
  const config = { kind: "Amazon Bedrock", url: "https://bedrock-runtime.sa-east-1.amazonaws.com" };
  expect(calls("ai_models")[0][1]).toMatchObject({ provider: config, key: "dummy-only-for-qa" });
  fill("Model", "amazon.nova-2-5-sonic");
  fireEvent.click(view.getByText("Save provider"));
  await view.findByText("Nova Sonic uses bidirectional audio. Choose a text model compatible with Converse.");
  expect(calls("ai_key")).toHaveLength(0);
  fill("Model", "demo.model:0");
  vi.mocked(invoke).mockResolvedValueOnce(null);
  fireEvent.click(view.getByText("Save provider"));
  await view.findByText("Provider saved");
  expect(calls("ai_key")[0][1]).toMatchObject({
    provider: { ...config, model: "demo.model:0" },
    key: "dummy-only-for-qa",
  });
  expect(localStorage.getItem("saci.ai.v1")).not.toContain("dummy-only-for-qa");
});

it("authorizes only the active connection after saving a cloud provider", async () => {
  const other = { ...defaults, schema: "audit" };
  const active = { ...defaults, metadata: false };
  change({ providers: [provider], preferred: provider.id, enabled: true, connections: { db: active, other } });
  const view = render(<AiSettings connection={{ key: "db", name: "QA" }} />);
  const saved = () => JSON.parse(localStorage.getItem("saci.ai.v1") ?? "{}");
  expect(view.queryByRole("checkbox", { name: "Allow cloud for QA" })).toBeNull();

  fireEvent.change(view.getByLabelText("Edit provider"), { target: { value: "" } });
  fireEvent.change(view.getByLabelText("API"), { target: { value: "OpenAI" } });
  fireEvent.change(view.getByLabelText("API key"), { target: { value: "synthetic-key" } });
  const consent = view.getByRole("checkbox", { name: "Allow cloud for QA" }) as HTMLInputElement;
  expect(consent.checked).toBe(false);
  fireEvent.click(consent);
  fireEvent.click(view.getByRole("button", { name: "Test & list models" }));
  await view.findByText("Connected · Models 1");
  expect(saved().connections).toEqual({ db: active, other });

  vi.mocked(invoke).mockRejectedValueOnce("Could not store key");
  const save = view.getByRole("button", { name: "Save and allow cloud" });
  fireEvent.click(save);
  await view.findByText("Could not store key");
  expect(saved().connections).toEqual({ db: active, other });

  vi.mocked(invoke).mockResolvedValueOnce(null);
  fireEvent.click(save);
  await view.findByText("Provider saved");
  expect(view.getByText("Cloud access enabled for QA")).toBeTruthy();
  const cloud = saved().providers.find((p: { kind: string }) => p.kind === "OpenAI");
  expect(saved().connections).toEqual({ db: { ...active, access: "any", provider: cloud.id }, other });
  expect(saved().preferred).toBe(provider.id);
});
