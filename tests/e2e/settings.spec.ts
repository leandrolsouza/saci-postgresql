import { expect, test, type Page } from "@playwright/test";

async function openSettings(page: Page) {
  await page.keyboard.press("Control+,");
  const dialog = page.getByRole("dialog", { name: "Settings" });
  await expect(dialog).toBeVisible();
  return dialog;
}

test("editor preferences apply live without replacing SQL and persist across reloads", async ({ page }) => {
  await page.goto("/");
  const editor = page.locator(".cm-content");
  await editor.click();
  await page.keyboard.press("Control+a");
  await page.keyboard.insertText("select 42;");
  const dialog = await openSettings(page);
  await dialog.getByRole("searchbox").fill("font");
  await dialog.getByLabel("Font size").fill("18");
  await dialog.getByLabel("Wrap long lines").check();
  await dialog.getByLabel("Suggest completions").uncheck();
  await page.keyboard.press("Escape");
  await expect(editor).toHaveText("select 42;");
  await expect(editor).toHaveCSS("font-size", "18px");
  await expect(editor).toHaveClass(/cm-lineWrapping/);
  await page.reload();
  await expect(editor).toHaveCSS("font-size", "18px");
  await expect(editor).toHaveClass(/cm-lineWrapping/);
  await openSettings(page);
  await dialog.getByRole("button", { name: "Restore defaults" }).click();
  await dialog.getByRole("alert").getByRole("button", { name: "Restore defaults" }).click();
  await expect(editor).toHaveCSS("font-size", "13px");
  await expect(editor).not.toHaveClass(/cm-lineWrapping/);
});

test("system theme, language, formatting and new connection defaults", async ({ page }) => {
  await page.emulateMedia({ colorScheme: "dark" });
  await page.goto("/");
  await page.getByRole("button", { name: "Settings", exact: true }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("button", { name: "Appearance" }).click();
  await dialog.getByRole("button", { name: "System" }).click();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  await page.emulateMedia({ colorScheme: "light" });
  await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
  await dialog.getByRole("button", { name: "SQL formatting" }).click();
  await dialog.getByLabel("Keyword case").selectOption("lower");
  await dialog.getByRole("button", { name: "General" }).click();
  await dialog.getByLabel("Language").selectOption("pt-BR");
  await dialog.getByRole("searchbox").fill("conexoes");
  await dialog.getByLabel("Servidor", { exact: true }).fill("dev.example");
  await dialog.getByLabel("Porta", { exact: true }).fill("5444");
  await page.keyboard.press("Escape");
  await page.locator("#active-connection").selectOption("new");
  await expect(dialog.getByLabel("Servidor", { exact: true })).toHaveValue("dev.example");
  await expect(dialog.getByLabel("Porta", { exact: true })).toHaveValue("5444");
  await expect(dialog.getByLabel("Exigir TLS")).toBeChecked();
  await page.keyboard.press("Escape");
  await page.locator(".cm-content").click();
  await page.keyboard.press("Control+a");
  await page.keyboard.insertText("SELECT 1;");
  await page.keyboard.press("Shift+Alt+f");
  await expect(page.locator(".cm-content")).toContainText("select");
});

test("manual checks stay available when automatic checks and restoration are disabled", async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "userAgent", { value: "Windows" });
    Object.assign(window, { isTauri: true, __TAURI_INTERNALS__: {
      metadata: { currentWindow: { label: "main" } },
      transformCallback: () => 1,
      invoke: async (command: string, args: { manual?: boolean }) => {
        if (command === "plugin:window|is_decorated") return true;
        if (command === "list_profiles") return [];
        if (command === "load_workspace") return { version: 1, activeId: 1, nextId: 2, tabs: [{ id: 1, sql: "SELECT 55;" }] };
        if (command === "check_for_updates") {
          if (args.manual) return { current: "0.1.1", available: "0.2.0" };
          sessionStorage.setItem("checks", String(Number(sessionStorage.getItem("checks")) + 1));
        }
        return null;
      },
    }});
  });
  await page.goto("/");
  await expect(page.locator(".cm-content")).toContainText("SELECT 55");
  const dialog = await openSettings(page);
  await dialog.getByLabel("Restore tabs").click();
  await expect(dialog.getByRole("alert")).toContainText("unsaved SQL");
  await dialog.getByRole("button", { name: "Stop saving" }).click();
  await dialog.getByRole("button", { name: "Updates" }).click();
  await dialog.getByLabel("Check on startup").uncheck();
  await dialog.getByRole("button", { name: "Check now" }).click();
  await expect(dialog.getByRole("status")).toContainText("0.2.0");
  await page.reload();
  await expect(page.locator(".cm-placeholder")).toBeVisible();
  expect(await page.evaluate(() => sessionStorage.getItem("checks"))).toBe("1");
});

