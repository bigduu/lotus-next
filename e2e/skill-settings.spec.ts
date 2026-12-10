import { expect, test } from "@playwright/test";
import { installArtifactRuntime, standaloneScenario } from "./support/artifactRuntime.js";
import { closeSettings, selectSettingsCategory, settingsSurface } from "./support/settingsNavigation.ts";

test("Skill switches keep a stable name, focus and confirmed state", async ({ page }, testInfo) => {
  await page.addInitScript(() => {
    localStorage.setItem("bodhi_onboarded_v1", "1");
    localStorage.setItem("lotus_ui_locale_v1", "zh-CN");
  });
  const observation = await installArtifactRuntime(page, standaloneScenario);
  const debug = { id: "debug", name: "debug", description: "Inspect a problem", prompt: "", tool_refs: [] };
  const plan = { id: "plan", name: "plan", description: "Prepare a plan", prompt: "", tool_refs: [] };
  const modelLimits = [{ model_pattern: "fixture-model", max_context_tokens: 32_000 }];
  let disabled: string[] = [];
  let reject = false;
  const writes: unknown[] = [];
  let releaseFirstSave!: () => void;
  const firstSave = new Promise<void>((resolve) => { releaseFirstSave = resolve; });
  await page.route((url) => url.origin === standaloneScenario.origin && url.pathname === "/api/v1/skills", (route) => {
    const includeDisabled = new URL(route.request().url()).searchParams.get("include_disabled") === "true";
    const skills = includeDisabled || !disabled.includes(debug.id) ? [debug, plan] : [plan];
    return route.fulfill({ json: { skills, total: skills.length } });
  });
  await page.route("**/api/v1/bamboo/config", async (route) => {
    if (route.request().method() === "POST") {
      const body = route.request().postDataJSON() as { skills: { disabled: string[] } };
      writes.push(body);
      if (writes.length === 1) await firstSave;
      if (reject) return route.fulfill({ status: 503, json: { error: "fixture refused the update" } });
      disabled = body.skills.disabled;
    }
    return route.fulfill({ json: { proxy_auth_mode: "auto", skills: { disabled }, model_limits: modelLimits } });
  });
  const settings = settingsSurface(page);
  const openSkills = async () => {
    if ((page.viewportSize()?.width ?? 0) < 768) {
      await page.getByRole("button", { name: "菜单", exact: true }).click();
    }
    await page.getByRole("button", { name: "系统设置", exact: true }).click();
    await selectSettingsCategory(settings, "skills", "技能");
  };
  const search = settings.getByRole("textbox", { name: "搜索技能(名称 / 描述 / 工具)", exact: true });
  const debugRow = settings.getByRole("listitem").filter({ hasText: "debug" });
  const skillSwitch = debugRow.getByRole("switch");
  const saveStatus = debugRow.getByRole("status");

  await page.goto(standaloneScenario.entryUrl);
  await openSkills();
  await expect(skillSwitch).toBeChecked();
  await expect(skillSwitch).toHaveAccessibleName("启用 debug");
  await expect(debugRow.getByText("已启用", { exact: true })).toBeVisible();
  await search.fill("debug");
  await expect(settings.getByText("plan", { exact: true })).toHaveCount(0);

  try {
    await skillSwitch.press("Space");
    await expect.poll(() => writes.length).toBe(1);
    await expect(skillSwitch).toBeFocused();
    await expect(skillSwitch).toBeChecked();
    await expect(saveStatus).toBeEmpty();
    await skillSwitch.press("Space");
  } finally {
    releaseFirstSave();
  }
  await expect(skillSwitch).not.toBeChecked();
  await expect(skillSwitch).toHaveAccessibleName("启用 debug");
  await expect(skillSwitch).toBeFocused();
  await expect(search).toHaveValue("debug");
  await expect(saveStatus).toHaveText("技能状态已保存");
  await expect(debugRow.getByText("已禁用", { exact: true })).toBeVisible();
  expect(writes).toEqual([{ skills: { disabled: ["debug"] }, model_limits: modelLimits }]);
  await testInfo.attach("skill-disabled", { body: await settings.screenshot(), contentType: "image/png" });

  reject = true;
  await skillSwitch.press("Space");
  await expect(debugRow.getByRole("alert")).toHaveText("保存技能状态失败");
  await expect(saveStatus).toBeEmpty();
  await expect(skillSwitch).not.toBeChecked();
  await expect(skillSwitch).toHaveAccessibleName("启用 debug");
  await expect(skillSwitch).toBeFocused();
  await expect(search).toHaveValue("debug");
  expect(writes).toHaveLength(2);

  await closeSettings(settings);
  await openSkills();
  await expect(skillSwitch).not.toBeChecked();
  await expect(debugRow.getByText("已禁用", { exact: true })).toBeVisible();
  await expect(debugRow.getByRole("alert")).toHaveCount(0);
  reject = false;
  await skillSwitch.press("Space");
  await expect(skillSwitch).toBeChecked();
  await expect(skillSwitch).toHaveAccessibleName("启用 debug");
  await expect(skillSwitch).toBeFocused();
  await expect(saveStatus).toHaveText("技能状态已保存");
  await expect(debugRow.getByText("已启用", { exact: true })).toBeVisible();
  expect(writes.slice(1)).toEqual([
    { skills: { disabled: [] }, model_limits: modelLimits },
    { skills: { disabled: [] }, model_limits: modelLimits },
  ]);
  await testInfo.attach("skill-enabled", { body: await settings.screenshot(), contentType: "image/png" });
  await closeSettings(settings);
  await openSkills();
  await expect(skillSwitch).toBeChecked();
  await expect(debugRow.getByText("已启用", { exact: true })).toBeVisible();
  await expect(saveStatus).toBeEmpty();
  expect(observation.pageErrors).toEqual([]);
});
