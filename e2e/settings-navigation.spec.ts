import { expect, test, type Page } from "@playwright/test";
import { readFileSync } from "node:fs";
import { installArtifactRuntime, standaloneScenario } from "./support/artifactRuntime.js";
import { closeSettings, selectSettingsCategory, settingsSurface } from "./support/settingsNavigation.ts";

for (const outcome of ["slow", "failed"] as const) {
  test(`the Settings page keeps a usable frame during a ${outcome} feature import`, async ({ page }) => {
    await page.addInitScript(() => {
      localStorage.setItem("bodhi_onboarded_v1", "1");
      localStorage.setItem("lotus_ui_locale_v1", "zh-CN");
    });
    const observation = await installArtifactRuntime(page, standaloneScenario);
    const assets = JSON.parse(readFileSync("dist/asset-manifest.json", "utf8")) as Record<string, { file: string; isDynamicEntry?: boolean }>;
    const settingsAsset = assets["src/solid/settings/SettingsPage.tsx"];
    expect(settingsAsset?.isDynamicEntry).toBe(true);
    let release!: () => void;
    const held = new Promise<void>((resolve) => { release = resolve });
    let requested = 0;
    let navigations = 0;
    page.on("request", (request) => { if (request.isNavigationRequest() && request.frame() === page.mainFrame()) navigations += 1 });
    await page.route(`**/${settingsAsset.file}`, async (route) => {
      requested += 1;
      await held;
      if (outcome === "failed") await route.abort("failed");
      else await route.fallback();
    });
    const open = async () => {
      if ((page.viewportSize()?.width ?? 0) < 768) {
        await page.getByRole("button", { name: "菜单", exact: true }).click();
      }
      await page.getByRole("button", { name: "系统设置", exact: true }).click();
    };
    const settings = settingsSurface(page);
    try {
      await page.goto(standaloneScenario.entryUrl);
      await expect(page.getByRole("textbox", { name: "消息", exact: true })).toBeVisible();
      expect(requested).toBe(0);
      await open();
      const title = settings.getByRole("heading", { name: "系统设置", exact: true });
      await expect(title).toBeFocused();
      await expect(settings.getByRole("status")).toContainText("正在加载设置");
      await expect.poll(() => requested).toBe(1);
      const originalTitle = await title.elementHandle();
      release();
      if (outcome === "failed") {
        await expect(settings.getByRole("alert")).toContainText("设置加载失败");
        await expect(settings.getByRole("alert")).not.toContainText(settingsAsset.file);
        await closeSettings(settings);
        await expect(page.getByRole("textbox", { name: "消息", exact: true })).toBeVisible();
      } else {
        await expect(settings.getByRole("heading", { name: "通用", exact: true })).toBeVisible();
        expect(await title.evaluate((current, original) => current === original, originalTitle)).toBe(true);
        await selectSettingsCategory(settings, "providers", "提供方");
        await closeSettings(settings);
        await open();
        await expect(settings.getByRole("heading", { name: "提供方", exact: true })).toBeVisible();
      }
      expect(requested).toBe(1);
      expect(navigations).toBe(1);
      expect(observation.pageErrors).toEqual([]);
    } finally {
      release();
    }
  });
}

test("automatic interactive answers can be turned off without losing the manual command", async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem("bodhi_onboarded_v1", "1");
    localStorage.setItem("lotus_ui_locale_v1", "zh-CN");
  });
  const observation = await installArtifactRuntime(page, standaloneScenario);
  await page.goto(standaloneScenario.entryUrl);
  const settings = settingsSurface(page);
  const open = async () => {
    if ((page.viewportSize()?.width ?? 0) < 768) {
      await page.getByRole("button", { name: "菜单", exact: true }).click();
    }
    await page.getByRole("button", { name: "系统设置", exact: true }).click();
    await selectSettingsCategory(settings, "prompts", "提示词");
  };
  await open();
  const toggle = settings.getByRole("switch", { name: "自动使用交互式回答" });
  await expect(toggle).toBeChecked();
  await toggle.click();
  await expect(toggle).not.toBeChecked();
  await closeSettings(settings);
  await page.reload();
  await open();
  await expect(toggle).not.toBeChecked();
  await closeSettings(settings);
  const editor = page.locator('[data-composer-editor][contenteditable="true"]').first();
  await editor.fill("/ui compare orders");
  await page.getByRole("button", { name: "发送消息", exact: true }).click();
  await expect(editor).toContainText("lotus-ui");
  await expect(editor).toContainText("compare orders");
  expect(observation.pageErrors).toEqual([]);
});

