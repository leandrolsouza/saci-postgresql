import { expect, test } from "@playwright/test";

test("profile safeguards remain available in Portuguese", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("combobox", { name: "Tab connection" }).selectOption("new");
  await page.locator(".protection-fields summary").click();
  await page.locator(".protection-fields select").selectOption("production");
  await page.getByLabel("Read-only", { exact: true }).check();
  await page.getByRole("button", { name: "Save as profile" }).click();
  await expect(page.locator(".protection-fields select")).toHaveValue("production");
  await expect(page.getByLabel("Read-only", { exact: true })).toBeChecked();
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "Settings", exact: true }).click();
  await page.getByRole("dialog").getByLabel("Language").selectOption("pt-BR");
  await page.keyboard.press("Escape");
  await page.locator("#active-connection").selectOption("new");
  await page.getByText("Proteção, privacidade e limites").click();
  await expect(page.getByLabel("Somente leitura", { exact: true })).toBeVisible();
});

test.beforeEach(async ({ page }, info) => {
  if (!info.title.startsWith("IPC")) return;
  // Simulate IPC only. Native session and SQL behavior are exercised separately in Rust.
  await page.addInitScript(() => {
    const target = { host: "localhost", database: "qa", user: "qa", port: 5432, tls: false };
    Object.assign(window, {
      isTauri: true,
      __TAURI_INTERNALS__: {
        transformCallback: () => 1,
        metadata: { currentWindow: { label: "main" } },
        invoke: async (cmd: string, args: { workspace?: unknown }) => {
          switch (cmd) {
            case "plugin:window|is_decorated": return true;
            case "list_profiles": return [{ id: "test", name: "Demo", target }];
            case "connect_profile": case "connect_query_tab": return { id: "session", target };
            case "inspect_sql": case "list_schemas": return [];
            case "admin_report": return [
              {pid: 10, state:"idle in transaction", username:"qa", app:"example", blockers:[], allowed:false},
              {pid: 12, state:"active", username:"qa", app:"test", blockers:[10], allowed:true, cancel:true, terminate:true},
            ];
            case "execute_sql": return { transaction: "open", statements: [], elapsedMs: 1 };
            case "session_status": return sessionStorage.getItem("status") ?? "open";
            case "save_workspace": sessionStorage.setItem("saved", JSON.stringify(args.workspace)); return null;
            case "has_open_transactions": return true;
            case "complete_transaction": return { transaction: "open", error: "Commit failed" };
            default: return null;
          }
        },
      },
    });
  });
  await page.goto("/");
  await page.locator("#active-connection").selectOption("profile:test");
});

test("IPC administration requires the exact database and PID before signaling", async ({page})=>{
  await page.locator(".admin-links summary").click();
  await page.getByRole("button",{name:"Locks",exact:true}).click();
  const dialog=page.getByRole("dialog",{name:"Administration"});
  await expect(dialog.locator(".chain-list")).toContainText("12 → 10");
  await expect(dialog.getByRole("button",{name:"Terminate session"})).toHaveCount(1);
  await dialog.getByRole("button",{name:"Cancel query"}).click();
  const confirm=dialog.getByRole("button",{name:"Confirm"});
  await dialog.getByRole("textbox").fill("qa 10");
  await expect(confirm).toBeDisabled();
  await dialog.getByRole("textbox").fill("qa 12");
  await expect(confirm).toBeEnabled();
  await dialog.getByRole("button",{name:"Back"}).click();
  await expect(dialog.locator(".chain-list")).toBeVisible();
});

test("IPC closing checks the previous connection and preserves the tab when commit fails", async ({ page }) => {
  await page.locator(".cm-content").press("Control+Enter");
  await expect(page.locator(".transaction-state")).toHaveText("Open transaction");
  await page.locator("#active-connection").selectOption("");
  await page.getByRole("button", { name: "Close Query 1" }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toContainText("qa · Demo");
  await dialog.getByRole("button", { name: "Back", exact: true }).click();
  await page.getByRole("button", { name: "Close Query 1" }).click();
  await dialog.getByRole("button", { name: "Commit" }).click();
  await expect(page.getByText("Commit failed")).toBeVisible();
  await expect(page.getByRole("tab", { name: /Query 1/ })).toBeVisible();
});

test("IPC canceling a batch close preserves every targeted tab", async ({ page }) => {
  const add = page.getByRole("button", { name: /New query/ }).first();
  await add.click();
  await add.click();
  await page.locator(".cm-content:visible").click();
  await page.keyboard.insertText("BEGIN;");
  await page.keyboard.press("Control+Enter");
  await expect(page.locator(".transaction-state")).toHaveText("Open transaction");
  await page.getByRole("tab").first().click();
  await page.keyboard.press("Control+Shift+p");
  await page.getByRole("button", {name:"Close tabs to the right"}).click();
  await page.getByRole("dialog").getByRole("button",{name:"Back",exact:true}).click();
  await expect(page.getByRole("tab")).toHaveCount(3);
});

test("IPC aborted and unknown transactions never offer commit", async ({ page }) => {
  await page.locator(".cm-content").press("Control+Enter");
  await expect(page.locator(".transaction-state")).toHaveText("Open transaction");
  for (const state of ["aborted", "unknown"]) {
    await page.evaluate(status => sessionStorage.setItem("status", status), state);
    await page.getByRole("button", { name: "Close Query 1" }).click();
    const dialog = page.getByRole("dialog");
    await expect(dialog).toBeVisible();
    await expect(dialog.getByRole("button", { name: "Commit" })).toHaveCount(0);
    await expect(dialog.getByRole("button", { name: state === "aborted" ? "Rollback" : "Close anyway" })).toBeVisible();
    await page.keyboard.press("Escape");
  }
});

test("IPC private SQL stays out of saved tabs across connection changes", async ({ page }) => {
  await page.getByLabel("Private tab").check();
  await page.locator(".cm-content").click();
  await page.keyboard.insertText("private_marker");
  await page.locator("#active-connection").selectOption("");
  await page.getByRole("button", { name: "New query", exact: true }).click();
  await page.locator(".cm-content:visible").click();
  await page.keyboard.insertText("public_marker");
  const snapshot = () => page.evaluate(() => sessionStorage.getItem("saved"));
  await expect.poll(snapshot).toContain("public_marker");
  expect(await snapshot()).not.toContain("private_marker");
});
