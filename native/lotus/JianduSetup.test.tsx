import { expect, open, test, type App, type OpenOptions } from "nsh/test"

type Routes = Exclude<NonNullable<OpenOptions["network"]>, string>
const origin = "http://127.0.0.1:19351"
const base = origin + "/api/v1/"
const target = base + "plugins/official/jiandu/release"
const metrics = base + "metrics/memory/summary", setup = base + "plugins/jiandu/setup"
const trust = base + "plugins/official/jiandu/trust", install = base + "plugins/official/jiandu/install"
const inspect = "id:catalog-setup-jiandu", retry = "id:memory-retry"
const approve = "id:catalog-jiandu-trust", add = "id:catalog-jiandu-install"
const empty = { total_memories: 0, project_count: 0, by_scope: {}, by_type: {}, by_status: {} }
const release = { version: "1.2.3", manifest_url: "https://example.test/plugin", sha256: "2".repeat(64) }
const owner = {
  schema_version: 1, api: { canonical_base_path: "/api/v1" }, server: { product: "bamboo" },
  auth: { policy: "open", password_enabled: false, device_auth_enabled: false, request_state: "local_bypass" },
}
const missing = {
  plugin_id: "jiandu", release, external_client: null,
  installed: { state: "missing", version: null, reason: null },
  host: { os: "macos", arch: "aarch64", libc: null, supported: true, reason: null },
  install: { available: true, reason: null }, trust: { trusted: true, reason: null },
}
const untrusted = {
  ...missing, install: { available: false, reason: "publisher_not_trusted" },
  trust: { trusted: false, reason: "publisher_not_trusted" },
  trust_action: {
    available: true, reason: null, expected_revision: 4,
    publisher: { algorithm: "ed25519", label: "Fixture", public_key: "b".repeat(64) },
  },
}
const inactive = {
  ...missing, install: { available: false, reason: "already_installed" },
  installed: { state: "unverified", version: release.version, reason: "unverified_install" },
}
const ready = {
  ...inactive, installed: { state: "ready", version: release.version, reason: null },
  external_client: { command: "/fixture/jiandu", args: ["--data-dir", "/fixture/private"] },
}
const writes = (a: App) => a.requests().filter(r => r.method !== "GET")
const checks = (a: App) => a.requests().filter(r => r.url === setup).length
const has = (a: App, part: string) => a.texts().some(s => s.includes(part))
const inventory = (name: string) => ({ plugins: [{
  id: "jiandu", name, version: release.version, status: "installed",
  source: { type: "npm" }, registered: { mcp_server_ids: [] },
}] })
async function start(extra: Routes = {}, locale = "zh-CN", tab = "jiandu", reconnect = "") {
  const a = await open("./CatalogFixture.tsx", {
    width: 510, height: 700, platform: "macos",
    host: { params: { reconnect } },
    storage: { "lotus.preferences.v1": JSON.stringify({ locale }) },
    network: {
      [base + "bootstrap"]: { body: owner },
      [base + "mcp/servers"]: { body: { servers: [] } },
      [base + "plugins"]: { body: inventory("Jiandu") },
      [metrics]: { status: 503, body: { error: "private reason" } },
      [target]: { body: { id: "jiandu", version: release.version } },
      [setup]: { body: missing },
      ...extra,
    },
  })
  await a.press("id:tab-" + tab)
  if (tab === "plugins") {
    await a.waitFor("id:catalog-card-0")
    await a.press("id:catalog-card-0")
    await a.waitFor(inspect)
  } else await a.waitUntil(() => a.shows(retry) || a.shows("id:catalog-error") || a.shows("id:catalog-empty"))
  return a
}

