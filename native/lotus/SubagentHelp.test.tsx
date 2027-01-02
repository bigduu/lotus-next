import { expect, open, test, type App, type OpenOptions } from "nsh/test"
import { bootstrap } from "./composerHarness"

const base = "http://127.0.0.1:19329/api/v1/"
const other = "http://127.0.0.1:19330/api/v1/"
const snapshot = "bamboo/settings/provider-instances"
const config = "bamboo/config"
const ref = { provider: "local", model: "alpha", reasoning_effort: "max" }
function providers(mapped = true, ultra = false) {
  return {
    default_provider_instance_id: "local",
    instances: [{ id: "local", label: "Local", type: "openai", enabled: true, config: { runtime_models: ["alpha"] } }],
    features: { chat_ultra_by_default: ultra },
    defaults: { chat: ref, ...(mapped && { sub_agent: ref, subagent_models: { worker: ref } }) },
  }
}
const response = (depth: unknown) => ({
  body: { subagents: { max_spawn_depth: depth, max_concurrent: 91 }, secret: "private-setting" },
})
const general = "id:sub_agent", worker = "id:subagent:worker"
const control = (role = general) => role + "-help"
const effort = (app: App, role: string) =>
  app.accessibility(role + "-effort")?.children.find(node => node.role === "combobox")
const reads = (app: App) => app.requests().filter(r => r.method === "GET" && r.url.endsWith("/" + config))
const writes = (app: App) => app.requests().filter(r => r.method !== "GET")

type Routes = Exclude<NonNullable<OpenOptions["network"]>, string>
async function start(routes: Routes = {}, locale = "en-US", width = 950) {
  const app = await open("./ProviderFixture.tsx", {
    width, height: 860, platform: "macos", host: { params: { switchHost: true } },
    storage: { "lotus.preferences.v1": JSON.stringify({ locale }) },
    network: {
      [base + snapshot]: { body: providers() }, [base + "bootstrap"]: bootstrap,
      [base + config]: response(2), ...routes,
    },
  })
  await app.press("id:providers")
  await app.waitFor("id:provider-advanced")
  expect(app.count(control())).toBe(0)
  await app.press("id:provider-advanced")
  await app.waitFor(general + "-effort")
  expect(reads(app).length).toBe(0)
  expect(app.requests().some(r => r.url.endsWith("/bootstrap"))).toBe(false)
  return app
}

async function visible(app: App, id: string, area = "id:provider-scroll") {
  for (let i = 0; i < 4; i++) {
    const box = app.layout(id)!, pane = app.layout(area)!
    if (box.y >= pane.y && box.y + box.height <= pane.y + pane.height) return
    await app.scroll(area, box.y - pane.y - 80)
    await app.wait(80)
  }
  throw Error("Cannot reach " + id)
}

test("Settings exposes the unassigned default without a first-paint configuration read", async () => {
  const origin = new URL(base).origin
  const app = await open("./App.tsx", {
    platform: "macos", width: 1380, height: 960,
    storage: { "lotus.backend": origin, "lotus.preferences.v1": JSON.stringify({ locale: "en-US" }) },
    network: {
      [base + "sessions?kind=root&limit=60&offset=0"]: { body: { sessions: [], total: 0 } },
      [base + "execute/defaults"]: { body: ref },
      [base + "bootstrap"]: bootstrap,
      [origin + "/v1/bamboo/provider-catalog"]: { body: { providers: [], models: [] } },
      [base + snapshot]: { body: providers(false) },
      [base + config]: response(3),
    },
  })
  await app.waitUntil(() => app.enabled("id:permission"))
  await app.press("id:settings")
  await app.waitFor("id:configure-model")
  await app.press("id:tab-providers")
  await app.waitFor("id:provider-advanced")
  await app.press("id:provider-advanced")
  await app.waitFor(control())
  expect(reads(app).length).toBe(0)
  const prior = writes(app)
  await visible(app, control(), "id:settings-scroll")
  await app.press(control())
  await app.waitFor(general + "-limit")
  expect(reads(app).length).toBe(1)
  expect(writes(app)).toEqual(prior)
  expect(app.enabled("id:provider-save")).toBe(false)
})

