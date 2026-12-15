import { expect, test, type Page } from "@playwright/test";
import { installArtifactRuntime, standaloneScenario } from "./support/artifactRuntime.js";
import { selectSettingsCategory } from "./support/settingsNavigation.ts";

const locales = {
  "en-US": {
    settings: "System Settings", provider: "Provider", menu: "Menu",
    reload: "Reload",
    primarySwitch: "Enable Primary Relay", workerSwitch: "Enable Worker Relay",
    duplicateSwitches: ["Enable Shared Relay (OpenAI, 1 of 2)", "Enable Shared Relay (OpenAI, 2 of 2)"],
    saving: "Saving…", saved: "Provider state saved.",
    failed: "Could not confirm the provider state. Reload the list or try again.",
    defaultGuard: "Switch the Chat model preference to another enabled provider and save before disabling this instance.",
  },
  "zh-CN": {
    settings: "系统设置", provider: "提供方", menu: "菜单",
    reload: "重新加载",
    primarySwitch: "启用 Primary Relay", workerSwitch: "启用 Worker Relay",
    duplicateSwitches: ["启用 Shared Relay (OpenAI，第 1 个，共 2 个)", "启用 Shared Relay (OpenAI，第 2 个，共 2 个)"],
    saving: "保存中…", saved: "提供方状态已保存。",
    failed: "无法确认提供方状态。请重新加载列表或重试。",
    defaultGuard: "请先将「对话」模型偏好切换到其他已启用提供方并保存，再停用此实例。",
  },
};

async function openProviders(page: Page, copy: (typeof locales)[keyof typeof locales]) {
  await page.goto(standaloneScenario.entryUrl);
  const settingsButton = page.getByRole("button", { name: copy.settings, exact: true });
  await settingsButton.waitFor({ state: "attached" });
  const bounds = await settingsButton.boundingBox();
  if (!bounds || bounds.x < 0 || bounds.x + bounds.width > (page.viewportSize()?.width ?? Infinity)) {
    await page.getByRole("button", { name: copy.menu, exact: true }).click();
  }
  await settingsButton.click();
  const settings = page.getByRole("main", { name: copy.settings, exact: true });
  await selectSettingsCategory(settings, "providers", copy.provider);
  return settings;
}

