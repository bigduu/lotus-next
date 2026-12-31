import { expect, open, test, type App } from "nsh/test"
import { api, bootstrap, origin } from "./composerHarness"

const list = api + "mcp/servers", plugins = api + "plugins"
const inventory = (a: App) => a.requests().filter(r => r.url === list || r.url === plugins)
async function launch() {
  let denied = 0, next = false, paused = false, release!: () => void
  const hold = new Promise<void>(resolve => { release = resolve })
  const a = await open("./CatalogVisitFixture.tsx", {
    platform: "macos", width: 1060, height: 800,
    storage: { "lotus.backend": origin, "lotus.preferences.v1": JSON.stringify({ advanced: true }) },
    network: {
      [api + "bootstrap"]: async () => {
        if (paused) { paused = false; await hold }
        if (denied === 200) return { body: { ...bootstrap.body, auth: {
          password_enabled: true, device_auth_enabled: false,
          policy: "credential_required", request_state: "anonymous",
        } } }
        return denied ? { status: denied } : bootstrap
      },
      [list]: () => ({ body: { servers: [{
        id: "local", name: next ? "New server" : "Old server", enabled: true,
        config: { transport: { type: "stdio", command: "fixture" } }, runtime: { status: "ready" },
      }] } }),
      [plugins]: { body: { plugins: [{
        id: "notes", name: "Notes", status: "installed", version: "1.0.0",
        source: { type: "npm", package: "notes", version: "1.0.0" },
      }] } },
      [api + "sessions?kind=root&limit=60&offset=0"]: { body: { sessions: [], total: 0 } },
      [api + "execute/defaults"]: { body: { provider: "local", model: "alpha" } },
      [origin + "/v1/bamboo/provider-catalog"]: { body: { providers: [], models: [] } },
    },
  })
  await a.waitFor("id:open-settings")
  return {
    a, allow: (status = 0) => { denied = status }, pause: () => { paused = true }, release,
    replace: async (n = 1) => {
      await a.keyboard.press("mod+j")
      await a.waitFor("text:Replaced " + n)
      next = true
    },
  }
}

async function refresh(a: App) {
  await a.waitFor("id:catalog-refresh")
  await a.press("id:catalog-refresh")
  await a.waitUntil(() => a.enabled("id:catalog-refresh"))
}

for (const action of ["general", "apps", "hidden", "reopen"]) {
  for (const status of [403, 503]) {
    test("catalog admission · " + action + " cannot inherit access after a login switch · " + status, async () => {
      const { a, allow, replace } = await launch()
      await a.press("id:open-settings")
      await a.waitFor("text:Old server")
      if (action === "hidden") await a.press("id:tab-general")
      await replace()
      allow(status)
      if (action !== "hidden") {
        await a.waitFor("id:catalog-error")
        await refresh(a)
      }
      if (action === "reopen") {
        await a.press("id:settings-back")
        await a.press("id:open-settings")
        await a.waitFor("id:connect-from-tab")
      } else {
        if (action === "general") await a.press("id:tab-general")
        await a.press(action === "apps" ? "id:tab-plugins" : "id:tab-mcp")
        await a.waitUntil(() => a.shows("id:catalog-error") || a.shows("id:catalog-card-0"))
      }
      expect(inventory(a).length).toBe(1)
      expect(a.shows("id:catalog-card-0") || a.shows("id:catalog-create")).toBe(false)
      allow()
      if (action === "reopen") {
        await a.press("id:settings-back")
        await a.press("id:open-settings")
      } else await refresh(a)
      await a.waitFor(action === "apps" ? "text:Notes" : "text:New server")
      expect(a.shows("text:Old server")).toBe(false)
      expect(inventory(a).length).toBe(2)
      expect(a.requests().some(r => r.method !== "GET")).toBe(false)
    })
  }
}

for (const initial of [true, false]) {
  test("catalog admission · replacing a login during " + (initial ? "initial check" : "refresh"), async () => {
    const { a, pause, release, replace } = await launch()
    if (!initial) {
      await a.press("id:open-settings")
      await a.waitFor("text:Old server")
      await replace()
      await a.waitFor("id:catalog-error")
    }
    const checks = () => a.requests().filter(r => r.url === api + "bootstrap").length
    const before = checks()
    pause()
    try {
      await a.press(initial ? "id:open-settings" : "id:catalog-refresh")
      await a.waitUntil(() => checks() === before + 1)
      await replace(initial ? 1 : 2)
    } finally {
      release()
    }
    await a.waitUntil(() => a.shows("id:catalog-card-0") ||
      (a.shows("id:catalog-error") && a.enabled("id:catalog-refresh")))
    expect(inventory(a).length).toBe(initial ? 0 : 1)
    expect(a.shows("id:catalog-card-0")).toBe(false)
    await refresh(a)
    await a.waitFor("text:New server")
    expect(inventory(a).length).toBe(initial ? 1 : 2)
  })
}

test("catalog admission · a verified replacement works across tabs and device controls survive a second switch", async () => {
  const { a, allow, replace } = await launch()
  await a.press("id:open-settings")
  await a.waitFor("text:Old server")
  await replace()
  await refresh(a)
  await a.waitFor("text:New server")
  await a.press("id:tab-plugins")
  await a.waitFor("text:Notes")
  await a.press("id:tab-general")
  await a.waitFor("id:draft-completion")
  await replace(2)
  allow(403)
  await a.waitFor("id:open-backend")
  expect(a.shows("id:draft-completion")).toBe(true)
  await a.press("id:open-backend")
  await a.waitFor("id:check-settings-access")
  expect(a.shows("id:backend-url")).toBe(true)
  await a.press("id:check-settings-access")
  await a.press("id:tab-mcp")
  await a.waitFor("id:connect-from-tab")
  expect(inventory(a).length).toBe(3)
  expect(a.requests().some(r => r.method !== "GET")).toBe(false)
})

for (const status of [200, 401, 403, 503]) {
  test("catalog admission · same-login MCP preflight · " + status, async () => {
    const { a, allow } = await launch()
    await a.press("id:open-settings")
    await a.waitFor("text:Old server")
    await a.press("id:catalog-card-0")
    await a.press("id:catalog-action-edit")
    await a.waitFor("id:catalog-field-deny")
    await a.type("id:catalog-field-deny", "remove")
    await a.press("id:confirm")
    await a.waitUntil(() => !a.shows("id:catalog-field-deny"))
    allow(status)
    await a.press("id:confirm")
    if (status === 503) {
      await a.waitFor("id:catalog-action-error")
      await a.press("id:cancel")
      await a.waitFor("id:catalog-field-deny")
      expect(a.value("id:catalog-field-deny")).toBe("remove")
      expect(a.shows("id:open-backend")).toBe(false)
      allow()
      await a.press("id:confirm")
      await a.waitUntil(() => !a.shows("id:catalog-field-deny"))
      await a.press("id:cancel")
      await a.waitFor("id:catalog-field-deny")
      expect(a.value("id:catalog-field-deny")).toBe("remove")
    } else {
      await a.waitFor("id:catalog-error")
      expect(a.shows("id:confirm") || a.shows("id:catalog-card-0")).toBe(false)
      await a.press("id:tab-plugins")
      await a.waitUntil(() => a.shows("id:catalog-error") || a.shows("id:catalog-card-0"))
      expect(inventory(a).length).toBe(1)
      allow()
      await refresh(a)
      await a.waitFor("text:Notes")
    }
    expect(a.requests().some(r => r.method !== "GET")).toBe(false)
  })
}