const copy = "id:catalog-jiandu-copy"
const bootstrap = base + "bootstrap"
const unavailable = (a: App) => has(a, "无法核对插件配置")
for (const tab of ["jiandu", "plugins"]) {
  test("Jiandu owner · " + tab + " refuses a stale page before checking, and recovers on explicit retry", async () => {
    let status = 200
    const a = await start({
      [metrics]: { body: empty },
      [bootstrap]: () => ({ status, body: owner }),
      [setup]: { body: ready },
    }, "zh-CN", tab)
    await a.waitFor(inspect)
    for (status of [403, 503]) {
      await a.press(inspect)
      await a.waitUntil(() => a.enabled(inspect) && (unavailable(a) || a.shows(copy)))
      expect(checks(a)).toBe(0)
      expect(a.shows(copy)).toBe(false)
    }
    status = 200
    await a.press(inspect)
    await a.waitFor(copy)
    expect(checks(a)).toBe(1)
    expect(writes(a)).toEqual([])
  })

  test("Jiandu owner · " + tab + " hides a late setup report after admission expires", async () => {
    let revoked = false
    const a = await start({
      [metrics]: { body: empty },
      [bootstrap]: () => revoked ? { status: 401 } : { body: owner },
      [setup]: () => { revoked = true; return { body: untrusted, delay: 120 } },
    }, "zh-CN", tab)
    await a.press(inspect)
    await a.waitUntil(() => unavailable(a) || a.shows(approve))
    expect(a.shows(approve)).toBe(false)
    expect(checks(a)).toBe(1)
    expect(writes(a)).toEqual([])
  })

  test("Jiandu owner · " + tab + " checks the owner after rereading private copy data", async () => {
    let reads = 0, revoked = false
    const a = await start({
      [metrics]: { body: empty },
      [bootstrap]: () => revoked ? { status: 403 } : { body: owner },
      [setup]: () => { revoked = ++reads === 2; return { body: ready, delay: revoked ? 120 : 0 } },
    }, "zh-CN", tab)
    await a.press(inspect)
    await a.waitFor(copy)
    await a.press(copy)
    await a.press("id:confirm")
    await a.waitUntil(() => a.shows("id:catalog-action-error") || !a.shows("id:confirm"))
    expect(checks(a)).toBe(2)
    expect(has(a, "copies=")).toBe(false)
    expect(has(a, "/fixture/private")).toBe(false)
    await a.press("id:cancel")
    expect(a.shows(copy)).toBe(false)
    revoked = false
    await a.press(inspect)
    await a.waitFor(copy)
    await a.press(copy)
    await a.press("id:confirm")
    await a.waitUntil(() => !a.shows("id:confirm") && has(a, "copies=1"))
    expect(writes(a)).toEqual([])
  })
}

for (const replacement of ["account", "version"]) {
  test("Jiandu owner · a new " + replacement + " at the same origin invalidates the old decision", async () => {
    let version = "2026.12.40"
    const a = await start({
      [metrics]: { body: empty },
      [bootstrap]: () => ({ body: { ...owner, server: { ...owner.server, version } } }),
      [setup]: { body: ready },
    }, "zh-CN", "jiandu", replacement === "account" ? "manual" : "")
    await a.press(inspect)
    await a.waitFor(copy)
    if (replacement === "account") {
      await a.press("id:catalog-reconnect")
      await a.waitUntil(() => has(a, "replaced"))
      expect(a.shows(copy) || a.shows(inspect)).toBe(false)
      expect(a.shows("id:catalog-error")).toBe(true)
    } else {
      version = "2026.12.41"
      await a.press(copy)
      await a.press("id:confirm")
      await a.waitUntil(() => a.shows("id:catalog-action-error") || !a.shows("id:confirm"))
    }
    expect(checks(a)).toBe(1)
    expect(has(a, "copies=")).toBe(false)
    expect(writes(a)).toEqual([])
  })
}

