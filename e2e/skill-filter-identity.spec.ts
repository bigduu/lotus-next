import { expect, test } from "@playwright/test";
import { installArtifactRuntime, standaloneScenario } from "./support/artifactRuntime.js";
import { selectSettingsCategory, settingsSurface } from "./support/settingsNavigation.ts";

for (const scenario of ["enabled", "disabled", "all", "rejected", "last-result", "navigate", "return", "reopen"] as const) {
  test(`Skill filter identity after a confirmed toggle: ${scenario}`, async ({ page }) => {
    await page.addInitScript(() => {
      localStorage.setItem("bodhi_onboarded_v1", "1");
      localStorage.setItem("lotus_ui_locale_v1", "zh-CN");
    });
    const observation = await installArtifactRuntime(page, standaloneScenario);
    const a = { id: "debug", name: "debug", description: "Inspect a problem", prompt: "Inspect a problem", tool_refs: [] };
    const b = { id: "plan", name: "plan", description: "Prepare a plan", prompt: "Prepare a plan", tool_refs: [] };
    let disabled = scenario === "disabled" ? [a.id, b.id] : scenario === "last-result" ? [b.id] : [];
    const initial = [...disabled];
    const changed = scenario === "disabled" ? [b.id] : scenario === "last-result" ? [a.id, b.id] : [a.id];
    const writes: { base: { skills: { disabled: string[] } }; changes: { skills: { disabled: string[] } } }[] = [];
    let release!: () => void;
    const held = new Promise<void>(resolve => { release = resolve; });
    await page.route("**/api/v1/bamboo/config/sections/tools-skills", async route => {
      if (route.request().method() === "PATCH") {
        const body = route.request().postDataJSON();
        writes.push(body);
        await held;
        if (scenario === "rejected") return route.fulfill({ status: 503, json: { error: "Synthetic refusal" } });
        disabled = body.changes.skills.disabled;
      }
      return route.fulfill({ json: { status: "healthy", data: { skills: { disabled } } } });
    });
    await page.route(url => url.pathname === "/api/v1/skills", route => {
      const params = new URL(route.request().url()).searchParams;
      const entries = [a, b];
      const skills = params.get("include_disabled") === "true" ? entries : entries.filter(skill => !disabled.includes(skill.id));
      return route.fulfill({ json: { skills, total: skills.length,
        management: params.get("include_management") === "true"
          ? { entries: entries.map(skill => ({ ...skill, source: "builtin", availability: "ready" })) } : undefined } });
    });
    await page.goto(standaloneScenario.entryUrl);
    if ((page.viewportSize()?.width ?? 0) < 768) await page.getByRole("button", { name: "菜单", exact: true }).click();
    await page.getByRole("button", { name: "系统设置", exact: true }).click();
    const settings = settingsSurface(page);
    await selectSettingsCategory(settings, "skills", "技能");
    const filter = settings.locator(".skill-filters select").first();
    const status = scenario === "all" || scenario === "disabled" ? scenario : "enabled";
    await filter.selectOption(status);
    const rowA = settings.getByRole("listitem", { includeHidden: true }).filter({ hasText: "debug" });
    const rowB = settings.getByRole("listitem", { includeHidden: true }).filter({ hasText: "plan" });
    const detailA = settings.getByRole("article", { name: "debug" });
    const detailB = settings.getByRole("article", { name: "plan" });
    const skillSwitch = detailA.getByRole("switch");
    const outside = detailA.getByText("此技能已不符合当前筛选条件，仍保留其详情。");
    const receipt = settings.locator(".skill-notice");
    await rowA.getByRole("button").press("Enter");
    await expect(skillSwitch).toBeVisible();
    if (scenario === "disabled") await expect(skillSwitch).not.toBeChecked();
    else await expect(skillSwitch).toBeChecked();
    try {
      await skillSwitch.press("Space");
      await expect.poll(() => writes.length).toBe(1);
      await expect(skillSwitch).toBeFocused();
      if (scenario === "disabled") await expect(skillSwitch).not.toBeChecked();
      else await expect(skillSwitch).toBeChecked();
      expect(disabled).toEqual(initial);
      if (scenario === "return" || scenario === "reopen") {
        const back = detailA.getByRole("button", { name: "返回技能列表" });
        if (await back.isVisible()) {
          if (await page.evaluate(() => navigator.maxTouchPoints > 0)) await back.tap();
          else await back.press("Enter");
        } else {
          await rowA.getByRole("button").focus();
        }
        await expect(rowA.getByRole("button")).toBeFocused();
        if (scenario === "reopen") {
          await rowA.getByRole("button").press("Enter");
          await skillSwitch.focus();
          await expect(skillSwitch).toBeFocused();
        }
      }
      if (scenario === "navigate") {
        const back = detailA.getByRole("button", { name: "返回技能列表" });
        if (await back.isVisible()) await back.click();
        await rowB.getByRole("button").press("Enter");
        await expect(detailB).toBeVisible();
      }
    } finally { release(); }

    if (scenario === "rejected") {
      await expect(receipt.getByRole("alert")).toContainText("保存技能状态失败");
      await expect(skillSwitch).toBeFocused();
      await expect(skillSwitch).toBeChecked();
    } else {
      await expect(receipt.getByRole("status")).toHaveText("技能状态已保存");
      await expect(receipt).toContainText("debug");
      if (scenario === "return") {
        await expect(rowA).toHaveCount(0);
        await expect(settings.locator(".skill-search input")).toBeFocused();
        await expect(detailB).not.toBeVisible();
      } else if (scenario === "navigate") {
        await expect(detailB).toBeVisible();
        await expect(detailB.getByRole("switch")).toBeChecked();
      } else {
        await expect(detailA).toBeVisible();
        await expect(skillSwitch).toBeFocused();
        if (scenario === "disabled") await expect(skillSwitch).toBeChecked();
        else await expect(skillSwitch).not.toBeChecked();
        await page.keyboard.press("Tab");
        await expect(detailA.getByRole("button", { name: "使用说明" })).toBeFocused();
      }
    }
    expect(writes).toEqual([{ base: { skills: { disabled: initial } }, changes: { skills: { disabled: changed } } }]);
    expect(disabled).toEqual(scenario === "rejected" ? initial : changed);
    await expect(filter).toHaveValue(status);

    if (scenario === "enabled" || scenario === "disabled" || scenario === "last-result" || scenario === "reopen") {
      await expect(outside).toBeVisible();
      await expect(rowA).toHaveCount(0);
      if (scenario === "last-result") {
        await expect(rowB).toHaveCount(0);
        const back = detailA.getByRole("button", { name: "返回技能列表" });
        if (await back.isVisible()) {
          await back.click();
          await expect(settings.locator(".skill-search input")).toBeFocused();
          await expect(filter).toHaveValue(status);
        }
        await filter.selectOption("all");
        await rowB.getByRole("button").press("Enter");
        await expect(detailB).toBeVisible();
        await expect(detailA).toHaveCount(0);
        expect(writes).toHaveLength(1);
      } else {
        await receipt.getByRole("button", { name: "撤销" }).click();
        await expect.poll(() => writes.length).toBe(2);
        await expect(receipt.getByRole("status")).toHaveText("技能状态已保存");
        await expect(detailA).toBeVisible();
        await expect(outside).toHaveCount(0);
        await expect(rowA.getByRole("button", { includeHidden: true })).toHaveAttribute("aria-current", "true");
        expect(disabled).toEqual(initial);
        expect(writes[1]).toEqual({ base: { skills: { disabled: changed } }, changes: { skills: { disabled: initial } } });
      }
    } else if (scenario !== "return") {
      await expect(outside).toHaveCount(0);
    }
    expect(observation.pageErrors).toEqual([]);
  });
}