test("real-lane Settings helpers navigate the built page and responsive categories", async ({ page }, testInfo) => {
  await page.addInitScript(() => {
    localStorage.setItem("bodhi_onboarded_v1", "1");
    localStorage.setItem("lotus_ui_locale_v1", "zh-CN");
  });
  const observation = await installArtifactRuntime(page, standaloneScenario);
  await page.route("**/api/v1/mcp/servers", (route) => route.fulfill({ json: { servers: [] } }));
  await page.goto(standaloneScenario.entryUrl);
  const composer = page.getByRole("textbox", { name: "消息", exact: true });
  await expect(composer).toBeVisible();
  await expect(
    page.getByRole("button", { name: /^模型与推理强度 · .+$/ })
      .getByText("fixture-model", { exact: true }),
  ).toBeVisible();
  if ((page.viewportSize()?.width ?? 0) < 768) {
    await page.getByRole("button", { name: "菜单", exact: true }).click();
  }
  await page.getByRole("button", { name: "系统设置", exact: true }).click();
  const settings = settingsSurface(page);
  await expect(settings).toBeVisible();
  await expect(settingsSurface(page, "dialog")).toHaveCount(0);
  const header = settings.locator("header");
  const title = header.getByRole("heading", { name: "系统设置", exact: true });
  const back = header.getByRole("button", { name: "返回聊天", exact: true });
  await expect(title).toHaveCSS("font-size", (page.viewportSize()?.width ?? 0) >= 640 ? "18px" : "16px");
  await expect(header).toHaveCSS("height", "64px");
  await expect(header).toHaveCSS("border-bottom-width", "0px");
  const backBounds = (await back.boundingBox())!;
  expect((await title.boundingBox())!.x).toBeGreaterThan(backBounds.x + backBounds.width);
  await expect(settings.getByRole("heading", { name: "默认模型", exact: true })).toBeVisible();
  const preferences = settings.locator(".settings-preferences").first();
  await expect(preferences).toHaveCSS("border-top-width", "0px");
  await expect(preferences).toHaveCSS("box-shadow", "none");
  await expect(settings.locator(".settings-row + .settings-row").first()).toHaveCSS("border-top-width", "0px");
  await expect(settings.locator(".settings-preferences + .settings-preferences").first()).toHaveCSS("border-top-width", "1px");
  await expect(settings.locator(".settings-label + .settings-description").first()).toHaveCSS("font-size", "14px");
  const alignment = await settings.locator(".settings-general").evaluate((general) => {
    const labels = Array.from(general.querySelectorAll(".settings-label"));
    const starts = Array.from(general.querySelectorAll(
      ".settings-label, .settings-label + .settings-description, .settings-color-details summary",
    ), element => {
      const text = Array.from(element.childNodes).find(node => node.nodeType === Node.TEXT_NODE && node.textContent?.trim());
      const range = document.createRange();
      range.selectNodeContents(text!);
      return range.getBoundingClientRect().left;
    });
    const centers = labels.map(label => {
      const icon = label.querySelector("svg")!.getBoundingClientRect();
      const row = label.getBoundingClientRect();
      return Math.abs(icon.top + icon.height / 2 - row.top - row.height / 2);
    });
    return { spread: Math.max(...starts) - Math.min(...starts), offset: Math.max(...centers) };
  });
  expect(alignment.spread).toBeLessThanOrEqual(1);
  expect(alignment.offset).toBeLessThanOrEqual(1);
  const categoryOptions = await settings.locator("#settings-category option").evaluateAll((options) =>
    options.map((option) => option.getAttribute("value")));
  expect(new Set(categoryOptions).size).toBe(categoryOptions.length);
  expect(categoryOptions).toEqual(expect.arrayContaining(["retry", "providers"]));
  expect(categoryOptions).not.toContain("model-limits");
  expect(categoryOptions).not.toContain("workflows");
  await expect(settings.locator("nav.settings-nav").getByRole("button", { name: "网络重试", includeHidden: true })).toHaveCount(1);
  await expect(settings.getByRole("button", { name: /^(Workflow|Workflow[s]|工作流)$/ })).toHaveCount(0);
  await expect(composer).toBeHidden();
  await expect(settings.locator("#settings-category")).toBeVisible({
    visible: (page.viewportSize()?.width ?? 0) < 768,
  });
  await selectSettingsCategory(settings, "providers", "提供方");
  await expect(settings.getByRole("heading", { name: "提供方", exact: true })).toBeVisible();
  await expect(settings.getByRole("combobox", { name: "对话(必填)模型", exact: true })).toHaveValue("fixture-model");
  await expect(settings.locator(".provider-defaults")).toHaveCSS("box-shadow", "none");
  await expect(settings.locator(".provider-defaults")).toHaveCSS("border-top-width", "1px");
  await settings.getByRole("button", { name: "新增", exact: true }).click();
  await settings.locator('[data-provider-preset="anthropic"]').click();
  const providerType = settings.getByRole("combobox", { name: "提供方类型", exact: true });
  await providerType.click();
  const selectContent = page.locator('[data-slot="select-content"]');
  await expect(selectContent).toBeVisible();
  await page.getByRole("option", { name: "OpenAI", exact: true }).click();
  await expect(providerType).toHaveText("OpenAI");
  await expect(selectContent).toHaveCount(0);
  await settings.getByRole("button", { name: "上一步", exact: true }).click();
  await page.getByRole("dialog").getByRole("button", { name: "放弃更改", exact: true }).click();
  await selectSettingsCategory(settings, "mcp", "MCP");
  await expect(settings.getByRole("heading", { name: "MCP 应用", exact: true })).toBeVisible();
  await settings.getByRole("button", { name: "管理 Skill over MCP", exact: true }).click();
  const skillMode = page.getByRole("dialog").getByRole("switch", { name: "Skill over MCP", exact: true });
  await expect(skillMode).toBeVisible();
  await expect(skillMode).not.toBeChecked();
  await page.getByRole("dialog").getByRole("button", { name: "完成", exact: true }).click();
  await expect(settings.getByRole("button", { name: "添加应用", exact: true })).toBeEnabled();
  await selectSettingsCategory(settings, "general", "通用");
  await expect(settings.getByRole("heading", { name: "通用", exact: true })).toBeVisible();
  if (testInfo.project.name === "desktop-chromium") {
    await testInfo.attach("settings-categories", {
      body: await settings.screenshot(),
      contentType: "image/png",
    });
  }
  await closeSettings(settings);
  await expect(composer).toBeVisible();
  expect(observation.errorResponses).toEqual([]);
  expect(observation.pageErrors).toEqual([]);
});

test("appearance previews follow the selected colors and remember a keyboard choice", async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem("bodhi_onboarded_v1", "1");
    localStorage.setItem("lotus_ui_locale_v1", "zh-CN");
  });
  const observation = await installArtifactRuntime(page, standaloneScenario);
  await page.goto(standaloneScenario.entryUrl + "#settings/general");
  const settings = settingsSurface(page);
  const appearance = settings.getByRole("group", { name: "外观", exact: true });
  const light = appearance.getByRole("button", { name: "浅色", exact: true });
  const dark = appearance.getByRole("button", { name: "深色", exact: true });
  const system = appearance.getByRole("button", { name: "跟随系统", exact: true });
  for (const option of [light, dark, system]) {
    await expect(option).toBeInViewport({ ratio: 1 });
  }
  await expect(system).toHaveAttribute("aria-pressed", "true");
  const preview = light.locator(".settings-theme-preview");
  const initial = await preview.screenshot({ animations: "disabled" });
  await settings.getByRole("button", { name: "蓝色", exact: true }).click();
  const accented = await preview.screenshot({ animations: "disabled" });
  expect(accented.equals(initial)).toBe(false);
  await settings.getByRole("button", { name: "雾蓝", exact: true }).click();
  expect((await preview.screenshot({ animations: "disabled" })).equals(accented)).toBe(false);
  await light.press("Enter");
  await expect(page.locator("html")).not.toHaveClass(/\bdark\b/);
  await page.keyboard.press("Tab");
  await expect(dark).toBeFocused();
  await page.keyboard.press("Space");
  await expect(page.locator("html")).toHaveClass(/\bdark\b/);
  await page.reload();
  await expect(dark).toHaveAttribute("aria-pressed", "true");
  await expect(system).toHaveAttribute("aria-pressed", "false");
  expect(observation.pageErrors).toEqual([]);
});

