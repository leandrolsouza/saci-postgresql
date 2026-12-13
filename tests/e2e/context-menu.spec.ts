import { expect, test } from "@playwright/test";

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    let text = "";
    Object.defineProperty(navigator, "clipboard", { value: {
      readText: async () => text,
      writeText: async (value: string) => { text = value; },
    } });
    window.addEventListener("contextmenu", event => {
      document.body.dataset.suppressed = String(event.defaultPrevented);
    });
  });
  await page.goto("/");
});

test("SQL context menu edits the selection and respects execution availability", async ({ page }) => {
  const editor = page.locator(".cm-content");
  await editor.click();
  await page.keyboard.press("Control+a");
  await page.keyboard.insertText("select 42;");
  await page.keyboard.press("Shift+Home");
  await editor.click({ button: "right" });
  const menu = page.getByRole("menu");
  await expect(menu).toBeVisible();
  await expect(page.locator("body")).toHaveAttribute("data-suppressed", "true");
  await expect(menu.getByRole("menuitem", { name: /Run selection/ })).toBeDisabled();
  await menu.getByText("Cut", { exact: true }).click();
  await expect(page.locator(".cm-placeholder")).toBeVisible();
  await editor.click({ button: "right" });
  await menu.getByText("Paste").click();
  await expect(editor).toHaveText("select 42;");
  await editor.click({ button: "right" });
  await menu.getByText("Undo").click();
  await expect(page.locator(".cm-placeholder")).toBeVisible();
  await editor.click({ button: "right" });
  await menu.getByText("Redo").click();
  await expect(editor).toHaveText("select 42;");
  await editor.click({ button: "right" });
  await menu.getByText("Format SQL").click();
  await expect(editor).toContainText("SELECT");
});

test("menu stays on screen, restores focus and leaves form editing available", async ({ page }) => {
  await page.setViewportSize({ width: 760, height: 580 });
  const editor = page.locator(".cm-content");
  const menu = page.getByRole("menu");
  const box = (await editor.boundingBox())!;
  await page.mouse.click(box.x + box.width - 15, box.y + box.height - 5, { button: "right" });
  await expect(menu).toBeInViewport({ ratio: 1 });
  await page.keyboard.press("ArrowDown");
  await expect(menu.getByRole("menuitem", { name: /Paste/ })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(menu).toBeHidden();
  await expect(editor).toBeFocused();
  await page.keyboard.press("Shift+F10");
  await expect(menu).toBeVisible();
  await page.locator(".brand").click();
  await expect(menu).toBeHidden();
  await page.locator(".brand").click({ button: "right" });
  await expect(page.locator("body")).toHaveAttribute("data-suppressed", "true");
  await page.keyboard.press("Control+,");
  await page.getByRole("searchbox").click({ button: "right" });
  await expect(page.locator("body")).toHaveAttribute("data-suppressed", "false");
});

test("tab actions target the clicked tab in Portuguese", async ({ page }) => {
  await page.getByRole("button", { name: "Settings", exact: true }).click();
  await page.getByRole("dialog").getByLabel("Language").selectOption("pt-BR");
  await page.keyboard.press("Escape");
  await page.locator(".tab-add").first().click();
  const tabs = page.getByRole("tab");
  await expect(tabs).toHaveCount(2);
  await tabs.first().click({ button: "right" });
  await page.getByRole("menuitem", { name: "Fixar aba" }).click();
  await expect(tabs.first()).toHaveAttribute("aria-selected", "true");
  await tabs.first().click({ button: "right" });
  await expect(page.getByRole("menuitem", { name: "Desafixar aba" })).toBeVisible();
  await page.getByRole("menuitem", { name: "Duplicar aba" }).click();
  await expect(tabs).toHaveCount(3);
  await expect(page.locator(".cm-content:visible")).toContainText("current_database");
  await tabs.last().click({ button: "right" });
  await page.getByRole("menuitem", { name: "Fechar aba", exact: true }).click();
  await expect(tabs).toHaveCount(2);
});