const refreshedSummary = {
  total_memories: 2, project_count: 1, by_scope: { project: 1, global: 1 },
  by_type: { user: 2 }, by_status: { active: 2 },
}
for (const tab of ["jiandu", "plugins"]) {
  for (const change of ["account", "owner", "denied", "stable"]) {
    test("Jiandu refresh · " + tab + " publishes only a verified inventory · " + change, async () => {
      let loads = 0
      const summary = tab === "jiandu"
      const a = await start({
        [bootstrap]: () => change === "owner" && loads === 2 ? { status: 403 } : { body: owner },
        [setup]: { body: ready },
        [summary ? metrics : base + "plugins"]: () => {
          if (++loads !== 2) return { body: summary ? empty : inventory("Jiandu") }
          if (change === "denied") return { status: 403 }
          return {
            body: summary ? refreshedSummary : inventory("Reviewed Inventory"),
            delay: change === "account" ? 1000 : 180,
          }
        },
      }, "zh-CN", tab, change === "account" ? "afterCopy" : "")
      await a.press(inspect)
      await a.waitFor(copy)
      await a.press(copy)
      await a.press("id:confirm")
      await a.waitUntil(() => loads === 2)
      if (change === "account") await a.waitUntil(() => has(a, "replaced"))
      await a.waitUntil(() => !a.shows("id:confirm"))
      expect(has(a, "copies=1")).toBe(true)
      expect(has(a, summary ? "共 2 条记忆" : "Reviewed Inventory")).toBe(change === "stable")
      expect(has(a, "已复制 MCP 配置")).toBe(change === "stable")
      expect(a.shows("id:catalog-error")).toBe(change !== "stable")
      await a.press("id:catalog-refresh")
      await a.waitFor(summary ? "id:catalog-empty" : "id:catalog-card-0")
      expect(loads).toBe(3)
      expect(checks(a)).toBe(2)
      expect(has(a, "copies=1")).toBe(true)
      expect(writes(a)).toEqual([])
    })
  }
}

test("Jiandu refresh · a lost final admission after trust leaves only a read-only retry", async () => {
  let loads = 0, submitted = false
  const a = await start({
    [bootstrap]: () => loads === 2 ? { status: 503 } : { body: owner },
    [base + "plugins"]: () => ({ body: inventory(++loads === 2 ? "Previous Inventory" : "Jiandu") }),
    [setup]: () => ({ body: submitted ? missing : untrusted }),
    ["POST " + trust]: () => { submitted = true; return { body: {} } },
  }, "zh-CN", "plugins")
  await a.press(inspect)
  await a.waitFor(approve)
  await a.press(approve)
  await a.press("id:confirm")
  await a.waitUntil(() => !a.shows("id:confirm"))
  expect(a.shows("id:catalog-error")).toBe(true)
  expect(has(a, "Previous Inventory") || a.shows(approve) || a.shows(add)).toBe(false)
  await a.press("id:catalog-refresh")
  await a.waitFor("id:catalog-card-0")
  expect(loads).toBe(3)
  expect(checks(a)).toBe(3)
  expect(writes(a).map(r => r.url)).toEqual([trust])
})

test("Jiandu owner · late discovery cannot authorize an install from a healthy overview", async () => {
  let discoveries = 0
  const a = await start({
    [metrics]: { body: empty },
    [bootstrap]: () => discoveries === 2 ? { status: 403 } : { body: owner },
    [target]: () => ({ body: { id: "jiandu", version: release.version }, delay: ++discoveries === 2 ? 120 : 0 }),
    ["POST " + install]: { status: 403 },
  })
  await a.press(inspect)
  await a.waitFor(add)
  await a.press(add)
  await a.press("id:confirm")
  await a.waitUntil(() => a.shows("id:catalog-action-error") || writes(a).length > 0)
  expect(discoveries).toBe(2)
  expect(writes(a)).toEqual([])
})

test("Jiandu owner · a late plugin receipt after revocation cannot claim success or repeat trust", async () => {
  let submitted = false, revoked = false
  const a = await start({
    [bootstrap]: () => revoked ? { status: 403 } : { body: owner },
    [setup]: () => { revoked = submitted; return { body: submitted ? missing : untrusted, delay: submitted ? 120 : 0 } },
    ["POST " + trust]: () => { submitted = true; return { body: {} } },
  }, "zh-CN", "plugins")
  await a.press(inspect)
  await a.waitFor(approve)
  await a.press(approve)
  await a.press("id:confirm")
  await a.waitUntil(() => !a.shows("id:confirm"))
  expect(a.shows("id:catalog-error")).toBe(true)
  expect(a.shows(approve) || a.shows(add)).toBe(false)
  await a.press("id:catalog-refresh")
  await a.waitFor("id:catalog-card-0")
  expect(writes(a).map(r => r.url)).toEqual([trust])
  expect(checks(a)).toBe(3)
})