test("open-access guests can change local settings without loading owner controls", async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(Notification, "permission", { value: "granted" });
    localStorage.setItem("bodhi_onboarded_v1", "1");
    localStorage.setItem("lotus_ui_locale_v1", "zh-CN");
    localStorage.setItem("copilot_ui_theme_v1", "system");
    localStorage.setItem("lotus_experience_mode_v1", "advanced");
  });
  const observation = await installArtifactRuntime(page, standaloneScenario, [], {
    bootstrapRequestState: "unauthenticated",
  });
  // The chat shell loads its configuration independently of the composer.
  await Promise.all([
    page.waitForResponse((response) => response.request().method() === "GET"
      && response.url() === standaloneScenario.origin + "/api/v1/bamboo/config"
      && response.ok()),
    page.goto(standaloneScenario.entryUrl),
  ]);
  await expect(page.getByRole("textbox", { name: "消息", exact: true })).toBeVisible();
  const earlierRequests = observation.apiUrls.length;
  if ((page.viewportSize()?.width ?? 0) < 768) {
    await page.getByRole("button", { name: "菜单", exact: true }).click();
  }
  await page.getByRole("button", { name: "系统设置", exact: true }).click();
  const settings = settingsSurface(page);
  const categories = settings.locator("#settings-category option");
  await expect(categories).toHaveCount(3);
  expect(await categories.evaluateAll((options) => options.map((option) => option.getAttribute("value"))))
    .toEqual(["general", "notifications", "system"]);
  await expect(settings.getByRole("heading", { name: "默认模型", exact: true })).toHaveCount(0);

  await expect(settings.locator(".settings-nav-item[aria-current=page]")).toHaveCSS("border-radius", "10px");
  await expect(settings.locator("#app-language")).toHaveCSS("border-radius", "10px");
  await expect(settings.locator(".settings-choice[aria-pressed=true]", { hasText: "跟随系统" }))
    .toHaveCSS("border-radius", "10px");

  await selectSettingsCategory(settings, "system", "系统");
  await expect(settings.getByText("前端版本", { exact: true })).toBeVisible();
  await expect(settings.getByRole("button", { name: "清除本地缓存", exact: true })).toBeVisible();
  const vdi = settings.getByRole("switch", { name: "图形兼容模式", exact: true });
  await vdi.check();
  await expect(page.locator("body")).toHaveAttribute("data-vdi-safe", "true");
  await expect(settings.getByRole("button", { name: "重置应用", exact: true })).toHaveCount(0);
  await expect(settings.locator(".settings-panel")).not.toContainText(/服务器访问|维护与重置|Auto Dream|图片回退/);
  await expect(settings.getByRole("region", { name: "Tailscale 远程访问" })).toHaveCount(0);

  await selectSettingsCategory(settings, "notifications", "通知");
  const reminder = settings.getByRole("switch", { name: "任务完成提醒", exact: true });
  await reminder.click();
  await expect(reminder).toBeChecked();
  await expect(settings.getByRole("button", { name: "发送测试通知", exact: true })).toBeVisible();
  await expect(settings.getByRole("region", { name: "通知偏好(服务端)" })).toHaveCount(0);
  await expect(settings.getByRole("region", { name: "通知渠道" })).toHaveCount(0);

  await selectSettingsCategory(settings, "system", "系统");
  await expect(vdi).toBeChecked();
  await selectSettingsCategory(settings, "notifications", "通知");
  await expect(reminder).toBeChecked();
  const ownerEndpoints = new Set([
    "/api/v1/bamboo/config",
    "/api/v1/bamboo/access/status",
    "/api/v1/bamboo/tailscale",
    "/api/v1/bamboo/config/notifications",
    "/api/v1/notifications/preferences",
  ]);
  const ownerRequests = observation.apiUrls.slice(earlierRequests)
    .filter((request) => ownerEndpoints.has(new URL(request).pathname));
  expect(ownerRequests).toEqual([]);
  expect(observation.errorResponses).toEqual([]);
  expect(observation.pageErrors).toEqual([]);
});

test("owners can save and reset local Sub-agent time limits", async ({ page }, testInfo) => {
  await page.addInitScript(() => {
    localStorage.setItem("bodhi_onboarded_v1", "1");
    localStorage.setItem("lotus_ui_locale_v1", "zh-CN");
    localStorage.setItem("lotus_experience_mode_v1", "advanced");
  });
  await installArtifactRuntime(page, standaloneScenario);
  let subagents: Record<string, number | null> = { max_concurrent: 6 };
  const writes: Record<string, number | null>[] = [];
  let memoryConfig = { auto_dream_interval_secs: 1800 };
  await page.route("**/api/v1/bamboo/config", (route) => {
    expect(route.request().method()).toBe("GET");
    return route.fulfill({ json: { subagents, memory: memoryConfig } });
  });
  await page.route("**/api/v1/bamboo/config/sections/subagents", (route) => {
    expect(route.request().method()).toBe("PATCH");
    const { base, changes } = route.request().postDataJSON();
    expect(base).toEqual(Object.fromEntries(Object.keys(changes).map((key) => [key, subagents[key] ?? null])));
    writes.push(changes);
    subagents = Object.fromEntries(Object.entries({ ...subagents, ...changes })
      .filter(([, value]) => value !== null)) as Record<string, number | null>;
    return route.fulfill({ json: { data: subagents, revision: writes.length } });
  });
  await page.route("**/api/v1/bamboo/config/sections/memory", (route) => {
    expect(route.request().method()).toBe("PATCH");
    const { base, changes } = route.request().postDataJSON();
    expect(base).toEqual(memoryConfig);
    memoryConfig = { ...memoryConfig, ...changes };
    return route.fulfill({ json: { data: memoryConfig, revision: 1 } });
  });

  await page.goto(standaloneScenario.entryUrl);
  if ((page.viewportSize()?.width ?? 0) < 768) {
    await page.getByRole("button", { name: "菜单", exact: true }).click();
  }
  await page.getByRole("button", { name: "系统设置", exact: true }).click();
  const settings = settingsSurface(page);
  await selectSettingsCategory(settings, "system", "系统");
  const section = settings.getByRole("region", { name: "子代理", exact: true });
  const total = section.getByRole("textbox", { name: "总时限（秒）", exact: true });
  const idle = section.getByRole("textbox", { name: "空闲时限（秒）", exact: true });
  const save = section.getByRole("button", { name: "保存", exact: true });
  await expect(total).toHaveAttribute("placeholder", "3600");
  await expect(idle).toHaveAttribute("placeholder", "900");
  await total.fill("0");
  await save.click();
  await expect(section.getByRole("alert")).toHaveText("请输入正整数秒数，或留空使用默认值。");
  expect(writes).toHaveLength(0);

  await total.fill("10800");
  await idle.fill("1800");
  await save.click();
  await expect(section.getByRole("status")).toHaveText("已保存");
  expect(writes[0]).toEqual({ max_total_secs: 10800, max_idle_secs: 1800 });
  await selectSettingsCategory(settings, "general", "通用");
  await selectSettingsCategory(settings, "system", "系统");
  await expect(total).toHaveValue("10800");
  await expect(idle).toHaveValue("1800");
  if (testInfo.project.name === "desktop-chromium") {
    await testInfo.attach("Sub-agent time limits", { body: await section.screenshot(), contentType: "image/png" });
  }

  await total.fill("");
  subagents = { ...subagents, max_concurrent: 9, max_idle_secs: 2400 };
  const memory = settings.getByRole("region", { name: "记忆", exact: true });
  await memory.getByPlaceholder("1800").fill("2000");
  await memory.getByRole("button", { name: "保存", exact: true }).click();
  await expect(memory.getByRole("status")).toHaveText("已保存");
  await expect(total).toHaveValue("");
  await expect(idle).toHaveValue("2400");
  await expect(section.getByRole("textbox", { name: /最大并发数/ })).toHaveValue("9");
  await save.click();
  await expect(section.getByRole("status")).toHaveText("已保存");
  expect(writes[1]).toEqual({ max_total_secs: null });
  expect(subagents).toEqual({ max_concurrent: 9, max_idle_secs: 2400 });
});