for (const [locale, title, priority, rule] of [
  ["zh-CN", "委派", "优先", "明确允许"],
  ["en-US", "delegation", "takes precedence", "explicitly"],
  ["zh-TW", "委派", "優先", "明確允許"],
  ["ja-JP", "委任", "優先", "明示"],
  ["fr-FR", "délégation", "prioritaire", "explicitement"],
  ["hi-IN", "कार्य", "प्राथमिकता", "स्पष्ट"],
]) {
  test("compact subagent help and the disabled effort are accessible without a saved mapping · " + locale, async () => {
    const app = await start({ [base + snapshot]: { body: providers(false) }, [base + config]: { status: 403 } }, locale, 390)
    expect(app.count(control())).toBe(1)
    expect(app.count(control(worker))).toBe(0)
    expect(app.enabled(general + "-provider")).toBe(true)
    expect(app.enabled(general + "-effort")).toBe(false)
    expect(effort(app, general)?.description?.includes("Ultra")).toBe(true)
    expect(app.accessibility(control())?.label?.includes(title)).toBe(true)
    expect(app.accessibility(control())?.expanded).toBe(false)
    await visible(app, control())
    await app.press(control())
    await app.waitFor(general + "-example")
    expect(app.accessibility(control())?.expanded).toBe(true)
    const body = app.texts().join(" ")
    for (const fragment of [priority, rule, "max", "Ultra", "defaults.subagent_models", "3 → 4", "4 → 5"])
      expect(body.includes(fragment)).toBe(true)
    for (const id of [control(), general + "-guide", general + "-example"]) {
      const box = app.layout(id)!
      expect(box.x >= 0 && box.x + box.width <= 391 && box.height > 0).toBe(true)
    }
    expect(app.count(general + "-limit")).toBe(0)
    expect(app.enabled("id:provider-save")).toBe(false)
    expect(reads(app).length).toBe(1)
    expect(writes(app)).toEqual([])
  })
}

test("each role opens help on demand and the keyboard can close and reopen it", async () => {
  const app = await start()
  expect(effort(app, general)?.label).toBe("Sub-agent reasoning level")
  expect(effort(app, worker)?.label).toBe("Subagent worker reasoning level")
  expect(app.count(control(worker))).toBe(1)
  expect(app.count(control("id:chat")) + app.count(control("id:fast"))).toBe(0)
  for (const role of [general, worker]) {
    const hint = effort(app, role)?.description
    expect(hint?.includes("max") && hint.includes("Ultra") && hint.includes("takes precedence")).toBe(true)
  }
  expect(app.accessibility(control(worker))?.label?.includes("worker")).toBe(true)
  await visible(app, control(worker))
  await app.press(control(worker))
  await app.waitFor(worker + "-limit")
  expect(app.texts().join(" ").includes("configured limit is 2")).toBe(true)
  expect(app.count(worker + "-example")).toBe(0)
  expect(app.texts().join(" ").includes("private-setting")).toBe(false)
  await app.keyboard.press("space")
  await app.waitUntil(() => !app.count(worker + "-guide"))
  await app.keyboard.press("enter")
  await app.waitFor(worker + "-limit")
  expect(reads(app).length).toBe(2)
  expect(app.shows("text:clean-0")).toBe(true)
  expect(writes(app)).toEqual([])
})

test("different default and mapped efforts survive help, save and reload without changing Chat Ultra", async () => {
  const before = providers(true, true)
  const defaults = {
    sub_agent: { ...ref, reasoning_effort: "low" },
    subagent_models: { worker: { ...ref, reasoning_effort: "high" } },
  }
  let saved = false
  const app = await start({
    [base + snapshot]: () => ({ body: saved ? { ...before, defaults: { chat: ref, ...defaults } } : before }),
    [base + config]: () => response(saved ? 0 : 4),
    ["POST " + base + config]: () => { saved = true; return { body: {} } },
  })
  for (const [role, effort] of [[general, "Low"], [worker, "High"]]) {
    await visible(app, role + "-effort")
    await app.press(role + "-effort")
    await app.waitFor("role:option[Max]")
    for (const option of ["Auto", "None", "Low", "Medium", "High", "Extra high", "Max"])
      expect(app.count("role:option[" + option + "]")).toBe(1)
    expect(app.count("role:option[Ultra]")).toBe(0)
    await app.press("role:option[" + effort + "]")
    await app.waitFor("text:edited-0")
    await visible(app, control(role))
    await app.press(control(role))
    await app.waitFor(role + "-limit")
    expect(app.texts().join(" ").includes("configured limit is 4")).toBe(true)
    await app.press(control(role))
    expect(writes(app)).toEqual([])
  }
  await visible(app, "id:provider-save")
  await app.press("id:provider-save")
  await app.waitFor("text:clean-1")
  await app.press("id:provider-reload")
  await app.waitUntil(() => app.enabled("id:provider-reload"))
  expect(writes(app).map(r => JSON.parse(r.body!))).toEqual([{ defaults }])
  for (const label of ["Ultra", "Low", "High"]) expect(app.count("text:" + label)).toBe(1)
  await visible(app, control(worker))
  await app.press(control(worker))
  await app.waitFor(worker + "-limit")
  expect(app.texts().join(" ").includes("configured limit is 0")).toBe(true)
  expect(app.count(worker + "-example")).toBe(0)
  expect(writes(app).length).toBe(1)
})

