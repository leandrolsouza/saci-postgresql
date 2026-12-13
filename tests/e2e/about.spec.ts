import { expect, test } from "@playwright/test";
import pkg from "../../package.json" with { type: "json" };

test("About fits the smallest window and copies the version", async ({ page }) => {
  await page.setViewportSize({ width: 760, height: 580 });
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText: async (value: string) => sessionStorage.setItem("copied", value) },
    });
  });
  await page.goto("/");
  await page.getByRole("button", { name: "Settings", exact: true }).click();
  await page.getByRole("navigation").getByRole("button", { name: "About Saci" }).click();
  const dialog = page.getByRole("dialog", { name: "About Saci" });
  await expect(dialog).toBeVisible();
  expect(await dialog.evaluate(el => el.scrollHeight <= el.clientHeight && el.scrollWidth <= el.clientWidth)).toBe(true);
  await dialog.getByRole("button", { name: /Copy version/ }).click();
  await expect(dialog.getByRole("status")).toHaveText("Copied");
  expect(await page.evaluate(() => sessionStorage.getItem("copied"))).toBe(pkg.version);
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
});

test("Sobre o Saci opens from the command palette and links to the project", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("button", { name: "Settings", exact: true }).click();
  await page.getByRole("dialog").getByLabel("Language").selectOption("pt-BR");
  await page.keyboard.press("Escape");
  await page.keyboard.press("Control+Shift+p");
  await page.getByRole("dialog").getByRole("searchbox").fill("Sobre o Saci");
  await page.keyboard.press("Enter");
  const dialog = page.getByRole("dialog", { name: "Sobre o Saci" });
  const repo = "https://github.com/leandrolsouza/saci-postgresql";
  await expect(dialog.getByRole("link", { name: "GitHub" })).toHaveAttribute("href", repo);
  await expect(dialog.getByRole("link", { name: "Notas de versão" })).toHaveAttribute("href", repo + "/releases");
  await expect(dialog.getByRole("link", { name: "Relatar um problema" })).toHaveAttribute("href", repo + "/issues/new");
  await dialog.getByRole("button", { name: "Fechar" }).click();
  await expect(dialog).toBeHidden();
});