test("summary failure offers an explicit check and a separate retry, never a speculative install", async () => {
  let reads = 0
  const a = await start({ [metrics]: () => ++reads > 2 ? { body: empty } : { status: 503 } })
  expect(a.shows(inspect)).toBe(true)
  expect(has(a, "GitHub") && has(a, "npm")).toBe(true)
  expect(a.shows("id:catalog-empty")).toBe(false)
  expect(a.shows(add)).toBe(false)
  await a.press("id:catalog-refresh")
  await a.waitFor(retry)
  expect(checks(a)).toBe(0)
  expect(a.requests().some(r => r.url === target)).toBe(false)
  await a.press(inspect)
  await a.waitFor(add)
  expect(has(a, "无需安装 Jiandu.app")).toBe(true)
  expect(a.layout(add)?.clipped).toBe(false)
  await a.press("id:catalog-english")
  await a.waitUntil(() => has(a, "Jiandu.app is optional"))
  expect(has(a, "Add Jiandu")).toBe(true)
  await a.press(retry)
  await a.waitFor("id:catalog-empty")
  expect(a.shows(add) || a.shows(retry) || has(a, "Jiandu.app")).toBe(false)
  expect(checks(a)).toBe(1)
  expect(writes(a)).toEqual([])
})

test("the full settings view keeps Jiandu setup reachable with no conversation", async () => {
  const a = await open("./App.tsx", {
    width: 1180, height: 870, platform: "macos",
    storage: { "lotus.backend": origin },
    network: {
      [base + "bootstrap"]: { body: owner },
      [base + "sessions?kind=root&limit=60&offset=0"]: { body: { sessions: [], total: 0 } },
      [base + "execute/defaults"]: { body: { provider: "local", model: "alpha", default_session_permission_mode: "default" } },
      [origin + "/v1/bamboo/provider-catalog"]: { body: {
        providers: [{ id: "local", enabled: true, display_name: "Model" }],
        models: [{ reference: { provider: "local", model: "alpha" } }],
      } },
      [metrics]: { status: 503 },
      [target]: { body: { id: "jiandu", version: release.version } },
      [setup]: { body: missing },
    },
  })
  await a.waitUntil(() => a.enabled("id:permission"))
  await a.press("id:settings")
  await a.type("id:settings-search", "jiandu memory")
  await a.press("id:tab-jiandu")
  await a.waitFor(retry)
  expect(a.enabled("id:memory-open")).toBe(false)
  expect(checks(a)).toBe(0)
  await a.press(inspect)
  await a.waitFor(add)
  expect(a.layout(add)?.clipped).toBe(false)
  await a.press(add)
  await a.waitFor("id:confirm")
  await a.keyboard.press("escape")
  await a.waitUntil(() => !a.shows("id:confirm"))
  expect(writes(a).filter(r => r.url.includes("/plugins/"))).toEqual([])
})

for (const [name, detail] of [
  ["disabled install", { install: { available: true, reason: "disabled" } }],
  ["invalid target", { release: { ...release, version: "private URL" } }],
  ["installed version", { installed: { ...missing.installed, version: "1.2.0" } }],
] as const) test("contradictory " + name + " metadata cannot enable setup", async () => {
  const a = await start({ [setup]: { body: { ...missing, ...detail } } })
  await a.press(inspect)
  await a.waitUntil(() => a.shows(add) || has(a, "无法核对插件配置"))
  expect(a.shows(add) || has(a, "Jiandu.app") || has(a, "private")).toBe(false)
  expect(writes(a)).toEqual([])
})