test("missing, wrong-type and out-of-range depth values never become a live limit", async () => {
  const invalid = [null, undefined, false, "0", -1, 1.5, 4294967296]
  let current: unknown
  const app = await start({ [base + config]: () => response(current) })
  expect(app.count(control())).toBe(1)
  await visible(app, control())
  for (current of invalid) {
    await app.press(control())
    await app.waitFor(general + "-example")
    expect(app.count(general + "-limit")).toBe(0)
    await app.press(control())
  }
  current = 4294967295
  await app.press(control())
  await app.waitFor(general + "-limit")
  expect(app.texts().join(" ").includes("4294967295")).toBe(true)
  expect(reads(app).length).toBe(invalid.length + 1)
  expect(writes(app)).toEqual([])
})

test("denied owners never start a config read and a revoked grant cannot display its late result", async () => {
  let checks = 0
  const app = await start({
    [base + "bootstrap"]: () => (++checks === 2 ? bootstrap : { status: 403, body: "private-setting" }),
  })
  expect(app.count(control())).toBe(1)
  await visible(app, control())
  for (const count of [0, 1]) {
    await app.press(control())
    await app.waitFor(general + "-example")
    expect(reads(app).length).toBe(count)
    expect(app.count(general + "-limit")).toBe(0)
    await app.press(control())
  }
  expect(app.texts().join(" ").includes("private-setting")).toBe(false)
  expect(writes(app)).toEqual([])
})

for (const pending of [false, true]) {
  test("a same-host login change retires the observed depth · pending " + pending, async () => {
    let release!: () => void, first = true
    const held = new Promise<void>(resolve => { release = resolve })
    const app = await start({
      [base + config]: async () => {
        if (!first) return response(2)
        first = false
        if (pending) await held
        return response(73)
      },
    })
    await visible(app, control())
    try {
      await app.press(control())
      await app.waitUntil(() => !first)
      if (!pending) await app.waitFor(general + "-limit")
      await app.press("id:replace-provider-login")
      await app.waitFor("text:Replaced")
      expect(app.count(general + "-guide")).toBe(0)
      expect(reads(app).length).toBe(1)
    } finally {
      release()
    }
    await visible(app, control())
    await app.press(control())
    await app.waitFor(general + "-limit")
    expect(app.texts().join(" ").includes("configured limit is 2")).toBe(true)
    expect(reads(app).length).toBe(2)
    expect(writes(app).length).toBe(0)
  })
}

for (const change of ["close", "owner", "host"]) {
  test("a late host limit cannot replace the next reading after " + change, async () => {
    let count = 0
    const app = await start({
      [base + config]: () => ++count === 1 ? { ...response(1234), delay: 1800 } : response(0),
      [other + snapshot]: { body: providers() }, [other + "bootstrap"]: bootstrap, [other + config]: response(0),
    })
    expect(app.count(control())).toBe(1)
    await visible(app, control())
    await app.press(control())
    await app.waitUntil(() => reads(app).length === 1)
    if (change === "owner") {
      await app.press("id:toggle-provider-owner")
      await app.waitUntil(() => !app.count(general + "-guide"))
      await app.press("id:toggle-provider-owner")
    } else if (change === "host") {
      await app.press("id:switch-provider-host")
      await app.waitFor("id:provider-advanced")
      await visible(app, "id:provider-advanced")
      await app.press("id:provider-advanced")
    } else await app.press(control())
    await app.waitFor(control())
    expect(app.accessibility(control())?.expanded).toBe(false)
    await visible(app, control())
    await app.press(control())
    await app.waitFor(general + "-limit")
    await app.wait(1850)
    expect(app.texts().join(" ").includes("configured limit is 0")).toBe(true)
    expect(app.texts().join(" ").includes("1234")).toBe(false)
    expect(reads(app).map(r => r.url)).toEqual([base + config, (change === "host" ? other : base) + config])
    expect(writes(app)).toEqual([])
  })
}