for (const [locale, copy] of Object.entries(locales)) {
  test(`Provider switches keep their name, focus and confirmed state in ${locale}`, async ({ page }) => {
    await page.addInitScript((uiLocale) => {
      localStorage.setItem("bodhi_onboarded_v1", "1");
      localStorage.setItem("lotus_ui_locale_v1", uiLocale);
    }, locale);
    const observation = await installArtifactRuntime(page, standaloneScenario);
    const instance = (id: string, label: string) => ({
      id, label, type: "openai", enabled: true,
      config: { api_key: "****...****", model: "fixture-model", runtime_models: ["fixture-model"] },
    });
    const primary = instance("fixture-provider", "Primary Relay");
    const work = instance("work", "Worker Relay");
    const instances = [primary, instance("shared-b", "Shared Relay"), work, instance("shared-a", "Shared Relay")];
    const writes: Array<{ id: string; body: unknown }> = [];
    let verifying = false;
    let allowRecovery = false;
    let releaseRejected!: () => void;
    let releaseReadback!: () => void;
    const rejected = new Promise<void>((resolve) => { releaseRejected = resolve; });
    const readback = new Promise<void>((resolve) => { releaseReadback = resolve; });
    const collection = "/api/v1/bamboo/settings/provider-instances";
    await page.route((url) => url.pathname === collection, async (route) => {
      if (writes.length === 2) {
        verifying = true;
        await readback;
      }
      if (writes.length === 3 && !allowRecovery) {
        return route.fulfill({ status: 503, json: { error: "provider list unavailable" } });
      }
      return route.fulfill({ json: {
        instances: writes.length === 2 ? [...instances].reverse() : instances,
        default_provider_instance_id: primary.id,
        defaults: { chat: { provider: primary.id, model: "fixture-model" } },
        features: { provider_model_ref: true },
      } });
    });
    await page.route((url) => url.pathname.startsWith(collection + "/"), async (route) => {
      expect(route.request().method()).toBe("PUT");
      const id = new URL(route.request().url()).pathname.slice(collection.length + 1);
      writes.push({ id, body: route.request().postDataJSON() });
      expect(id).toBe(work.id);
      if (writes.length === 1) {
        await rejected;
        return route.fulfill({ status: 422, json: { error: "fixture refused the update" } });
      }
      work.enabled = route.request().postDataJSON().enabled;
      return route.fulfill({ json: work });
    });

    const settings = await openProviders(page, copy);
    const workRow = settings.getByRole("listitem").filter({ hasText: "Worker Relay" });
    const workSwitch = workRow.getByRole("switch");
    const primaryRow = settings.getByRole("listitem").filter({ hasText: "Primary Relay" });
    const primarySwitch = primaryRow.getByRole("switch");
    const expectStableLabels = async () => {
      await expect.soft(workSwitch).toHaveAccessibleName(copy.workerSwitch, { timeout: 1500 });
      await expect.soft(primarySwitch).toHaveAccessibleName(copy.primarySwitch, { timeout: 1500 });
      for (const label of copy.duplicateSwitches) {
        await expect.soft(settings.getByRole("switch", { name: label, exact: true })).toHaveCount(1, { timeout: 1500 });
      }
    };

    await expect(workSwitch).toBeChecked();
    await expectStableLabels();
    try {
      await workSwitch.press("Space");
      await expect.poll(() => writes.length).toBe(1);
      await expect(workSwitch).toBeFocused();
      await expect(workSwitch).toBeChecked();
      await expect(workRow.getByRole("status")).toHaveText(copy.saving);
      await expect(workSwitch).toHaveAccessibleDescription(copy.saving);
      await workSwitch.press("Space");
      expect(writes).toHaveLength(1);
    } finally {
      releaseRejected();
    }
    await expect(workRow.getByRole("alert")).toHaveText(copy.failed);
    await expect(workSwitch).toBeChecked();
    await expect(workSwitch).toBeFocused();

    try {
      await workSwitch.click();
      await expect.poll(() => verifying).toBe(true);
      await expect(workSwitch).toBeChecked();
      await expect(workSwitch).toBeFocused();
      await expect(workRow.getByRole("status")).toHaveText(copy.saving);
    } finally {
      releaseReadback();
    }
    await expect(workSwitch).not.toBeChecked();
    await expect(workSwitch).toBeFocused();
    await expectStableLabels();
    await expect(workRow.getByRole("status")).toHaveText(copy.saved);

    await primarySwitch.press("Space");
    await expect(primaryRow.getByRole("status")).toHaveText(copy.defaultGuard);
    await expect(primarySwitch).toHaveAccessibleDescription(copy.defaultGuard);
    await expect(primarySwitch).toBeFocused();
    await expect(primarySwitch).toBeChecked();
    const disable = { id: "work", body: { base: { type: "openai", enabled: true }, enabled: false } };
    expect(writes).toEqual([disable, disable]);

    await openProviders(page, copy);
    await expect(workSwitch).not.toBeChecked();
    await expectStableLabels();

    await workSwitch.press("Space");
    await expect(workRow.getByRole("alert")).toHaveText(copy.failed);
    await expect(workSwitch).toHaveAccessibleDescription(copy.failed);
    await expect(workSwitch).not.toBeChecked();
    await expect(workSwitch).toBeFocused();
    await workSwitch.press("Space");
    expect(writes).toHaveLength(3);
    expect(writes[2]).toEqual({ id: "work", body: { base: { type: "openai", enabled: false }, enabled: true } });

    allowRecovery = true;
    await settings.getByRole("button", { name: copy.reload, exact: true }).click();
    await expect(workSwitch).toBeChecked();
    await expect(workRow.getByRole("alert")).toHaveCount(0);
    await expectStableLabels();
    expect(observation.pageErrors).toEqual([]);
  });
}