for (const stage of ["report", "approval"]) test("a revoked owner during the " + stage + " stops the decision", async () => {
  let checks = 0
  const a = await start({
    [base + "bootstrap"]: () => ({ body: checks < (stage === "report" ? 1 : 2) ? owner : {} }),
    [setup]: () => { checks++; return { body: missing } },
    ["POST " + install]: { status: 403 },
  })
  await a.press(inspect)
  if (stage === "approval") {
    await a.waitFor(add)
    await a.press(add)
    await a.press("id:confirm")
    await a.waitUntil(() => a.shows("id:catalog-action-error") || writes(a).length > 0)
  } else {
    await a.waitUntil(() => a.shows(add) || has(a, "无法核对插件配置"))
    expect(a.shows(add)).toBe(false)
  }
  expect(writes(a)).toEqual([])
})

test("lost installation acknowledgement is never replayed on refresh", async () => {
  const a = await start({ ["POST " + install]: { status: 503 } })
  await a.press(inspect)
  await a.press(add)
  await a.press("id:confirm")
  await a.waitFor("id:catalog-error")
  await a.press("id:catalog-refresh")
  await a.waitFor(retry)
  expect(a.shows(add)).toBe(false)
  expect(writes(a).map(r => r.url)).toEqual([install])
})

for (const [name, reply, note] of [
  ["denied", { status: 403 }, "无权查看记忆概览"],
  ["unauthenticated", { status: 401 }, "无权查看记忆概览"],
  ["unsupported", { status: 404 }, "暂时无法加载记忆概览"],
  ["scoped", { body: { ...empty, project_key: "private" } }, "无法核对记忆统计"],
  ["inconsistent", { body: { ...empty, total_memories: 4 } }, "无法核对记忆统计"],
  ["invalid json", { body: "broken" }, "无法核对记忆统计"],
] as const)
  test("no setup probe for " + name + " overview", async () => {
    const a = await start({ [metrics]: reply })
    expect(has(a, note)).toBe(true)
    expect(a.shows(retry)).toBe(true)
    expect(a.shows(inspect) || a.shows("id:catalog-empty")).toBe(false)
    expect(checks(a)).toBe(0)
    expect(writes(a)).toEqual([])
  })

for (const [name, reply, note] of [
  ["incomplete", { body: { ...inactive, installed: { ...inactive.installed, state: "installing" } } }, "接入尚未完成"],
  ["ready", { body: ready }, "无法确认记忆统计失败的原因"],
  ["unverified", { body: inactive }, "无法确认记忆统计失败的原因"],
  ["unsupported", { body: { ...missing, host: { ...missing.host, supported: false },
    install: { available: false, reason: "unsupported_host" } } }, "不支持此插件版本"],
  ["disabled", { body: { ...missing, install: { available: false, reason: "disabled" } } }, "暂未提供安装操作"],
  ["malformed", { body: { plugin_id: "jiandu", installed: missing.installed } }, "无法核对插件配置"],
  ["wrong plugin", { body: { ...missing, plugin_id: "nova" } }, "无法核对插件配置"],
  ["offline", { status: 503 }, "无法核对插件配置"],
] as const)
  test("setup cannot offer a write or invent missing statistics · " + name, async () => {
    const a = await start({ [setup]: reply })
    expect(a.shows(inspect)).toBe(true)
    await a.press(inspect)
    await a.waitUntil(() => has(a, note))
    expect(a.shows(approve) || a.shows(add) || a.shows("id:catalog-jiandu-copy")).toBe(false)
    expect(a.shows("id:catalog-empty") || has(a, "private")).toBe(false)
    expect(a.requests().some(r => r.url === target)).toBe(false)
    expect(writes(a)).toEqual([])
  })

for (const [locale, label] of [
  ["zh-CN", "无需安装 Jiandu.app"], ["zh-TW", "不需安裝 Jiandu.app"],
  ["en-US", "Jiandu.app is optional"], ["ja-JP", "Jiandu.app は任意です"],
  ["fr-FR", "Jiandu.app est facultative"], ["hi-IN", "Jiandu.app वैकल्पिक है"],
]) test("setup guidance is localized in " + locale, async () => {
  const a = await start({}, locale)
  expect(a.shows(inspect)).toBe(true)
  await a.press(inspect)
  await a.waitFor(add)
  expect(has(a, label)).toBe(true)
  expect(writes(a)).toEqual([])
})

