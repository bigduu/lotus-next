import { expect, test } from "@playwright/test";
import { expectComposerText } from "./support/composer.js";
import { installArtifactRuntime, standaloneScenario } from "./support/artifactRuntime.js";
import { closeSettings, selectSettingsCategory, settingsSurface } from "./support/settingsNavigation.ts";

test("Skill switches keep a stable name, focus and confirmed state", async ({ page }, testInfo) => {
  await page.addInitScript(() => {
    localStorage.setItem("bodhi_onboarded_v1", "1");
    localStorage.setItem("lotus_ui_locale_v1", "zh-CN");
  });
  const observation = await installArtifactRuntime(page, standaloneScenario);
  // Older servers expose the legacy config route only.
  await page.route("**/api/v1/bamboo/config/sections/tools-skills", route => route.fulfill({ status: 404 }));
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
  const debugRow = settings.getByRole("listitem", { includeHidden: true }).filter({ hasText: "debug" });
  const detail = settings.getByRole("article", { name: "debug" });
  const skillSwitch = detail.getByRole("switch");
  const saveStatus = settings.locator(".skill-notice").getByRole("status");

  await page.goto(standaloneScenario.entryUrl);
  await openSkills();
  await debugRow.getByRole("button").click();
  await expect(skillSwitch).toBeChecked();
  await expect(skillSwitch).toHaveAccessibleName("启用 debug");
  await expect(debugRow.getByText("已启用", { exact: true })).toHaveCount(1);
  const back = settings.getByRole("button", { name: "返回技能列表" });
  if (await back.isVisible()) await back.click();
  await search.fill("debug");
  await debugRow.getByRole("button").click();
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
  await expect(settings.locator(".skill-search input")).toHaveValue("debug");
  await expect(saveStatus).toHaveText("技能状态已保存");
  await expect(debugRow.getByText("已禁用", { exact: true })).toHaveCount(1);
  expect(writes).toEqual([{ skills: { disabled: ["debug"] }, model_limits: modelLimits }]);
  await testInfo.attach("skill-disabled", { body: await settings.screenshot(), contentType: "image/png" });

  reject = true;
  await skillSwitch.press("Space");
  await expect(settings.getByRole("alert")).toHaveText("保存技能状态失败");
  await expect(saveStatus).toBeEmpty();
  await expect(skillSwitch).not.toBeChecked();
  await expect(skillSwitch).toHaveAccessibleName("启用 debug");
  await expect(skillSwitch).toBeFocused();
  await expect(settings.locator(".skill-search input")).toHaveValue("debug");
  expect(writes).toHaveLength(2);

  await closeSettings(settings);
  await openSkills();
  await debugRow.getByRole("button").click();
  await expect(skillSwitch).not.toBeChecked();
  await expect(debugRow.getByText("已禁用", { exact: true })).toHaveCount(1);
  await expect(settings.getByRole("alert")).toHaveCount(0);
  reject = false;
  await skillSwitch.press("Space");
  await expect(skillSwitch).toBeChecked();
  await expect(skillSwitch).toHaveAccessibleName("启用 debug");
  await expect(skillSwitch).toBeFocused();
  await expect(saveStatus).toHaveText("技能状态已保存");
  await expect(debugRow.getByText("已启用", { exact: true })).toHaveCount(1);
  expect(writes.slice(1)).toEqual([
    { skills: { disabled: [] }, model_limits: modelLimits },
    { skills: { disabled: [] }, model_limits: modelLimits },
  ]);
  await testInfo.attach("skill-enabled", { body: await settings.screenshot(), contentType: "image/png" });
  await closeSettings(settings);
  await openSkills();
  await debugRow.getByRole("button").click();
  await expect(skillSwitch).toBeChecked();
  await expect(debugRow.getByText("已启用", { exact: true })).toHaveCount(1);
  await expect(saveStatus).toBeEmpty();
  expect(observation.pageErrors).toEqual([]);
});

