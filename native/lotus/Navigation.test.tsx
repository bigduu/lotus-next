import { expect, open, test } from "nsh/test"

for (const width of [208, 252, 289]) {
  test(`the ${width}px sidebar keeps a single-line product name and four separate action targets`, async () => {
    const app = await open("./App.tsx", {
      platform: "macos",
      width: 1200,
      height: 800,
      storage: { "lotus.layout.v1": JSON.stringify({ left: width }) },
    })
    await app.waitUntil(() => app.layout("id:navigation")?.width === width)
    const title = app.layout("id:navigation-brand")!
    // The managed build spells the same label as Bamboo, which needs the wider slot.
    expect(title.width >= (width === 208 ? 56 : 64)).toBe(true)
    expect(title.y >= 0 && title.height <= 24 && !title.clipped).toBe(true)
    let right = title.x + title.width
    for (const id of ["projects", "open-dubhive-sidebar", "project-trees", "collapse"]) {
      const button = app.layout("id:" + id)!
      expect([button.width, button.height]).toEqual([32, 32])
      expect(!button.clipped && button.x >= right && button.x + button.width <= width).toBe(true)
      right = button.x + button.width
    }
  })
}

test("the Dubhive entry grants a local Bamboo project to a Dubhive project", async () => {
  const base = "http://127.0.0.1:19321"
  const clients = base + "/api/v1/dubhive/clients"
  const workspace = base + "/api/v1/dubhive/workspace"
  const code = "8140032c-4182-4c95-b2d9-e83ebf78fba7"
  const app = await open("./App.tsx", {
    platform: "macos", width: 1200, height: 800, storage: { "lotus.backend": base },
    network: {
      [base + "/api/v1/bootstrap"]: { body: {
        schema_version: 1, server: { product: "bamboo" }, api: { canonical_base_path: "/api/v1" },
        auth: { password_enabled: false, device_auth_enabled: false, policy: "open", request_state: "local_bypass" },
      } },
      [base + "/api/v1/sessions?kind=root&limit=60&offset=0"]: { body: { sessions: [], total: 0 } },
      [base + "/v1/bamboo/provider-catalog"]: { body: {
        providers: [{ id: "local", enabled: true, display_name: "Local" }],
        models: [{ reference: { provider: "local", model: "alpha" } }],
      } },
      [base + "/api/v1/execute/defaults"]: { body: { provider: "local", model: "alpha" } },
      [clients]: { body: { clients: [{ profile: "", device_id: "local", name: "Mac", target_id: "team", target_name: "Team",
        projects: [{ id: "abc", name: "Lotus QA", key: null }] }] } },
      ["POST " + workspace]: { body: { url: "http://127.0.0.1:49231", code } },
      ["POST " + clients]: { body: { key: "grant-1" } },
    },
  })
  await app.waitFor("id:open-dubhive-sidebar")
  await app.press("id:open-dubhive-sidebar")
  await app.waitFor("id:dubhive-actions-board")
  await app.press("id:dubhive-actions-board")
  await app.waitUntil(() => app.openedUrls().length === 1)
  expect(app.openedUrls()).toEqual(["http://127.0.0.1:49231/lotus-launch.html#" + code])
  expect(JSON.parse(app.requests().find(r => r.url === workspace)!.body!)).toEqual({ op: "open", embedded: false })
  await app.press("id:open-dubhive-sidebar")
  await app.waitFor("id:dubhive-actions-binding")
  await app.press("id:dubhive-actions-binding")
  await app.waitFor("id:dubhive-project")
  await app.press("id:dubhive-project")
  await app.press("text:Lotus QA")
  await app.press("id:confirm")
  await app.waitUntil(() => app.requests().some(r => r.url === clients && r.method === "POST"))
  const sent = app.requests().find(r => r.url === clients && r.method === "POST")!
  expect(JSON.parse(String(sent.body))).toEqual({ device_id: "local", profile: "", target_id: "team", expected: "", project_id: "abc" })
})