test("publisher trust cannot start installation and the install has its own reviewed release", async () => {
  let trusted = false, installed = false
  const a = await start({
    [metrics]: () => installed ? { body: empty } : { status: 503 },
    [setup]: () => ({ body: installed ? ready : trusted ? missing : untrusted }),
    ["POST " + trust]: r => {
      expect(JSON.parse(r.body!)).toEqual({ expected_revision: 4, expected_public_key: "b".repeat(64) })
      trusted = true
      return { body: {} }
    },
    ["POST " + install]: r => {
      expect(JSON.parse(r.body!)).toEqual({ version: "1.2.3" })
      installed = true
      return { body: {} }
    },
  })
  expect(a.shows(inspect)).toBe(true)
  await a.press(inspect)
  await a.waitFor(approve)
  expect(a.shows(add)).toBe(false)
  await a.press(approve)
  await a.waitFor("id:confirm")
  expect(has(a, "Fixture") && has(a, "b".repeat(64))).toBe(true)
  expect(writes(a)).toEqual([])
  await a.press("id:confirm")
  await a.waitUntil(() => trusted && a.enabled(inspect) && !a.shows("id:confirm"))
  expect(a.shows(add)).toBe(false)
  await a.press(inspect)
  await a.waitFor(add)
  await a.press(add)
  await a.waitFor("id:confirm")
  expect(has(a, "1.2.3")).toBe(true)
  expect(writes(a).map(r => r.url)).toEqual([trust])
  await a.press("id:confirm")
  await a.waitFor("id:catalog-empty")
  expect(writes(a).map(r => r.url)).toEqual([trust, install])
  expect(a.shows(retry) || a.shows(add)).toBe(false)
})

for (const change of ["host", "tab", "retry"]) test("a late setup check cannot replace the new " + change, async () => {
  let reads = 0
  const a = await start({
    [metrics]: () => ++reads > 1 ? { body: empty } : { status: 503 },
    [metrics.replace("19351", "19352")]: { body: empty },
    [setup]: { body: untrusted, delay: 750 },
  })
  expect(a.shows(inspect)).toBe(true)
  await a.press(inspect)
  await a.waitUntil(() => checks(a) === 1)
  expect(a.enabled(inspect)).toBe(false)
  if (change === "tab") await a.press("id:tab-mcp")
  await a.press(change === "tab" ? "id:tab-jiandu" : change === "retry" ? retry : "id:switch-host")
  await a.waitFor("id:catalog-empty")
  await a.wait(900)
  expect(a.shows(approve) || a.shows(retry) || has(a, "Jiandu.app")).toBe(false)
  expect(checks(a)).toBe(1)
  expect(writes(a)).toEqual([])
})

for (const change of ["owner", "release", "install", "host"]) test("recheck " + change + " before installation", async () => {
  let changed = false
  const a = await start({
    [base + "bootstrap"]: () => ({ body: changed && change === "owner" ? {} : owner }),
    [setup]: () => ({ body: !changed ? missing : change === "release"
      ? { ...missing, release: { ...release, sha256: "0".repeat(64) } }
      : change === "host" ? { ...missing, host: { ...missing.host, arch: "x86_64" } }
      : change === "install" ? inactive : missing }),
  })
  expect(a.shows(inspect)).toBe(true)
  await a.press(inspect)
  await a.waitFor(add)
  await a.press(add)
  await a.waitFor("id:confirm")
  changed = true
  await a.press("id:confirm")
  await a.waitFor("id:catalog-action-error")
  expect(writes(a)).toEqual([])
})

test("a revoked owner has no access to setup metadata on a stale settings screen", async () => {
  const a = await start({ [base + "bootstrap"]: { body: {} } })
  expect(a.shows(inspect)).toBe(true)
  await a.press(inspect)
  await a.waitUntil(() => has(a, "无法核对插件配置"))
  expect(checks(a)).toBe(0)
  expect(writes(a)).toEqual([])
})