// This is a DOM contract check for the explicitly supported old modal layout,
// not evidence that a historical package passed real-Bamboo acceptance.
test("published baseline Settings helper retains the explicit modal contract", async ({ page }) => {
  await page.setContent(`
    <div role="dialog" aria-labelledby="settings-title">
      <h2 id="settings-title">系统设置</h2>
      <button type="button" onclick="this.closest('[role=dialog]').remove()">关闭设置</button>
    </div>
  `);
  await expect(settingsSurface(page)).toHaveCount(0);
  const settings = settingsSurface(page, "dialog");
  await expect(settings).toBeVisible();
  await expect(settings.getByRole("heading", { name: "系统设置", exact: true })).toBeVisible();
  await closeSettings(settings, "dialog");
});

test("Tailscale settings connect, require a password, and manage the private address", async ({ page }, testInfo) => {
  await page.addInitScript(() => {
    localStorage.setItem("bodhi_onboarded_v1", "1");
    localStorage.setItem("lotus_ui_locale_v1", "zh-CN");
  });
  const observation = await installArtifactRuntime(page, standaloneScenario);
  const address = "https://bamboo.example.ts.net:8443/";
  let connected = false;
  let passwordSet = false;
  let enabled = false;
  const actions: string[] = [];
  await page.route("**/api/v1/bamboo/tailscale", (route) => {
    let loginRequested = false;
    if (route.request().method() === "POST") {
      const { action } = route.request().postDataJSON();
      actions.push(action);
      if (action === "connect") loginRequested = true;
      if (action === "enable") enabled = true;
      if (action === "disable") enabled = false;
    }
    const state = !connected ? "login_required" : !passwordSet ? "password_required" : enabled ? "active" : "ready";
    return route.fulfill({ json: {
      state,
      enabled,
      tailnet: connected ? "example.ts.net" : null,
      url: enabled ? address : null,
      action_url: loginRequested && !connected ? "https://login.tailscale.com/a/test-fixture" : null,
    } });
  });
  await page.route("**/api/v1/bamboo/access/status", (route) => route.fulfill({ json: {
    password_enabled: passwordSet, local_bypass: true, requires_password: false, revision: passwordSet ? 8 : 7,
  } }));
  await page.route("**/api/v1/bamboo/access/password", (route) => {
    expect(route.request().postDataJSON()).toEqual({ expected_revision: 7, new_password: "fixture-password" });
    passwordSet = true;
    return route.fulfill({ json: { success: true, password_enabled: true, revision: 8 } });
  });

  await page.goto(standaloneScenario.entryUrl);
  if ((page.viewportSize()?.width ?? 0) < 768) {
    await page.getByRole("button", { name: "菜单", exact: true }).click();
  }
  await page.getByRole("button", { name: "系统设置", exact: true }).click();
  const settings = settingsSurface(page);
  await selectSettingsCategory(settings, "system", "系统");
  const section = settings.getByRole("region", { name: "Tailscale 远程访问" });
  await section.getByRole("button", { name: "连接这台电脑" }).click();
  await expect(section.getByRole("link", { name: "登录 Tailscale" }))
    .toHaveAttribute("href", "https://login.tailscale.com/a/test-fixture");
  await page.waitForResponse((response) => response.url().endsWith("/api/v1/bamboo/tailscale")
    && response.request().method() === "GET");
  await expect(section.getByRole("link", { name: "登录 Tailscale" }))
    .toHaveAttribute("href", "https://login.tailscale.com/a/test-fixture");
  connected = true;
  await section.getByRole("button", { name: "刷新", exact: true }).click();
  await expect(section.getByText("请先在下方设置 Bamboo 访问密码", { exact: false })).toBeVisible();
  await expect(section.getByRole("button", { name: "开启远程访问" })).toHaveCount(0);

  await settings.getByLabel(/^设置密码/).fill("fixture-password");
  await settings.getByLabel(/^确认密码/).fill("fixture-password");
  await settings.getByRole("button", { name: "启用密码", exact: true }).click();
  await section.getByRole("button", { name: "开启远程访问" }).click();
  await expect(section.getByRole("link", { name: address })).toHaveAttribute("href", address);
  await expect(section.getByRole("button", { name: "复制地址" })).toBeVisible();
  await settings.getByRole("button", { name: "关闭密码", exact: true }).click();
  const confirm = page.getByRole("dialog", { name: "关闭访问密码" });
  await expect(confirm.getByText(/Tailscale 分享会暂停/)).toBeVisible();
  await confirm.getByRole("button", { name: "取消" }).click();
  if (testInfo.project.name !== "tablet-chromium") {
    await testInfo.attach("Tailscale remote access", { body: await section.screenshot(), contentType: "image/png" });
  }
  await section.getByRole("button", { name: "关闭远程访问" }).click();
  await expect(section.getByRole("link", { name: address })).toHaveCount(0);
  await expect(section.getByRole("button", { name: "开启远程访问" })).toBeEnabled();
  expect(actions).toEqual(["connect", "enable", "disable"]);
  expect(observation.errorResponses).toEqual([]);
  expect(observation.pageErrors).toEqual([]);
});

