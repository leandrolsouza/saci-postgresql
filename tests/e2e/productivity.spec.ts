import { expect, test, type Page } from "@playwright/test";

async function command(page: Page, name: string) {
  await page.keyboard.press("Control+Shift+p");
  const palette = page.getByRole("dialog");
  await palette.getByRole("searchbox").fill(name);
  await palette.getByRole("button", { name, exact: false }).first().click();
}

test.beforeEach(async ({ page }) => {
  await page.goto("/");
  await page.locator(".cm-content").click();
});

test("interface zoom keeps editor focus, persists and respects limits", async ({ page }) => {
  const shell = page.locator(".app-shell");
  await page.keyboard.press("Control+=");
  await expect(shell).toHaveCSS("zoom", "1.1");
  await expect(page.locator(".cm-content")).toBeFocused();
  const controls = page.getByRole("group", { name: "Interface scale" });
  await controls.getByRole("button", { name: "Zoom in" }).click();
  await expect(shell).toHaveCSS("zoom", "1.2");
  await controls.getByRole("button", { name: "Zoom out" }).click();
  await controls.getByRole("button", { name: "110% · Reset zoom" }).click();
  await expect(shell).toHaveCSS("zoom", "1");
  await page.keyboard.press("Control+=");
  await page.keyboard.press("Control+NumpadAdd");
  await page.reload();
  await expect(shell).toHaveCSS("zoom", "1.2");
  await command(page, "Zoom out");
  await expect(shell).toHaveCSS("zoom", "1.1");
  await page.keyboard.press("Control+,");
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("button", { name: "Appearance" }).click();
  const scale = dialog.getByLabel("Interface scale");
  await scale.selectOption("150");
  await page.keyboard.press("Control+=");
  await expect(scale).toHaveValue("150");
  await scale.selectOption("70");
  await page.keyboard.press("Control+-");
  await expect(scale).toHaveValue("70");
  await page.keyboard.press("Control+0");
  await expect(scale).toHaveValue("100");
  await expect(shell).toHaveCSS("zoom", "1");
});

test("format selection, compare and search with the keyboard", async ({ page }) => {
  await page.keyboard.press("Control+a");
  await page.keyboard.insertText("select 1;\nselect 2 from test;");
  await page.keyboard.press("Shift+Home");
  await page.keyboard.press("Alt+Shift+f");
  await expect(page.locator(".cm-content")).toContainText("SELECT");
  await expect(page.locator(".cm-line").first()).toHaveText("select 1;");
  await page.keyboard.press("Control+f");
  await expect(page.locator(".cm-search input[name=replace]")).toBeVisible();
  await page.keyboard.press("Escape");
  await command(page, "Compare scripts");
  await page.locator("textarea").last().fill("SELECT 3;");
  await expect(page.locator('[data-change="add"]')).toContainText("SELECT 3");
});

test("rename, pin, duplicate, reorder, close others and restore", async ({ page }) => {
  await page.getByRole("tab").dblclick();
  await page.getByRole("textbox", { name: "Name" }).fill("Demo");
  await page.keyboard.press("Enter");
  await command(page, "Pin tab");
  await command(page, "Duplicate tab");
  await page.getByRole("button", { name: "New query", exact: true }).click();
  const tabs = page.getByRole("tab");
  await expect(tabs).toHaveCount(3);
  await tabs.nth(2).dragTo(tabs.nth(1));
  await expect(tabs.nth(1)).toContainText("Query 3");
  await command(page, "Close other tabs");
  await expect(tabs).toHaveCount(2);
  await page.keyboard.press("Control+Shift+t");
  await expect(tabs).toHaveCount(3);
  await expect(page.locator(".cm-content:visible")).toContainText("current_database");
  await page.keyboard.press("Control+Shift+a");
  await page.getByRole("searchbox").fill("Query 3");
  await page.keyboard.press("Enter");
  await expect(page.getByRole("tab", { selected: true })).toContainText("Query 3");
});

test("favorite snippets can be found and inserted in Portuguese", async ({ page }) => {
  await page.getByRole("button", { name: "Settings", exact: true }).click();
  await page.getByRole("dialog").getByLabel("Language").selectOption("pt-BR");
  await page.keyboard.press("Escape");
  await command(page, "Salvar consulta");
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Nome", { exact: true }).fill("meutrecho");
  await dialog.getByLabel("Pasta").fill("DBA");
  await dialog.getByRole("textbox", { name: "SQL", exact: true }).fill("SELECT 101;");
  await dialog.getByLabel("Trecho de código").check();
  await dialog.getByLabel("Favorito").check();
  await dialog.getByRole("button", { name: "Salvar", exact: true }).click();
  await page.keyboard.press("Control+Shift+l");
  await page.getByRole("searchbox").fill("DBA");
  await dialog.getByRole("button", { name: "Inserir SQL" }).click();
  await expect(page.locator(".cm-content")).toContainText("SELECT 101;");
  await page.keyboard.press("Control+a");
  await page.keyboard.insertText("meutre");
  await page.keyboard.press("Control+Space");
  await expect(page.locator(".cm-tooltip-autocomplete")).toContainText("meutrecho");
});