test("installation reviews the discovery target and does not submit the bundled floor", async () => {
  let installed = false
  const actual = {
    ...ready, release: { ...release, version: "1.4.0" },
    installed: { ...ready.installed, version: "1.4.0" },
  }
  const a = await start({
    [metrics]: () => installed ? { body: empty } : { status: 500 },
    [setup]: () => ({ body: installed ? actual : missing }),
    [target]: { body: { id: "jiandu", version: "1.4.0" } },
    ["POST " + install]: () => { installed = true; return { body: {} } },
  })
  expect(a.requests().some(r => r.url === target)).toBe(false)
  await a.press(inspect)
  await a.waitFor(add)
  await a.press(add)
  await a.waitFor("id:confirm")
  expect(has(a, "1.4.0") && !has(a, "1.2.3")).toBe(true)
  expect(writes(a)).toEqual([])
  await a.press("id:confirm")
  await a.waitFor("id:catalog-empty")
  expect(a.requests().filter(r => r.url === target).length).toBe(2)
  expect(writes(a).map(r => JSON.parse(r.body!))).toEqual([{ version: "1.4.0" }])
})

for (const [reason, response] of [
  ["offline", { status: 503 }],
  ["wrong app", { body: { id: "nova", version: "1.3.0" } }],
  ["invalid", { body: { id: "jiandu", version: "latest" } }],
  ["below floor", { body: { id: "jiandu", version: "1.0.0" } }],
] as const) test("an unavailable target permits only rechecking · " + reason, async () => {
  let retried = false
  const a = await start({ [target]: () => retried ? { body: { id: "jiandu", version: "1.3.0" } } : response })
  await a.press(inspect)
  await a.waitUntil(() => a.shows(add) || has(a, "无法确认最新版本"))
  expect(a.shows(add)).toBe(false)
  expect(has(a, "无需安装 Jiandu.app")).toBe(true)
  retried = true
  await a.press(inspect)
  await a.waitFor(add)
  expect(has(a, "无法确认最新版本")).toBe(false)
  expect(writes(a)).toEqual([])
})

for (const changed of [true, false]) test("an interrupted version review must restart · changed=" + changed, async () => {
  let reads = 0
  const a = await start({ [target]: () => {
    reads++
    if (reads === 2 && !changed) return { status: 503 }
    return { body: { id: "jiandu", version: reads === 1 ? "1.3.0" : "1.4.0" } }
  } })
  await a.press(inspect)
  await a.waitFor(add)
  await a.press(add)
  await a.waitFor("id:confirm")
  expect(has(a, "1.3.0")).toBe(true)
  await a.press("id:confirm")
  await a.waitUntil(() => !a.shows("id:confirm"))
  expect(has(a, changed ? "版本已变化" : "无法确认最新版本")).toBe(true)
  expect(a.shows(add)).toBe(false)
  await a.press(inspect)
  await a.waitFor(add)
  await a.press(add)
  await a.waitFor("id:confirm")
  expect(has(a, "1.4.0")).toBe(true)
  expect(writes(a)).toEqual([])
})

for (const [action, failure] of [[approve, "offline"], [add, "offline"], [add, "changed"]]) {
  test("a failed setup review cancels the decision · " + action + " " + failure, async () => {
    let reads = 0
    const report = action === approve ? untrusted : missing
    const a = await start({
      [setup]: () => {
        if (++reads !== 2) return { body: report }
        return failure === "offline" ? { status: 503 } : { body: { ...report, release: { ...release, version: "1.3.0" } } }
      },
    })
    await a.press(inspect)
    await a.waitFor(action)
    await a.press(action)
    await a.waitFor("id:confirm")
    await a.press("id:confirm")
    await a.waitUntil(() => !a.shows("id:confirm") || a.shows("id:catalog-action-error"))
    expect(a.shows("id:confirm") || a.shows(action)).toBe(false)
    expect(has(a, failure === "offline" ? "无法核对插件配置" : "版本已变化")).toBe(true)
    await a.press(inspect)
    await a.waitFor(action)
    expect(writes(a)).toEqual([])
  })
}