test("model limits show effective windows and preserve automatic and fixed output", async ({ page }, testInfo) => {
  await page.addInitScript(() => {
    localStorage.setItem("bodhi_onboarded_v1", "1");
    localStorage.setItem("lotus_ui_locale_v1", "zh-CN");
    localStorage.setItem("zenith.usedModels.v1", JSON.stringify([
      "provider-model", "reported-475k", "observed-model", "unavailable-model",
    ]));
    localStorage.setItem("zenith.usedModelProviders.v1", JSON.stringify({ "provider-model": "relay" }));
  });
  const observation = await installArtifactRuntime(page, standaloneScenario);
  const fixed = {
    model_pattern: "fixture-model",
    max_context_tokens: 256_000,
    max_output_tokens: 32_000,
  };
  let modelLimits = [{ ...fixed }];
  await page.route("**/api/v1/bamboo/model-limits/defaults", (route) => route.fulfill({
    json: {
      model_limits: [{ max_context_tokens: 475_000, max_output_tokens: null, safety_margin: 4_750 }],
    },
  }));
  let revision = 0;
  await page.route("**/api/v1/bamboo/config/sections/model-limits", (route) => {
    if (route.request().method() === "PATCH") {
      const { base, changes } = route.request().postDataJSON();
      expect(base).toEqual(modelLimits);
      modelLimits = changes;
      revision++;
    } else {
      expect(route.request().method()).toBe("GET");
    }
    return route.fulfill({ json: { data: modelLimits, revision } });
  });
  await page.route("**/api/v1/bamboo/model-limits/effective", (route) => {
    const { models } = route.request().postDataJSON() as { models: { model: string; provider?: string }[] };
    return route.fulfill({
      json: {
        model_windows: models.map(({ model, provider }) => {
          const saved = modelLimits.find(({ model_pattern }) => model_pattern === model);
          const window = (max_context_tokens: number, uses_context_fallback = false) => ({
            provider: provider ?? "fixture", max_context_tokens, uses_context_fallback,
          });
          if (model === "provider-model" && provider === "relay") return window(200_000);
          if (model === "reported-475k") return window(475_000);
          if (model === "observed-model") return window(saved?.max_context_tokens ?? 475_000, !saved);
          if (model === "fixture-model") return window(Math.min(saved?.max_context_tokens ?? 192_000, 192_000));
          return null;
        }),
      },
    });
  });
  await page.goto(standaloneScenario.entryUrl);
  if ((page.viewportSize()?.width ?? 0) < 768) {
    await page.getByRole("button", { name: "菜单", exact: true }).click();
  }
  await page.getByRole("button", { name: "系统设置", exact: true }).click();
  const settings = settingsSurface(page);
  await selectSettingsCategory(settings, "providers", "提供方");
  await settings.getByRole("button", { name: "上下文与价格", exact: true }).click();
  const output = settings.getByRole("combobox", { name: "fixture-model 单次回复上限" });
  const expandOutput = settings.getByRole("button", { name: "展开fixture-model 单次回复上限选项" });
  const save = settings.getByRole("button", { name: "保存", exact: true });
  const observedRow = settings.getByRole("listitem").filter({ hasText: "observed-model" });
  const observedContext = observedRow.getByRole("combobox", { name: "observed-model 对话容量" });
  const observedOutput = observedRow.getByRole("combobox", { name: "observed-model 单次回复上限" });

  const guide = settings.getByText("这些数值有什么用？")
  await expect(settings.getByText(/无法获取模型设置时/)).toBeHidden()
  await guide.click()
  const fallbackLimits = settings.getByText(/无法获取模型设置时/);
  await expect(fallbackLimits).toContainText("475K");
  await expect(fallbackLimits).toContainText("单次回复上限 自动");
  const guideBox = (await guide.boundingBox())!
  const addBox = (await settings.getByRole("button", { name: "新增模型", exact: true }).boundingBox())!
  expect(Math.abs(guideBox.y + guideBox.height / 2 - addBox.y - addBox.height / 2)).toBeLessThanOrEqual(2)
  const guideText = (await settings.locator(".limit-actions .settings-help").boundingBox())!
  expect(Math.abs(guideText.x + guideText.width - addBox.x - addBox.width)).toBeLessThanOrEqual(1)
  await guide.click()
  const pattern = settings.locator(".limit-pattern").first()
  const field = (await pattern.getByRole("combobox").boundingBox())!
  const remove = (await pattern.locator(":scope > div:last-child > button").boundingBox())!
  expect(Math.abs(field.y + field.height / 2 - remove.y - remove.height / 2)).toBeLessThanOrEqual(1)
  for (const [model, window] of [["provider-model", "200K"], ["reported-475k", "475K"], ["unavailable-model", "—"]]) {
    const row = settings.getByRole("listitem").filter({ hasText: model })
    await expect(row).toContainText(window)
    await expect(row.getByRole("combobox")).toHaveCount(0)
  }
  await expect(settings.getByRole("combobox", { name: "fixture-model 对话容量" })).toHaveValue("256K");
  await expect(settings.getByText("实际容量 192K", { exact: true })).toBeVisible();
  await expect(output).toHaveValue("32K");
  await expect(observedRow.getByText("跟随默认")).toBeVisible();
  await expect(observedRow).toContainText("475K（回退值）")
  await expect(observedRow.getByRole("combobox")).toHaveCount(0)
  expect(await settings.locator("[data-settings-model-limits]").evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1)
  if (testInfo.project.name === "desktop-chromium") {
    await testInfo.attach("Model limits with automatic and fixed rows", {
      body: await page.screenshot(),
      contentType: "image/png",
    });
  }

  await observedRow.getByRole("button", { name: "自定义", exact: true }).click();
  await expect(observedContext).toHaveValue("475K");
  await expect(observedOutput).toHaveValue("");
  await expect(observedOutput).toHaveAttribute("placeholder", "自动");
  await expect(observedRow.getByText("当前容量 475K（回退值）", { exact: true })).toBeVisible();
  await observedContext.fill("128K");
  await expect(observedContext).toHaveAttribute("aria-expanded", "false");
  await save.click();
  await expect(settings.getByText("已保存", { exact: true })).toBeVisible();
  const automatic = {
    model_pattern: "observed-model",
    max_context_tokens: 128_000,
    max_output_tokens: null,
  };
  expect(modelLimits).toEqual([fixed, automatic]);
  await expect(observedRow.getByText("实际容量 128K", { exact: true })).toBeVisible();

  await expandOutput.click();
  await expect(page.getByRole("option", { name: /^32K/ })).toBeVisible();
  await expect(page.getByRole("option", { name: /^不限/ })).toHaveCount(0);
  await output.press("Escape");
  await output.fill("");
  await expect(output).toHaveAttribute("aria-expanded", "false");
  await save.click();
  await expect(settings.getByText("已保存", { exact: true })).toBeVisible();
  expect(modelLimits).toEqual([{ ...fixed, max_output_tokens: null }, automatic]);

  await selectSettingsCategory(settings, "general", "通用");
  await selectSettingsCategory(settings, "providers", "提供方");
  await settings.getByRole("button", { name: "上下文与价格", exact: true }).click();
  await expect(output).toHaveValue("");
  await expect(output).toHaveAttribute("placeholder", "自动");
  await expandOutput.click();
  await page.getByRole("option", { name: /^32K/ }).click();
  await save.click();
  await expect(settings.getByText("已保存", { exact: true })).toBeVisible();
  expect(modelLimits).toEqual([fixed, automatic]);
  expect(observation.errorResponses).toEqual([]);
  expect(observation.pageErrors).toEqual([]);
});

