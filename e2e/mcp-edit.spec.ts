import { expect, test } from "@playwright/test";
import { installArtifactRuntime, standaloneScenario } from "./support/artifactRuntime.js";
import { selectSettingsCategory, settingsSurface } from "./support/settingsNavigation.ts";

for (const result of ["failed read", "stale read", "matched", "rejected", "uncertain"] as const) {
  test(`MCP edit keeps write and confirmation separate: ${result}`, async ({ page }) => {
    await page.addInitScript(() => {
      localStorage.setItem("bodhi_onboarded_v1", "1");
      localStorage.setItem("lotus_ui_locale_v1", "zh-CN");
    });
    const observation = await installArtifactRuntime(page, standaloneScenario);
    const mutations: string[] = [];
    let recovering = false;
    let acknowledged = false;
    const app = (id: string, name: string, status: string) => ({
      id, name, enabled: true, status,
      config: { id, name, enabled: true, transport: {
        type: "streamable_http", url: "https://example.test/mcp", headers: [{ name: "Authorization", configured: true }],
      } },
    });
    await page.route("**/api/v1/mcp/servers**", (route) => {
      const request = route.request();
      const path = new URL(request.url()).pathname;
      if (request.method() !== "GET") {
        mutations.push(`${request.method()} ${path}`);
        if (result === "rejected") return route.fulfill({
          status: 500, json: { error: { code: "mcp_initialization_failed", message: "PRIVATE_ERROR" } },
        });
        if (result === "uncertain") return route.fulfill({ json: { server_id: "wrong" } });
        acknowledged = request.postDataJSON().config.name === "New Docs";
        return route.fulfill({ json: { server_id: "docs", message: "ok" } });
      }
      if (path.endsWith("/tools")) return route.fulfill({ json: { tools: [] } });
      if (acknowledged && !recovering && result === "failed read") return route.fulfill({ status: 403, json: {} });
      const current = acknowledged && (recovering || result === "matched");
      return route.fulfill({ json: { servers: [
        app("docs", current ? "New Docs" : "Old Docs", "ready"), app("peer", "Peer", "stopped"),
      ] } });
    });

    await page.goto(standaloneScenario.entryUrl);
    await expect(page.getByRole("textbox", { name: "消息", exact: true })).toBeVisible();
    if ((page.viewportSize()?.width ?? 0) < 768) await page.getByRole("button", { name: "菜单", exact: true }).click();
    await page.getByRole("button", { name: "系统设置", exact: true }).click();
    const settings = settingsSurface(page);
    await selectSettingsCategory(settings, "mcp", "MCP");
    const row = settings.locator('[data-server-id="docs"]');
    await row.getByRole("button", { name: "Old Docs" }).click();
    await row.getByText("连接配置", { exact: true }).click();
    await row.getByText("编辑配置", { exact: true }).click();
    const editor = page.getByRole("dialog", { name: "编辑配置" });
    const name = editor.getByLabel("应用名称");
    await name.fill("New Docs");
    await editor.getByRole("button", { name: "保存", exact: true }).click();
    if (result === "rejected" || result === "uncertain") {
      await expect(editor).toContainText(result === "rejected" ? "原配置已保留" : "无法确认是否已保存");
      await expect(name).toHaveValue("New Docs");
      await expect(editor).not.toContainText("PRIVATE_ERROR");
    } else {
      await expect(editor).toBeHidden();
      const alert = settings.getByRole("alert");
      if (result !== "matched") {
        await expect(alert).toContainText("已确认保存");
        await expect(alert).toContainText(result === "failed read" ? "无法读取" : "不一致");
        await expect(row).toContainText("Old Docs");
        recovering = true;
        await settings.getByRole("button", { name: "刷新 MCP 列表" }).click();
      }
      await expect(row).toContainText("New Docs");
      await expect(alert).toHaveCount(0);
      await expect(settings.locator('[data-server-id="peer"]')).toContainText("Peer");
    }
    expect(mutations).toEqual(["PUT /api/v1/mcp/servers/docs"]);
    expect(observation.pageErrors).toEqual([]);
  });
}
