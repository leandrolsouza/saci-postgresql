import { test, expect } from "@playwright/test";

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    const target = { host: "localhost", port: 5432, database: "qa", user: "qa", tls: true };
    localStorage.setItem(
      "saci.ai.v1",
      JSON.stringify({
        enabled: true,
        preferred: "qa",
        providers: [
          { id: "qa", kind: "Ollama", name: "QA", model: "test", url: "http://localhost:11434/v1" },
          { id: "cloud", kind: "OpenAI", name: "Cloud", model: "test", url: "https://api.openai.com/v1" },
        ],
      }),
    );
    Object.assign(window, {
      isTauri: true,
      __TAURI_INTERNALS__: {
        metadata: { currentWindow: { label: "main" } },
        transformCallback: () => 1,
        invoke: async (command: string, args: any) => {
          switch (command) {
            case "plugin:window|is_decorated":
              return true;
            case "list_profiles":
              return [
                { id: "demo", name: "Demo", target },
                { id: "dev", name: "Development", target: { ...target, database: "dev" } },
                { id: "stage", name: "Staging", target: { ...target, database: "stage" } },
              ];
            case "connect_profile":
              if (args.profileId !== "demo") return { id: args.profileId, target: { ...target, database: args.profileId } };
              return { id: "session", target };
            case "connect_query_tab":
              return { id: "session", target };
            case "completion_catalog":
              return { schemas: [], relations: [] };
            case "list_schemas":
            case "inspect_sql":
              return [];
            case "session_status":
              return "idle";
            case "ai_models":
              if (args.provider.id === "cloud") sessionStorage.setItem("cloud", "requested");
              return ["test", "test-2"];
            case "ai_chat": {
              const q = JSON.parse(args.prompt).question;
              const title = q === "Total" ? "Clientes" : q;
              const tag = q.startsWith("Por") ? "saci-followup" : "saci-query";
              return {
                answer:
                  "\x60\x60\x60" +
                  tag +
                  "\n-- " +
                  title +
                  "\nSELECT " +
                  (q === "Total" ? "count(*)" : "estado, count(*)") +
                  " FROM public.clientes\n\x60\x60\x60",
              };
            }
            case "ai_query": {
              sessionStorage.setItem("calls", String(Number(sessionStorage.getItem("calls")) + 1));
              return args.request.sql.includes("estado")
                ? {
                    columns: ["estado", "total"],
                    rows: [
                      ["SP", "2"],
                      ["RJ", "1"],
                    ],
                    truncated: false,
                  }
                : { columns: ["total"], rows: [["3"]], truncated: false };
            }
            case "execute_sql":
              sessionStorage.setItem("manual", "true");
              return {
                transaction: "idle",
                elapsedMs: 4,
                statements: [
                  {
                    columns: ["region", "n"],
                    rows: [
                      ["A", "42"],
                      ["B", "17"],
                    ],
                    rowCount: 2,
                    truncated: false,
                  },
                ],
              };
          }
          return null;
        },
      },
    });
  });
  await page.goto("/");
  await page.locator("#active-connection").selectOption("profile:demo");
});

test("Explorer keeps profiles in one group and preserves stars across disconnects", async ({ page }) => {
  const sidebar = page.locator(".sidebar");
  const saved = sidebar.locator(".saved-connections");
  const connected = sidebar.locator(".explorer-connection");
  const star = sidebar.getByRole("button", { name: "Favorite · Staging", exact: true });
  await expect(connected.locator("strong")).toHaveText(["Demo"]);
  await expect(saved).not.toHaveAttribute("open");
  await saved.locator("summary").click();
  await expect(saved.locator(".saved-connection span")).toHaveText(["Development", "Staging"]);
  await saved.getByRole("button", { name: "Staging", exact: true }).click();
  await expect(connected.locator("strong")).toHaveText(["Demo", "Staging"]);
  await expect(saved.locator(".saved-connection span")).toHaveText(["Development"]);
  await star.focus();
  await star.press("Space");
  await expect(connected.locator("strong")).toHaveText(["Staging", "Demo"]);
  await connected.first().getByRole("button", { name: "Connection options" }).click();
  await sidebar.getByRole("button", { name: "Disconnect", exact: true }).click();
  await expect(connected.locator("strong")).toHaveText(["Demo"]);
  await expect(saved.locator(".saved-connection span")).toHaveText(["Staging", "Development"]);
  await expect(star).toHaveAttribute("aria-pressed", "true");
  await star.click();
  await expect(star).toHaveAttribute("aria-pressed", "false");
  await expect(saved.locator(".saved-connection span")).toHaveText(["Staging", "Development"]);
  await saved.getByRole("button", { name: "Development", exact: true }).click();
  await saved.getByRole("button", { name: "Staging", exact: true }).click();
  await expect(saved).toHaveCount(0);
});