test("finds settings by name or hint, keeps the active editor and restores the conversation draft", async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem("bodhi_onboarded_v1", "1")
    localStorage.setItem("lotus_ui_locale_v1", "zh-CN")
    localStorage.setItem("lotus_next_last_session", "all-surface-session")
  })
  const observation = await installArtifactRuntime(page, standaloneScenario)
  await page.goto(standaloneScenario.entryUrl)
  const draft = page.getByRole("textbox", { name: "消息", exact: true })
  await draft.fill("保留这段草稿")
  const sidebar = page.locator('[data-slot="sidebar"]')
  const menu = page.getByRole("button", { name: "菜单", exact: true })
  if (await menu.isVisible()) {
    await menu.click()
    await sidebar.getByRole("button", { name: "收起侧栏", exact: true }).click()
    await expect(menu).toBeFocused()
    await menu.click()
  }
  await sidebar.getByRole("button", { name: "系统设置", exact: true }).click()
  const settings = settingsSurface(page)
  const search = settings.getByRole("textbox", { name: "搜索设置" })
  const preview = settings.getByText("已聚焦", { exact: true })
  await expect(preview).toBeAttached()
  await expect(preview).toBeHidden()
  const colorDetails = settings.locator(".settings-color-details summary").first()
  await colorDetails.press("Enter")
  await expect(preview).toBeVisible()
  await colorDetails.press("Enter")
  await expect(preview).toBeHidden()
  const fold = settings.getByRole("button", { name: "收起所有分类", exact: true })
  if (await fold.isVisible()) {
    await fold.click()
    await expect(settings.locator(".settings-nav-group[open]")).toHaveCount(0)
    await expect(settings.locator("#app-language")).toBeVisible()
    await settings.getByRole("button", { name: "展开所有分类" }).click()
    await expect(settings.locator(".settings-nav-group[open]")).toHaveCount(7)
    await settings.locator("summary").filter({ hasText: "模型服务" }).press("Enter")
    await expect(settings.getByRole("button", { name: "提供方", exact: true })).toBeHidden()
  }
  await search.fill("不存在的分类")
  await expect(settings.locator(".settings-search")).toHaveCSS("box-shadow", /4px/)
  await expect(settings.getByText("没有匹配的选项")).toBeVisible()
  await search.press("Escape")
  await expect(search).toHaveValue("")
  await search.fill("连接模型服务")
  await expect(settings.getByRole("heading", { name: "通用", exact: true })).toBeVisible()
  await settings.getByRole("button", { name: "提供方", exact: true }).click()
  await expect(settings.getByRole("heading", { name: "提供方", exact: true })).toBeFocused()
  await expect(search).toHaveValue("")
  if (await fold.isVisible()) await expect(settings.locator('.settings-nav-item[aria-current="page"]')).toBeVisible()
  await search.fill("消息气泡")
  await search.press("Enter")
  await expect(settings.getByRole("heading", { name: "通用", exact: true })).toBeVisible()
  await closeSettings(settings)
  await expect(draft).toHaveText("保留这段草稿")
  expect(observation.pageErrors).toEqual([])
})

for (const english of [true, false]) {
  test(`section links and bilingual settings search (${english ? "English" : "Chinese"})`, async ({ page }) => {
    await page.addInitScript((lang) => {
      localStorage.setItem("bodhi_onboarded_v1", "1")
      localStorage.setItem("lotus_ui_locale_v1", lang)
    }, english ? "en-US" : "zh-CN")
    const observation = await installArtifactRuntime(page, standaloneScenario)
    const url = standaloneScenario.entryUrl
    await page.goto(url)
    const draft = page.getByRole("textbox", { name: english ? "Messages" : "消息", exact: true })
    await draft.fill("original draft")
    await page.keyboard.press("Control+k")
    const palette = page.getByRole("dialog").getByRole("combobox")
    await palette.fill(english ? "System Settings" : "系统设置")
    await palette.press("Enter")
    const settings = page.locator('[data-slot="settings-page"]')
    const search = settings.locator(".settings-search input")
    const nav = settings.locator(".settings-nav")
    for (const term of ["本地模型", "MiniLM", "local models", "Nova", "plugins", "应用管理"]) {
      await search.fill(term)
      await expect(nav.getByRole("button").first()).toHaveAccessibleName(english ? "Apps" : "应用管理")
    }
    for (const term of ["语义恢复", "自适应检索", "semantic recovery", "adaptive retrieval"]) {
      await search.fill(term)
      await expect(nav.getByRole("button").first()).toHaveAccessibleName(english ? "System" : "系统")
    }
    const provider = english ? "Provider" : "提供方"
    for (const term of ["API key", "API密钥", "模型", "供应商", "model", "PROVIDER"]) {
      await search.fill(term)
      const first = nav.getByRole("button").first()
      await expect(first).toHaveAccessibleName(provider)
      await expect(first).toHaveAccessibleDescription(english ? "Server" : "服务器")
      await expect(nav).not.toContainText("fixture-model")
      await expect(page).toHaveURL(url + "#settings/general")
    }
    await search.press("Enter")
    const title = settings.getByRole("heading", { name: provider, exact: true })
    await expect(title).toBeFocused()
    await expect(page).toHaveURL(url + "#settings/providers")
    await search.fill(english ? "通用" : "General")
    await expect(nav.getByRole("button").first()).toHaveAccessibleDescription(english ? "This device" : "此设备")
    await search.press("Escape")
    await expect(search).toHaveValue("")
    await page.goBack()
    await expect(draft).toHaveText("original draft")
    await expect(draft).toBeVisible()
    await page.goForward()
    await expect(title).toBeVisible()
    await page.reload()
    await expect(title).toBeVisible()
    await search.press("Escape")
    await expect(page).toHaveURL(url)
    await expect(draft).toBeVisible()
    expect(observation.pageErrors).toEqual([])
  })
}

for (const guest of [true, false]) {
  test(`section links respect Simple mode and owner access (guest=${guest})`, async ({ page }) => {
    await page.addInitScript(() => {
      localStorage.setItem("bodhi_onboarded_v1", "1")
      localStorage.setItem("lotus_ui_locale_v1", "zh-CN")
      localStorage.setItem("lotus_experience_mode_v1", "simple")
    })
    const observation = await installArtifactRuntime(page, standaloneScenario, [], {
      bootstrapRequestState: guest ? "unauthenticated" : "local_bypass",
    })
    const url = standaloneScenario.entryUrl
    let nodeRequests = 0
    await page.route("**/api/v1/bamboo/config/sections/cluster-fabric", (route) => {
      nodeRequests++
      return route.fulfill({ json: { data: { nodes: [], clusters: [], credential_status: {} }, revision: 0 } })
    })
    await page.goto(url + "#settings/clusters")
    const settings = settingsSurface(page)
    const search = settings.getByRole("textbox", { name: "搜索设置" })
    await expect(search).toBeVisible()
    await expect(settings.locator("#settings-category optgroup option")).toHaveCount(guest ? 3 : 12)
    await expect(settings.locator('#settings-category option[value="masking"]')).toHaveCount(guest ? 0 : 1)
    const reveal = settings.getByRole("button", { name: /切换到高级模式.*集群/ })
    if (guest) {
      await expect(page).toHaveURL(url + "#settings/general")
      await expect(settings.locator(".settings-navigation")).not.toContainText("集群")
      await expect(reveal).toHaveCount(0)
      for (const term of ["clusters", "API key", "模型", "语义恢复", "adaptive retrieval", "MiniLM"]) {
        await search.fill(term)
        await expect(settings.getByText("没有匹配的选项")).toBeVisible()
      }
    } else {
      await expect(reveal).toBeVisible()
      await selectSettingsCategory(settings, "notifications", "通知")
      await search.fill("语义恢复")
      await search.press("Enter")
      await expect(settings.getByRole("button", { name: /切换到高级模式.*系统/ })).toBeFocused()
      await search.fill("Clusters")
      await search.press("Enter")
      await expect(reveal).toBeFocused()
      await expect(settings.getByRole("heading", { name: "通知", exact: true })).toBeVisible()
    }
    expect(nodeRequests).toBe(0)
    expect(await page.evaluate(() => localStorage.getItem("lotus_experience_mode_v1"))).toBe("simple")
    if (!guest) {
      await reveal.press("Enter")
      await expect(settings.getByRole("heading", { name: "集群", level: 2, exact: true })).toBeFocused()
      await expect.poll(() => nodeRequests).toBe(1)
      await expect(settings.locator("#settings-category")).toHaveValue("clusters")
      await expect(settings.locator("#settings-category option")).toHaveCount(17)
      await expect(settings.locator("#settings-category optgroup")).toHaveCount(7)
      await expect(page).toHaveURL(url + "#settings/clusters")
      expect(await page.evaluate(() => localStorage.getItem("lotus_experience_mode_v1"))).toBe("advanced")
    }
    await closeSettings(settings)
    await expect(page).toHaveURL(url)
    await expect(page.getByRole("textbox", { name: "消息", exact: true })).toBeVisible()
    expect(observation.pageErrors).toEqual([])
  })
}