test("grid settings apply to execution and preserve NULL versus empty text", async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "clipboard", { value: {
      writeText: async (value: string) => sessionStorage.setItem("copied", value),
    } });
    const target = { host: "localhost", port: 5432, database: "qa", user: "qa", tls: true };
    Object.assign(window, { isTauri: true, __TAURI_INTERNALS__: {
      metadata: { currentWindow: { label: "main" } },
      transformCallback: () => 1,
      invoke: async (command: string, args: { limits: unknown }) => {
        switch (command) {
          case "plugin:window|is_decorated": return true;
          case "list_profiles": return [{ id: "demo", name: "Demo", target }];
          case "connect_profile": case "connect_query_tab": return { id: "session", target };
          case "list_schemas": case "inspect_sql": return [];
          case "session_status": return "idle";
          case "execute_sql":
            sessionStorage.setItem("limits", JSON.stringify(args.limits));
            return { transaction: "idle", elapsedMs: 3, statements: [
              { columns: ["amount", "code", "name"], rows: [["2345", null, ""]], rowCount: 1, truncated: false },
            ] };
        }
        return null;
      },
    }});
  });
  await page.goto("/");
  await page.locator("#active-connection").selectOption("profile:demo");
  const dialog = await openSettings(page);
  await dialog.getByRole("button", { name: "Results" }).click();
  await dialog.getByLabel("Grid rows").fill("1000");
  await dialog.getByLabel("Grid MiB").fill("6");
  await dialog.getByLabel("NULL display").selectOption("∅");
  await dialog.getByLabel("Default display format").selectOption("number");
  await page.keyboard.press("Escape");
  await page.locator(".cm-content").press("Control+Enter");
  await expect(page.locator(".result-cell")).toHaveText(["2,345", "∅", '""']);
  await page.locator(".result-cell").first().click({ button: "right" });
  await page.getByRole("menuitem", { name: "Copy value" }).click();
  expect(await page.evaluate(() => sessionStorage.getItem("copied"))).toBe("2345");
  await page.locator(".result-cell").nth(1).click({ button: "right" });
  await page.getByRole("menuitem", { name: "Copy row" }).click();
  expect(await page.evaluate(() => sessionStorage.getItem("copied"))).toBe('2345\t\t""');
  expect(await page.evaluate(() => JSON.parse(sessionStorage.getItem("limits")!))).toEqual({ rows: 1000, mib: 6, quick: false });
});

test("settings remain accessible at maximum scale on the smallest window", async ({ page }) => {
  await page.setViewportSize({ width: 760, height: 580 });
  await page.goto("/");
  await page.getByRole("button", { name: "Settings", exact: true }).click();
  await page.getByRole("dialog").getByLabel("Language").selectOption("pt-BR");
  await page.keyboard.press("Escape");
  const settings = page.getByRole("button", { name: "Configurações", exact: true });
  await settings.click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("button", { name: "Aparência" }).click();
  await dialog.getByLabel("Tamanho da interface").selectOption("150");
  await page.keyboard.press("Escape");
  await expect(settings).toBeInViewport({ ratio: 1 });
  await settings.click();
  await expect(dialog.getByRole("button", { name: "Restaurar padrões" })).toBeInViewport({ ratio: 1 });
  await dialog.getByRole("button", { name: "Atalhos" }).click();
  await expect(dialog.getByText("Ctrl+,", { exact: true })).toBeVisible();
});