test("AI opens a protected result in the editor, reuses only untouched follow-ups and restores snapshots", async ({
  page,
}) => {
  await page.getByRole("button", { name: "Saci AI", exact: true }).click();
  const panel = page.locator(".ai-panel");
  const send = async (q: string) => {
    await panel.locator(".ai-compose textarea").fill(q);
    await panel.getByRole("button", { name: "Send" }).click();
  };
  const tabs = page.locator(".query-tab-label");
  const editor = page.locator(".query-panel:visible .cm-content");
  const original = await editor.innerText();
  await send("Total");
  await expect(tabs).toHaveCount(1);
  await panel.getByRole("button", { name: "Run", exact: true }).click();
  await expect(tabs).toHaveCount(2);
  await expect(editor).toContainText("count(*)");
  await expect(page.locator(".result-cell")).toHaveText("3");
  await expect(panel.getByText("3", { exact: true })).toHaveCount(0);
  await expect(panel.locator(".ai-summary")).toHaveCount(0);
  await expect(panel.locator("table")).toHaveCount(0);
  await panel.getByRole("switch", { name: "Auto-run" }).check();
  await send("Por estado");
  await expect(page.locator(".result-cell")).toHaveText(["SP", "2", "RJ", "1"]);
  await expect(tabs).toHaveCount(2);
  await page.getByRole("button", { name: "Chart", exact: true }).click();
  await expect(page.locator(".result-content .ai-bars")).toContainText("SP");
  await page.getByRole("button", { name: "Results", exact: true }).click();
  await editor.press("Control+End");
  await page.keyboard.insertText(" -- manual");
  await send("Por cidade");
  await expect(tabs).toHaveCount(3);
  await send("Receita");
  await expect(tabs).toHaveCount(4);
  await tabs.nth(1).click();
  await expect(editor).toContainText("-- manual");
  await tabs.first().click();
  await expect(editor).toHaveText(original, { useInnerText: true });
  await panel.getByRole("button", { name: "View query" }).first().click();
  await expect(page.locator(".result-cell")).toHaveText("3");
  expect(await page.evaluate(() => [sessionStorage.getItem("calls"), sessionStorage.getItem("manual")])).toEqual([
    "4",
    null,
  ]);
  await page.getByRole("button", { name: /Close Clientes/ }).click();
  await panel.getByRole("button", { name: "Run again" }).first().click();
  await expect(page.locator(".result-cell")).toHaveText("3");
});