async function taskRuntime(page: Page, locale = "zh-CN", mode = "advanced") {
  await page.addInitScript(({ locale, mode }) => {
    localStorage.setItem("bodhi_onboarded_v1", "1")
    localStorage.setItem("lotus_ui_locale_v1", locale)
    localStorage.setItem("lotus_experience_mode_v1", mode)
  }, { locale, mode })
  return installArtifactRuntime(page, standaloneScenario)
}

test("System groups keep selectable rows inside their section and align dependent fields", async ({ page }, info) => {
  if (info.project.name === "phone-chromium") await page.setViewportSize({ width: 320, height: 800 })
  await taskRuntime(page, "en-US")
  await page.route("**/api/v1/bamboo/access/status", route => route.fulfill({
    json: { password_enabled: true, local_bypass: true, requires_password: false, revision: 3 },
  }))
  await page.goto(standaloneScenario.entryUrl + "#settings/system")
  const pane = page.locator(".settings-scroll")
  await expect(pane.getByRole("heading", { name: "Run settings", level: 3 })).toBeVisible()
  const title = pane.getByRole("heading", { name: "Context management", level: 4 })
  await expect(title).toBeVisible()
  const group = pane.getByRole("radiogroup", { name: "Context management" })
  const options = group.locator("label")
  const copy = options.first().locator(".settings-help")
  await expect(copy).toHaveCSS("font-size", "14px")
  await expect(copy).toHaveCSS("line-height", "22px")
  const section = (await pane.getByRole("region", { name: "Context management" }).boundingBox())!
  expect(Math.abs((await title.boundingBox())!.x - section.x)).toBeLessThanOrEqual(1)
  const heading = (await pane.getByRole("heading", { name: "Run settings", level: 3 }).boundingBox())!
  expect(Math.abs(section.x - heading.x)).toBeLessThanOrEqual(1)
  const rows = await options.evaluateAll(labels => labels.map(label => {
    const row = label.getBoundingClientRect()
    const radio = label.querySelector("input")!.getBoundingClientRect()
    const name = label.querySelector(".settings-field-label")!.getBoundingClientRect()
    const description = label.querySelector(".settings-help")!.getBoundingClientRect()
    return { left: row.left, right: row.right, radio: radio.left, end: radio.right, name: name.left, copy: description.left }
  }))
  expect(rows.length).toBeGreaterThanOrEqual(3)
  for (const row of rows) {
    expect(Math.abs(row.left - section.x)).toBeLessThanOrEqual(1)
    expect(row.right).toBeLessThanOrEqual(section.x + section.width + 1)
    expect(row.radio).toBeGreaterThan(row.left)
    expect(row.name).toBeGreaterThan(row.end)
    expect(Math.abs(row.name - rows[0].name)).toBeLessThanOrEqual(1)
    expect(Math.abs(row.copy - row.name)).toBeLessThanOrEqual(1)
  }
  await group.locator('input[value="retrieval_window"]').check()
  const fields = pane.locator(".system-option-details .settings-field-label")
  await expect(fields).toHaveCount(2)
  for (const field of await fields.all()) {
    expect(Math.abs((await field.boundingBox())!.x - rows[0].name)).toBeLessThanOrEqual(1)
  }
  await expect(pane.getByRole("button", { name: "Update password" })).toBeVisible()
  expect(await pane.evaluate(node => node.scrollWidth - node.clientWidth)).toBeLessThanOrEqual(1)
})

async function holdConfig(page: Page) {
  let release!: () => void
  const held = new Promise<void>(resolve => { release = resolve })
  await page.route("**/api/v1/bamboo/config", async route => {
    await held
    return route.fallback()
  })
  return release
}

for (const english of [true, false]) {
  test(`task paths connect Vision, memory and Host access without editing settings (${english ? "en" : "zh"})`, async ({ page }, info) => {
    const observation = await taskRuntime(page, english ? "en-US" : "zh-CN")
    const writes: string[] = []
    page.on("request", request => {
      if (request.method() !== "GET" && /\/bamboo\/(config|settings|access)\b/.test(request.url())) writes.push(request.url())
    })
    await page.goto(standaloneScenario.entryUrl + "#settings/providers")
    const panel = page.locator(".settings-panel")
    const picker = page.locator("#settings-category")
    const button = (name: string) => panel.getByRole("button", { name, exact: true })
    const capture = async (task: string) => info.attach(task, {
      body: await page.screenshot({ animations: "disabled" }), contentType: "image/png",
    })
    const routes = panel.locator("summary").filter({ hasText: english ? "Models by task" : "按任务选择模型" })
    await routes.click()
    const offset = await routes.evaluate(summary => {
      const title = Array.from(summary.childNodes).find(node => node.nodeType === Node.TEXT_NODE && node.textContent?.trim())!
      const range = document.createRange()
      range.selectNodeContents(title)
      return range.getBoundingClientRect().left - summary.nextElementSibling!.getBoundingClientRect().left
    })
    expect(Math.abs(offset)).toBeLessThanOrEqual(1)
    await expect(panel.getByText(english ? "Vision" : "视觉", { exact: true }).first()).toBeVisible()
    const fallback = english ? "Image fallback" : "图片回退"
    await button(fallback).press("Enter")
    const heading = (name: string) => panel.getByRole("heading", { name, exact: true })
    await expect(heading(fallback)).toBeFocused()
    await expect(heading(fallback)).toBeInViewport()
    await expect(panel.getByRole("switch", { name: /图片预检回退|Image preflight fallback/ })).toBeVisible()
    await capture("image-fallback")
    await button(english ? "Vision model" : "视觉模型").click()
    await expect(panel.getByText(english ? "Vision" : "视觉", { exact: true }).first()).toBeFocused()
    await selectSettingsCategory(page.locator(".settings-layout"), "jiandu", english ? "Jiandu memory" : "Jiandu 记忆")
    await button("Auto Dream").click()
    await expect(heading("Auto Dream")).toBeFocused()
    await expect(panel.getByRole("switch", { name: /auto.dream/i })).toBeInViewport()
    await capture("auto-dream")
    await button(english ? "Jiandu memory" : "Jiandu 记忆").click()
    await expect(picker).toHaveValue("jiandu")
    await selectSettingsCategory(page.locator(".settings-layout"), "permissions", english ? "Permission" : "权限")
    const access = english ? "Server access" : "服务器访问"
    const release = await holdConfig(page)
    await button(access).click()
    try {
      await expect(heading(access)).toBeVisible()
    } finally {
      release()
    }
    await expect(heading("Auto Dream")).toBeVisible()
    await expect(heading(access)).toBeFocused()
    await expect(heading(access)).toBeInViewport()
    await capture("server-access")
    const reset = english ? "Maintenance and reset" : "维护与重置"
    await button(reset).click()
    await expect(heading(reset)).toBeFocused()
    await expect(heading(reset)).toBeInViewport()
    await expect(panel.getByText(english ? "Server sessions" : "服务器会话", { exact: true })).toBeVisible()
    await expect(panel.getByText(english ? "Device settings and app reset" : "本机设置与应用重置", { exact: true })).toBeVisible()
    await expect(page.getByRole("heading", { level: 1 })).toBeInViewport()
    await capture("maintenance")
    const groups = await picker.locator("optgroup").evaluateAll(groups => groups.map(group => ({
      label: group.getAttribute("label"), ids: Array.from(group.querySelectorAll("option"), option => option.value),
    })))
    expect(groups).toHaveLength(7)
    expect(groups[2]).toEqual({ label: english ? "Tools & automation" : "工具与自动化", ids: ["mcp", "plugins", "skills", "prompts", "schedules"] })
    expect(groups[3]).toEqual({ label: english ? "Memory" : "记忆", ids: ["jiandu"] })
    expect(groups[5]).toEqual({ label: english ? "Host & maintenance" : "主机与维护", ids: ["env", "clusters", "system"] })
    expect(groups.map(group => group.label)).toEqual(await page.locator(".settings-nav-heading").allTextContents())
    expect(writes).toEqual([])
    expect(observation.pageErrors).toEqual([])
  })
}

