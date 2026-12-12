import { expect, test, type Page } from "@playwright/test";

async function launch(page: Page, mode: "available" | "offline" | "current") {
  await page.addInitScript((mode) => {
    localStorage.setItem("saci.language", "pt-BR");
    localStorage.setItem("saci.theme", "dark");
    Object.assign(window, {
      isTauri: true,
      __TAURI_INTERNALS__: {
        metadata: { currentWindow: { label: "main" } },
        transformCallback: () => 1,
        invoke: async (command: string, args: { version: string; progress: { onmessage: (data: unknown) => void } }) => {
          switch (command) {
            case "plugin:window|is_decorated": return true;
            case "list_profiles": return [];
            case "check_for_updates":
              if (mode === "offline") throw new Error("offline");
              return mode === "available" ? { current: "0.1.0", available: "0.1.1" } : null;
            case "install_update":
              sessionStorage.setItem("requested", args.version);
              args.progress.onmessage({ stage: "downloading", received: 40, total: 100 });
              await new Promise(resolve => window.addEventListener("fail-download", resolve, { once: true }));
              throw new Error("download failed");
            case "load_workspace": sessionStorage.setItem("restored", "yes");
          }
          return null;
        },
      },
    });
  }, mode);
  await page.goto("/");
}

test("the workspace waits for the update decision and Escape defers installation", async ({ page }) => {
  await launch(page, "available");
  await expect(page.getByRole("heading", { name: "Atualização disponível" })).toBeVisible();
  await expect(page.getByText("0.1.0")).toBeVisible();
  await expect(page.getByText("0.1.1")).toBeVisible();
  expect(await page.evaluate(() => sessionStorage.getItem("restored"))).toBeNull();
  await page.keyboard.press("Escape");
  await expect(page.locator(".cm-content")).toBeVisible();
  expect(await page.evaluate(() => sessionStorage.getItem("requested"))).toBeNull();
});

test("download shows progress, blocks dismissal and allows retry or deferral on error", async ({ page }) => {
  await launch(page, "available");
  await page.getByRole("button", { name: "Instalar agora" }).click();
  for (let attempt = 0; attempt < 2; attempt++) {
    await expect(page.getByRole("progressbar")).toHaveAttribute("value", "40");
    expect(await page.evaluate(() => sessionStorage.getItem("requested"))).toBe("0.1.1");
    await page.keyboard.press("Escape");
    await page.evaluate(() => window.dispatchEvent(new Event("fail-download")));
    await expect(page.getByRole("alert")).toBeVisible();
    if (!attempt) await page.getByRole("button", { name: "Tentar novamente" }).click();
  }
  await page.getByRole("button", { name: "Mais tarde" }).click();
  await expect(page.locator(".cm-content")).toBeVisible();
});

for (const mode of ["offline", "current"] as const) {
  test(`startup continues when ${mode}`, async ({ page }) => {
    await launch(page, mode);
    await expect(page.locator(".cm-content")).toBeVisible();
  });
}