test("Skill settings show advisory quality without changing what can run", async ({ page }, testInfo) => {
  await page.addInitScript(() => {
    localStorage.setItem("bodhi_onboarded_v1", "1");
    localStorage.setItem("lotus_ui_locale_v1", "zh-CN");
  });
  const observation = await installArtifactRuntime(page, standaloneScenario);
  // Older servers expose the legacy config route only.
  await page.route("**/api/v1/bamboo/config/sections/tools-skills", route => route.fulfill({ status: 404 }));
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
  const detail = settings.getByRole("article");
  const qualityTab = detail.getByRole("button", { name: "评分与建议" });
  const back = detail.getByRole("button", { name: "返回技能列表" });
  await expect(draft.getByText("仅查看")).toBeVisible();
  await draft.getByRole("button").click();
  await expect(detail.getByText(/当前只有目录信息/)).toBeVisible();
  await expect(detail.getByRole("switch")).toHaveCount(0);
  await expect(detail.getByRole("button", { name: "应用到对话" })).toHaveCount(0);
  if (await back.isVisible()) await back.click();
  await expect(report.getByText("沿用上一版本")).toBeVisible();
  await report.getByRole("button").click();
  await expect(detail.getByRole("switch")).not.toBeChecked();
  await expect(detail.getByRole("button", { name: "应用到对话" })).toBeDisabled();
  await qualityTab.click();
  await expect(detail.getByText("待评估")).toBeVisible();
  if (await back.isVisible()) await back.click();
  await outline.getByRole("button").click();
  await expect(detail.getByRole("switch")).toBeChecked();
  await qualityTab.click();
  await expect(detail.getByText("质量参考 20/100")).toBeVisible();
  await expect(settings.getByRole("alert")).toHaveCount(0);
  const summary = detail.locator("summary");
  await summary.press("Enter");
  await expect(detail.getByText("添加检查结果的步骤。", { exact: false })).toBeVisible();
  expect(await detail.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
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
  await expect(detail.getByRole("switch")).toBeChecked();
  expect(reads).toBe(3);
  expect(writes).toBe(0);
  expect(observation.pageErrors).toEqual([]);
});

test("An app skill is previewed, added off, enabled, applied to the draft and replaced explicitly", async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem("bodhi_onboarded_v1", "1");
    localStorage.setItem("lotus_ui_locale_v1", "zh-CN");
    localStorage.setItem("lotus_next_last_session", "all-surface-session");
  });
  const runtime = await installArtifactRuntime(page, standaloneScenario, [], { bootstrapRequestState: "local_bypass" });
  const review = { id: "review", name: "review", description: "Check changes", prompt: "Review all changes.", tool_refs: [] };
  const app = { id: "app-docs", name: "app-docs", description: "Look up documents", prompt: "Summarize the results.",
    tool_refs: ["mcp__docs__read"], metadata: { lotus_mcp_server: "docs" } };
  const config = { transport: { type: "stdio", command: "private-command" } };
  let installed = false;
  let disabled = ["unrelated"];
  const writes: unknown[] = [];
  const imports: unknown[] = [];
  let promptChanged = false;
  await page.route("**/api/v1/mcp/servers", r => r.fulfill({ json: { servers: [
    { id: "docs", enabled: true, status: "ready", config },
  ] } }));
  await page.route("**/api/v1/mcp/servers/docs/tools", r => r.fulfill({ json: { tools: [
    { alias: "mcp__docs__read", server_id: "docs", original_name: "read" },
  ] } }));
  await page.route("**/api/v1/bamboo/config/sections/tools-skills", r => {
    if (r.request().method() === "PATCH") {
      const body = r.request().postDataJSON();
      writes.push(body);
      disabled = body.changes.skills.disabled;
    }
    return r.fulfill({ json: { status: "healthy", data: { skills: { disabled, skill_over_mcp: { enabled: true, servers: ["docs"] } } } } });
  });
  await page.route(url => url.pathname === "/api/v1/skills", r => {
    const management = new URL(r.request().url()).searchParams.get("include_management") === "true";
    const rows = installed ? [review, app] : [review];
    const skills = management ? rows : rows.filter(s => !disabled.includes(s.id)).map(s =>
      promptChanged ? { ...s, prompt: "Externally edited" } : s);
    return r.fulfill({ json: { skills, total: skills.length, management: management ? {
      entries: rows.map(s => ({ ...s, source: s === app ? "user" : "builtin", availability: "ready" })),
    } : undefined } });
  });
  await page.route("**/api/v1/skills/import/preview", r => {
    imports.push(r.request().postDataJSON());
    return r.fulfill({ json: { skill: app } });
  });
  await page.route("**/api/v1/skills/import", r => {
    const body = r.request().postDataJSON();
    imports.push(body);
    installed = true;
    if (!body.enabled) disabled.push(app.id);
    return r.fulfill({ json: { skill: app } });
  });
  const settings = settingsSurface(page);
  const open = async () => {
    if ((page.viewportSize()?.width ?? 0) < 768) await page.getByRole("button", { name: "菜单", exact: true }).click();
    await page.getByRole("button", { name: "系统设置", exact: true }).click();
    await selectSettingsCategory(settings, "skills", "技能");
  };
  const editor = page.locator("#lotus-message-input");
  const draft = "保留已有的草稿内容";
  const select = (id: string) => settings.getByRole("listitem").filter({ hasText: id }).getByRole("button").click();
  const detail = settings.getByRole("article");
  const apply = detail.getByRole("button", { name: "应用到对话" });
  const dialog = page.getByRole("dialog");
  const back = settings.getByRole("button", { name: "返回技能列表" });
  await page.goto(standaloneScenario.entryUrl);
  await expect(page.getByRole("banner")).toContainText("All-surface acceptance");
  await editor.fill(draft);
  await open();
  await settings.getByRole("button", { name: "添加技能" }).click();
  await dialog.getByRole("button", { name: /从应用添加/ }).click();
  await dialog.getByRole("checkbox").check();
  await dialog.getByRole("button", { name: "下一步" }).click();
  const markdown = await dialog.getByRole("textbox", { name: "SKILL.md 内容" }).inputValue();
  expect(markdown).toContain('allowed-tools: ["mcp__docs__read"]');
  expect(markdown).toContain("`bamboo mcp skill docs`");
  expect(markdown).toContain("`mcp__docs__read` (`read`)");
  expect(markdown).not.toContain("private-command");
  await dialog.getByRole("button", { name: "预览" }).click();
  await expect(dialog.getByRole("checkbox", { name: "添加后启用" })).not.toBeChecked();
  await expect(dialog.getByText("read", { exact: true })).toHaveAttribute("title", "mcp__docs__read");
  expect(installed).toBe(false);
  await dialog.getByRole("button", { name: "添加", exact: true }).click();
  await expect(dialog).toHaveCount(0);
  await expect(detail.getByRole("heading", { name: app.id, exact: true })).toBeVisible();
  await expect(apply).toBeDisabled();
  await expect(detail.getByText("read", { exact: true })).toHaveAttribute("title", "mcp__docs__read");
  expect(imports).toEqual([{ id: app.id, markdown }, { id: app.id, markdown, enabled: false }]);
  await detail.getByRole("button", { name: "指令原文" }).click();
  await expect(detail.locator("pre")).toHaveText(app.prompt);
  await detail.getByRole("switch").click();
  await expect(apply).toBeEnabled();
  expect(writes).toEqual([{ base: { skills: { disabled: ["unrelated", app.id] } }, changes: { skills: { disabled: ["unrelated"] } } }]);
  await settings.getByRole("button", { name: "撤销" }).click();
  await expect(apply).toBeDisabled();
  await expect(detail.getByRole("switch")).not.toBeChecked();
  if (await back.isVisible()) await back.click();
  await settings.getByRole("combobox", { name: "全部来源" }).selectOption("user");
  await expect(settings.getByRole("listitem")).toHaveCount(1);
  await settings.getByRole("combobox", { name: "全部来源" }).selectOption("app:docs");
  await settings.getByRole("combobox", { name: "全部状态" }).selectOption("disabled");
  await expect(settings.getByRole("listitem")).toHaveCount(1);
  await select(app.id);
  await detail.getByRole("switch").click();
  await expect(detail.getByText("此技能已不符合当前筛选条件，仍保留其详情。")).toBeVisible();
  await expect(detail.getByRole("heading", { name: app.id, exact: true })).toBeVisible();
  // The detail stays on this Skill even after its row exits the status filter.
  if (await back.isVisible()) await back.click();
  await expect(settings.getByRole("button", { name: "清除筛选" })).toBeVisible();
  await settings.getByRole("button", { name: "清除筛选" }).click();
  if (await back.isVisible()) await back.click();
  await select(app.id);
  promptChanged = true;
  await apply.click();
  await expect(settings.getByRole("alert")).toContainText("技能或对话可能已变化");
  promptChanged = false;
  await apply.click();
  await expect(settings).toHaveCount(0);
  await expect(editor).toBeFocused();
  await expectComposerText(editor, draft);
  const composer = page.locator("[data-composer-surface]");
  await expect(composer).toContainText(app.id);
  await open();
  await select("review");
  await apply.click();
  await expect(dialog).toContainText("替换草稿中的技能");
  await dialog.getByRole("button", { name: "取消" }).click();
  await expect(detail).toBeVisible();
  await apply.click();
  await dialog.getByRole("button", { name: "替换", exact: true }).click();
  await expect(settings).toHaveCount(0);
  await expect(composer).toContainText("review");
  await expect(composer).not.toContainText(app.id);
  await expectComposerText(editor, draft);
  await open();
  await select("review");
  await detail.getByRole("switch").click();
  await expect(detail.getByRole("switch")).not.toBeChecked();
  await closeSettings(settings);
  await expect(composer.getByRole("button", { name: "移除技能" })).toHaveCount(0);
  await expectComposerText(editor, draft);
  expect(runtime.httpRequests.filter(r => r.method === "POST" && new URL(r.url).pathname === "/api/v1/chat")).toHaveLength(0);
  expect(runtime.pageErrors).toEqual([]);
});
