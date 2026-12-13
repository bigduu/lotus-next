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

test("Skill settings show advisory quality without changing what can run", async ({ page }, testInfo) => {
  await page.addInitScript(() => {
    localStorage.setItem("bodhi_onboarded_v1", "1");
    localStorage.setItem("lotus_ui_locale_v1", "zh-CN");
  });
  const observation = await installArtifactRuntime(page, standaloneScenario);
  const ready = { id: "outline", name: "写作提纲", description: "按主题整理段落", prompt: "", tool_refs: [] };
  const retained = { ...ready, id: "report", name: "编辑报告", description: "检查报告中的数据" };
  const quality = { score_version: 1, state: "rated", score: 20, suggestions: [
    { code: "follow_up", message: "添加检查结果的步骤。", location: "步骤" },
  ] };
  const entries = [
    { ...ready, availability: "ready", quality },
    { ...retained, availability: "retained", quality: { ...quality, state: "unavailable", score: null, suggestions: [] } },
    { id: "style", name: "写作风格", description: "规范文章用词", availability: "view_only", quality: { ...quality, score: 100, suggestions: [] } },
  ];
  let reads = 0;
  let writes = 0;
  let fail = false;
  await page.route("**/api/v1/bamboo/config", (route) => {
    if (route.request().method() !== "GET") writes++;
    return route.fulfill({ json: { proxy_auth_mode: "auto", skills: { disabled: ["report"] } } });
  });
  await page.route((url) => url.origin === standaloneScenario.origin && url.pathname === "/api/v1/skills", (route) => {
    const params = new URL(route.request().url()).searchParams;
    if (params.get("include_disabled") !== "true") {
      return route.fulfill({ json: { skills: [ready], total: 1 } });
    }
    reads++;
    if (fail) return route.fulfill({ status: 400, json: { error: "refresh failed" } });
    const management = params.get("include_management") === "true" ? { revision: 1, total: entries.length, entries } : undefined;
    return route.fulfill({ json: { skills: [ready, retained], total: 2, management } });
  });
  await page.goto(standaloneScenario.entryUrl);
  if ((page.viewportSize()?.width ?? 0) < 768) {
    await page.getByRole("button", { name: "菜单", exact: true }).click();
  }
  await page.getByRole("button", { name: "系统设置", exact: true }).click();
  const settings = settingsSurface(page);
  await selectSettingsCategory(settings, "skills", "技能");
  const rows = settings.getByRole("listitem");
  const draft = rows.filter({ hasText: "写作风格" });
  const report = rows.filter({ hasText: "编辑报告" });
  const outline = rows.filter({ hasText: "写作提纲" });
  await expect(draft.getByText("仅查看")).toBeVisible();
  await expect(draft.getByRole("switch")).toHaveCount(0);
  await expect(report.getByText("沿用上一版本")).toBeVisible();
  await expect(report.getByText("待评估")).toBeVisible();
  await expect(report.getByRole("switch")).not.toBeChecked();
  await expect(outline.getByRole("switch")).toBeChecked();
  await expect(outline.getByText("质量参考 20/100")).toBeVisible();
  await expect(settings.getByRole("alert")).toHaveCount(0);
  const summary = outline.locator("summary");
  await summary.press("Enter");
  await expect(outline.getByText("添加检查结果的步骤。", { exact: false })).toBeVisible();
  expect(await outline.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
  await testInfo.attach("skill-quality", { body: await settings.screenshot(), contentType: "image/png" });
  const refresh = settings.getByRole("button", { name: "刷新", exact: true });
  fail = true;
  await refresh.click();
  await expect(settings.getByRole("alert")).toBeVisible();
  await expect(summary).toBeVisible();
  fail = false;
  await refresh.click();
  await expect(refresh).toBeEnabled();
  await expect(settings.getByRole("alert")).toHaveCount(0);
  await expect(outline.getByRole("switch")).toBeChecked();
  expect(reads).toBe(3);
  expect(writes).toBe(0);
  expect(observation.pageErrors).toEqual([]);
});