test("results keep search and grid actions accessible with the AI panel open", async ({ page }) => {
  await page.setViewportSize({ width: 1600, height: 900 });
  await page.locator(".cm-content").press("Control+Enter");
  await page.getByRole("button", { name: "Saci AI", exact: true }).click();
  const output = page.locator(".query-results:visible");
  const header = output.locator(".panel-header");
  const action = (name: string) => header.getByRole("button", { name, exact: true });
  await header.getByRole("searchbox").fill("42");
  await expect(output.locator(".result-cell")).toHaveText(["A", "42"]);
  await expect(output.locator(".query-summary")).toContainText("1/2");
  await output.locator(".result-cell").first().click();
  await expect(action("Copy selection")).toBeVisible();
  await expect(output.getByRole("dialog")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(output.getByRole("dialog")).toBeHidden();
  await page.keyboard.press("Escape");
  await expect(action("Copy grid")).toBeVisible();
  await action("Copy format").click();
  await expect(page.getByRole("menuitem", { name: "JSON", exact: true })).toBeVisible();
  await page.keyboard.press("Escape");
  await action("Columns").click();
  await page.getByRole("menuitem", { name: "Fit columns" }).click();
  await output.evaluate(el => el.style.maxWidth = "400px");
  await expect(action("More")).toBeVisible();
  expect(await header.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
  await action("More").click();
  await page.getByRole("menuitem", { name: "Column settings" }).click();
  const settings = output.getByRole("dialog", { name: "Columns" });
  await settings.getByRole("spinbutton", { name: "Freeze first columns" }).fill("1");
  await settings.getByRole("searchbox").fill("reg");
  await expect(settings.getByRole("checkbox")).toHaveCount(1);
  await settings.getByRole("checkbox").uncheck();
  await expect(settings).toContainText("1 of 2 visible");
  await settings.getByRole("searchbox").clear();
  await expect(settings.getByRole("checkbox", { name: /^n/ })).toBeDisabled();
  await settings.getByLabel("Format n", { exact: true }).selectOption("USD");
  await settings.getByRole("button", { name: "Show all columns" }).click();
  await expect(settings.getByLabel("Format n", { exact: true })).toHaveValue("USD");
  await settings.getByRole("button", { name: "Done" }).click();
  await expect(settings).toBeHidden();
});

test("record viewer follows the filtered grid and keeps the field search across rows", async ({ page }) => {
  await page.locator(".cm-content").press("Control+Enter");
  const output = page.locator(".query-results:visible");
  await output.locator(".record-button").first().click();
  const viewer = output.getByRole("dialog", { name: /View record/ });
  await page.evaluate(() => {
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText: async (value: string) => sessionStorage.setItem("copied", value) },
    });
  });
  const copy = viewer.getByRole("button", { name: "Copy value · region" });
  await expect(copy).toHaveCSS("opacity", "1");
  await copy.click();
  await expect(copy.locator(".lucide-check")).toBeVisible();
  expect(await page.evaluate(() => sessionStorage.getItem("copied"))).toBe("A");
  await viewer.getByRole("searchbox").fill("region");
  await expect(viewer.locator("code")).toHaveText("A");
  await viewer.getByRole("button", { name: "Next record" }).click();
  await expect(viewer.locator("code")).toHaveText("B");
  await page.keyboard.press("Escape");
  await output.getByRole("searchbox").fill("17");
  await output.locator(".result-cell").first().press("Alt+Enter");
  await expect(viewer.getByRole("heading")).toHaveText("View record #2");
  await expect(viewer.locator("code")).toHaveText(["B", "17"]);
  await expect(viewer.getByRole("button", { name: "Previous record" })).toBeDisabled();
  await expect(viewer.getByRole("button", { name: "Next record" })).toBeDisabled();
  await page.keyboard.press("Escape");
  await output.locator(".result-cell").last().click();
  const cell = output.getByRole("dialog", { name: "Cell value" });
  await cell.getByRole("button", { name: "Copy value", exact: true }).click();
  await expect(cell.getByRole("status")).toHaveText("Copied");
  expect(await page.evaluate(() => sessionStorage.getItem("copied"))).toBe("17");
});

test("manual SQL shares the chart switch", async ({ page }) => {
  await page.locator(".cm-content").press("Control+Enter");
  await page.getByRole("button", { name: "Chart", exact: true }).click();
  await expect(page.locator(".ai-bars")).toContainText("42");
  await page.getByRole("button", { name: "Results", exact: true }).click();
  await expect(page.locator(".result-cell")).toHaveText(["A", "42", "B", "17"]);
});

test("cloud access requires consent and can be revoked in privacy settings", async ({ page }) => {
  await page.getByRole("button", { name: "Saci AI", exact: true }).click();
  const panel = page.locator(".ai-panel");
  const provider = panel.getByLabel("Provider", { exact: true });
  const privacy = panel.getByRole("button", { name: "Context & privacy" });
  const access = panel.getByRole("combobox", { name: "Access", exact: true });
  const dialog = page.getByRole("dialog", { name: "Allow cloud AI?" });
  await expect(access).toBeHidden();
  await provider.selectOption("cloud");
  await expect(dialog).toBeVisible();
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await expect(provider).toHaveValue("");
  expect(await page.evaluate(() => sessionStorage.getItem("cloud"))).toBeNull();
  await provider.selectOption("cloud");
  await dialog.getByRole("button", { name: "Allow for this connection" }).click();
  await expect(provider).toHaveValue("cloud");
  await expect.poll(() => page.evaluate(() => sessionStorage.getItem("cloud"))).toBe("requested");
  await provider.selectOption("");
  await provider.selectOption("cloud");
  await expect(dialog).toBeHidden();
  await privacy.click();
  await expect(access).toHaveValue("any");
  await access.selectOption("local");
  await expect(panel.getByLabel("Model", { exact: true })).toBeDisabled();
  await privacy.click();
  await panel.getByRole("button", { name: "Allow cloud", exact: true }).click();
  await expect(dialog).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(panel.getByLabel("Model", { exact: true })).toBeDisabled();
});

