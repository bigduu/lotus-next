import { expect, test, type Page } from "@playwright/test";
import { installArtifactRuntime, standaloneScenario } from "./support/artifactRuntime.js";
import { settingsSurface } from "./support/settingsNavigation.ts";

test.beforeEach(async ({ page }, info) => {
  test.skip(info.project.name !== "desktop-chromium", "Explicit desktop and compact viewports");
  await page.addInitScript(() => {
    localStorage.setItem("bodhi_onboarded_v1", "1");
    localStorage.setItem("lotus_ui_locale_v1", "zh-CN");
    localStorage.setItem("lotus_experience_mode_v1", "advanced");
  });
});

async function openSettings(page: Page, section: "general" | "masking") {
  const observation = await installArtifactRuntime(page, standaloneScenario);
  await page.route("**/api/v1/bamboo/keyword-masking", route => route.fulfill({ json: { entries: [] } }));
  await page.goto(standaloneScenario.entryUrl + "#settings/" + section);
  const settings = settingsSurface(page);
  const title = section === "general" ? "通用" : "发送前脱敏";
  await expect(settings.getByRole("heading", { name: title, exact: true })).toBeVisible();
  const nav = settings.locator("nav.settings-nav");
  const search = settings.getByRole("textbox", { name: "搜索设置" });
  const selected = nav.locator('[aria-current="page"]');
  return { settings, nav, search, selected, observation };
}

for (const viewport of [{ width: 820, height: 500 }, { width: 1440, height: 420 },
  { width: 390, height: 620 }, { width: 320, height: 480 }]) {
  test("search-selected category remains discoverable at " + viewport.width, async ({ page }) => {
    await page.setViewportSize(viewport);
    const { settings, nav, search, selected, observation } = await openSettings(page, "general");
    const heading = settings.getByRole("heading", { name: "发送前脱敏", exact: true });
    // Searching again rebuilds the list even when the selected tab stays the same.
    for (const attempt of [1, 2]) {
      await search.fill("发送前脱敏");
      await expect(nav.getByRole("button", { name: "发送前脱敏", exact: true })).toBeVisible();
      await search.press("Enter");
      await expect(search).toHaveValue("");
      await expect(heading).toBeFocused();
      if (viewport.width >= 768) {
        await expect(selected).toHaveAccessibleName("发送前脱敏");
        await expect(selected, "search attempt " + attempt).toBeInViewport({ ratio: 1 });
      } else {
        await expect(settings.locator("#settings-category")).toHaveValue("masking");
      }
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(1);
    expect(observation.pageErrors).toEqual([]);
    expect(observation.errorResponses).toEqual([]);
  });
}

test("a deep link reveals the category without pinning manual navigation scroll", async ({ page }) => {
  await page.setViewportSize({ width: 820, height: 500 });
  const { settings, nav, search, selected, observation } = await openSettings(page, "masking");
  await expect(selected).toHaveAccessibleName("发送前脱敏");
  await expect(selected).toBeInViewport({ ratio: 1 });
  await nav.evaluate(el => { el.scrollTop = 0 });
  await search.focus();
  await expect(search).toBeFocused();
  await expect(selected).not.toBeInViewport();
  await expect.poll(() => nav.evaluate(el => el.scrollTop)).toBe(0);
  await nav.getByRole("button", { name: "通用", exact: true }).click();
  await expect(settings.getByRole("heading", { name: "通用", exact: true })).toBeVisible();
  expect(observation.pageErrors).toEqual([]);
  expect(observation.errorResponses).toEqual([]);
});