test("task paths keep advanced controls hidden in Simple mode", async ({ page }) => {
  await taskRuntime(page, "zh-CN", "simple")
  await page.goto(standaloneScenario.entryUrl + "#settings/providers")
  const settings = settingsSurface(page)
  await settings.locator("summary").filter({ hasText: "按任务选择模型" }).click()
  await expect(settings.getByText("可在高级模式下配置图片回退。")).toBeVisible()
  await expect(settings.getByRole("button", { name: "图片回退" })).toHaveCount(0)
  await selectSettingsCategory(settings, "system", "系统")
  await expect(settings.getByRole("heading", { name: "服务器访问" })).toBeVisible()
  await expect(settings.locator("#settings-category option")).toHaveCount(12)
  await expect(settings.locator('#settings-category option[value="masking"]')).toHaveText("发送前脱敏")
  await expect(settings.locator(".settings-panel")).not.toContainText(/Auto Dream|图片回退|Jiandu/)
  expect(await page.evaluate(() => localStorage.getItem("lotus_experience_mode_v1"))).toBe("simple")
})

test("task paths keep the provider draft until explicitly discarded", async ({ page }) => {
  await taskRuntime(page)
  await page.goto(standaloneScenario.entryUrl + "#settings/providers")
  const settings = settingsSurface(page)
  const model = settings.getByRole("combobox", { name: "对话(必填)模型", exact: true })
  await model.fill("pending-model-change")
  await model.press("Escape")
  await settings.locator("summary").filter({ hasText: "按任务选择模型" }).click()
  const jump = settings.getByRole("button", { name: "图片回退", exact: true })
  await jump.click()
  const dialog = page.getByRole("dialog", { name: "放弃未保存的提供方更改？" })
  await dialog.getByRole("button", { name: "继续编辑" }).click()
  await expect(model).toHaveValue("pending-model-change")
  await expect(jump).toBeFocused()
  await jump.press("Enter")
  await dialog.getByRole("button", { name: "放弃更改" }).click()
  await expect(settings.getByRole("heading", { name: "图片回退", exact: true })).toBeFocused()
  await expect(page).toHaveURL(standaloneScenario.entryUrl + "#settings/system")
})

test("a late settings load cannot pull focus back from a newer task", async ({ page }) => {
  await taskRuntime(page)
  await page.goto(standaloneScenario.entryUrl + "#settings/permissions")
  const panel = page.locator(".settings-panel")
  const access = panel.getByRole("button", { name: "服务器访问" })
  await expect(access).toBeVisible()
  const release = await holdConfig(page)
  const maintenance = panel.getByRole("heading", { name: "维护与重置" })
  try {
    await access.click()
    await panel.getByRole("button", { name: "维护与重置" }).press("Enter")
    await expect(maintenance).toBeFocused()
  } finally {
    release()
  }
  await expect(panel.getByRole("heading", { name: "Auto Dream" })).toBeVisible()
  await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))))
  await expect(maintenance).toBeFocused()
})

for (const task of ["images", "dream"] as const) {
  for (const stay of [true, false]) {
    test(`retry from a failed settings shortcut (${task}, stay=${stay})`, async ({ page }) => {
      const observation = await taskRuntime(page)
      const writes: string[] = []
      page.on("request", request => {
        if (new URL(request.url()).pathname.startsWith("/api/") && !["GET", "HEAD"].includes(request.method())) writes.push(request.url())
      })
      await page.goto(standaloneScenario.entryUrl + (task === "images" ? "#settings/providers" : "#settings/jiandu"))
      const panel = page.locator(".settings-panel")
      const taskName = task === "images" ? "图片回退" : "Auto Dream"
      if (task === "images") await panel.locator("summary").filter({ hasText: "按任务选择模型" }).click()
      let reads = 0
      let allowRetry = false
      let release!: () => void
      const held = new Promise<void>(resolve => { release = resolve })
      await page.route("**/api/v1/bamboo/config", async route => {
        reads += 1
        if (!allowRetry) return route.fulfill({ status: 503, json: { error: "fixture config unavailable" } })
        await held
        return route.fallback()
      })
      const destination = panel.getByRole("heading", { name: taskName, exact: true })
      const maintenance = panel.getByRole("heading", { name: "维护与重置", exact: true })
      try {
        await panel.getByRole("button", { name: taskName, exact: true }).press("Enter")
        const retry = panel.getByRole("button", { name: "重试", exact: true })
        await expect(retry).toBeVisible()
        await expect(destination).toHaveCount(0)
        const priorReads = reads
        expect(priorReads).toBeGreaterThan(0)
        allowRetry = true
        await retry.press("Enter")
        await expect.poll(() => reads).toBeGreaterThan(priorReads)
        if (!stay) {
          await panel.getByRole("button", { name: "维护与重置", exact: true }).press("Enter")
          await expect(maintenance).toBeFocused()
        }
      } finally {
        release()
      }
      await expect(destination).toBeVisible()
      await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))))
      if (stay) {
        await expect(destination).toBeFocused()
        await expect(destination).toBeInViewport()
      } else {
        await expect(maintenance).toBeFocused()
      }
      expect(writes).toEqual([])
      expect(observation.pageErrors).toEqual([])
    })
  }
}