test("cloud permission can be granted while saving a provider for the active connection", async ({ page }) => {
  await page.getByRole("button", { name: "Saci AI", exact: true }).click();
  const panel = page.locator(".ai-panel");
  await panel.getByRole("button", { name: "AI settings" }).click();
  const settings = page.getByRole("dialog", { name: "Settings" });
  await settings.getByLabel("Edit provider").selectOption("cloud");
  const consent = settings.getByRole("checkbox", { name: "Allow cloud for qa · Demo" });
  await expect(consent).not.toBeChecked();
  await consent.check();
  await settings.getByRole("button", { name: "Save and allow cloud" }).click();
  await expect(settings.getByRole("status")).toHaveText("Provider saved");
  await expect(settings.getByText("Cloud access enabled for qa · Demo")).toBeVisible();
  await settings.getByRole("button", { name: "Close", exact: true }).click();
  await expect(panel.getByLabel("Provider", { exact: true })).toHaveValue("cloud");
  await expect(panel.getByLabel("Model", { exact: true })).toBeEnabled();
  await expect(panel.getByRole("button", { name: "Allow cloud", exact: true })).toHaveCount(0);
});

test("the chat header switches conversations and keeps the editor available", async ({ page }) => {
  await page.getByRole("button", { name: "Saci AI", exact: true }).click();
  const panel = page.locator(".ai-panel");
  const click = (name: string | RegExp) => panel.getByRole("button", { name }).click();
  const input = panel.locator(".ai-compose textarea");
  await expect(panel.getByText("Dashboard")).toHaveCount(0);
  await input.fill("Total");
  await click("Send");
  await click("New conversation");
  await expect(input).toBeFocused();
  await expect(panel.locator("article")).toHaveCount(0);
  await input.fill("Receita");
  await click("Send");
  const total = panel.getByRole("tab", { name: "Total" });
  await expect(panel.getByRole("tab")).toHaveCount(2);
  await input.fill("rascunho");
  await total.click();
  await expect(input).toHaveValue("");
  await total.press("ArrowRight");
  await expect(input).toHaveValue("rascunho");
  await click("Close chat · Total");
  await expect(total).toHaveCount(0);
  await click("Recent conversations");
  await click(/Total/);
  await expect(total).toHaveAttribute("aria-selected", "true");
  await expect(panel.locator(".ai-question")).toHaveText("Total");
  await click("More options");
  await expect(panel.getByText("Export report")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(panel.getByText("Export report")).toHaveCount(0);
  await click(/^Run$/);
  await expect(page.locator(".result-cell")).toHaveText("3");
});

test("AI composer grows, opens tools and supports keyboard resizing", async ({ page }) => {
  await page.setViewportSize({ width: 1400, height: 800 });
  await page.getByRole("button", { name: "Saci AI", exact: true }).click();
  const panel = page.locator(".ai-panel");
  const handle = page.getByRole("separator", { name: "AI panel width" });
  const width = await panel.evaluate((el) => el.clientWidth);
  const auto = panel.getByRole("switch", { name: "Auto-run" });
  const tip = panel.getByRole("tooltip");
  await panel.locator(".ai-auto").hover();
  await expect(tip).toBeInViewport();
  await expect(auto).toHaveAccessibleDescription(/read-only query/);
  await handle.hover();
  await expect(tip).toBeHidden();
  await panel.getByRole("button", { name: "Tools" }).press("Tab");
  await expect(auto).toBeFocused();
  await expect(tip).toBeVisible();
  await handle.press("ArrowLeft");
  await expect.poll(() => panel.evaluate((el) => el.clientWidth)).toBe(width + 16);
  await handle.press("Enter");
  await expect.poll(() => panel.evaluate((el) => el.clientWidth)).toBe(width);
  const input = panel.getByRole("textbox", { name: "Message Saci AI" });
  const height = await input.evaluate((el) => el.clientHeight);
  await input.fill("one\ntwo\nthree\nfour\nfive");
  await expect.poll(() => input.evaluate((el) => el.clientHeight)).toBeGreaterThan(height);
  await panel.getByRole("button", { name: "Tools" }).click();
  await panel.getByRole("button", { name: "Explain SQL", exact: true }).click();
  await expect(input).toHaveValue(/^Explain SQL/);
  await input.fill("Total");
  await input.press("Enter");
  await expect(panel.locator(".ai-snippet .tok-keyword").first()).toHaveText("SELECT");
  await expect(panel.getByRole("button", { name: "Copy SQL" })).toBeVisible();
  await page.setViewportSize({ width: 760, height: 620 });
  await expect(handle).toBeHidden();
  await expect(panel.getByRole("button", { name: "Send" })).toBeInViewport();
});
