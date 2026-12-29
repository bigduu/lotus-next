import { expect, open, test, type OpenOptions } from "nsh/test"
import { canReconcile } from "./FirstModel"
import { conflict, parseSnapshot } from "./ProviderAPI"
import { nativeProfileId, nativeProfileScope } from "./ProfileIdentity"
import { admitEngine, managedOrigin, revokeEngine } from "./Transport"

const api = "http://127.0.0.1:19329/api/v1/"
const providers = api + "bamboo/settings/provider-instances"
const route = { provider: "local", model: "alpha" }
const instance = {
  id: "local", label: "Local", enabled: true, type: "openai",
  config: { runtime_models: ["alpha"], api_key: "hidden-key" },
}
const initial = { instances: [instance] }
const accepted = { ...initial, defaults: { chat: route }, default_provider_instance_id: route.provider }
const markers = (state: Record<string, string>) =>
  Object.entries(state).filter(([key]) => key.startsWith("lotus.pending-chat-default.v1."))

test("pending setup requires exact primary, effort and admission and preserves unrelated edits", () => {
  const original = parseSnapshot(initial)
  const saved = parseSnapshot(accepted)
  const draft = { ultra: false, routes: { ...original.routes, chat: saved.routes.chat } }
  expect(canReconcile(saved, original, draft)).toBe(true)
  for (const other of [
    { ...accepted, default_provider_instance_id: "other" },
    { ...accepted, defaults: { chat: { ...route, reasoning_effort: "high" } } },
    { ...accepted, defaults: { chat: { ...route, model: "beta" } } },
    { ...accepted, instances: [{ ...instance, enabled: false }] },
    { ...accepted, instances: [{ ...instance, config: { runtime_models: [] } }] },
  ]) expect(canReconcile(parseSnapshot(other), original, draft)).toBe(false)
  expect(canReconcile(saved, original, { ...draft, ultra: true })).toBe(false)
  for (const name of ["fast", "subagent:notes"]) {
    const routes = { ...draft.routes, [name]: draft.routes.chat }
    expect(canReconcile(saved, original, { ...draft, routes })).toBe(false)
  }
})

test("pending setup distinguishes managed profiles from unrelated connections", () => {
  nativeProfileId.set("a".repeat(32))
  try {
    expect(nativeProfileScope(managedOrigin)).toBe(undefined)
    admitEngine()
    expect(nativeProfileScope(managedOrigin)).toBe("a".repeat(32))
    expect(nativeProfileScope("http://127.0.0.1:19329")).toBe(undefined)
    nativeProfileId.set("b".repeat(32))
    expect(nativeProfileScope(managedOrigin)).toBe("b".repeat(32))
    revokeEngine()
    expect(nativeProfileScope(managedOrigin)).toBe(undefined)
  } finally {
    nativeProfileId.set(undefined)
    revokeEngine()
  }
})

function scenario() {
  const state = {
    value: initial, writes: 0, probes: 0, failedRead: false,
    accept: true, malformed: true, auth: true,
  }
  const network: OpenOptions["network"] = {
    [providers]: () => {
      if (state.failedRead) {
        state.failedRead = false
        return { status: 503, body: "hidden-error" }
      }
      return { body: state.value }
    },
    [api + "bamboo/setup/status"]: { body: { model_setup_in_app: true } },
    ["POST " + providers + "/local/probe"]: () => {
      state.probes++
      return { body: { status: state.auth ? "ready" : "authentication_failed" } }
    },
    ["POST " + api + "bamboo/config"]: (req) => {
      state.writes++
      expect(JSON.parse(req.body!)).toEqual({ defaults: { chat: route }, default_provider_instance: route.provider })
      if (state.accept) state.value = accepted
      if (!state.malformed) state.failedRead = true
      return { body: state.malformed ? "{hidden-error" : {} }
    },
  }
  async function launch(storage?: Record<string, string>) {
    const app = await open("./ProviderFixture.tsx", { platform: "macos", width: 740, height: 1140, network, storage })
    await app.press("id:providers")
    await app.waitFor("id:first-model-hint")
    return app
  }
  return { state, launch }
}

for (const failure of ["truncated response", "failed readback", "relaunch"]) {
  test("lost setup confirmation retries the probe without rewriting the binding: " + failure, async () => {
    const { state, launch } = scenario()
    state.malformed = failure !== "failed readback"
    let app = await launch()
    await app.press("id:provider-save")
    await app.waitFor("id:settings-error")
    expect(app.count("text:model-ready")).toBe(0)
    const pending = markers(app.storage())
    expect(pending.length).toBe(1)
    for (const value of ["alpha", "local", "127.0.0.1", "hidden"]) {
      expect(JSON.stringify(pending).includes(value)).toBe(false)
    }
    expect(app.texts().join("").includes("hidden")).toBe(false)
    if (failure === "relaunch") app = await launch(app.storage())
    expect(state.writes).toBe(1)
    expect(state.probes).toBe(1)
    await app.press("id:provider-save")
    await app.waitFor("text:model-ready")
    expect(state.probes).toBe(2)
    expect(state.writes).toBe(1)
    expect(markers(app.storage()).length).toBe(0)
  })
}

test("pending setup blocks a changed primary or failed re-probe without another write", async () => {
  const { state, launch } = scenario()
  const app = await launch()
  await app.press("id:provider-save")
  await app.waitFor("id:settings-error")
  const changed = { ...accepted, default_provider_instance_id: "new-primary" }
  state.value = changed
  await app.press("id:provider-save")
  await app.waitFor("text:" + conflict)
  expect(state.probes).toBe(1)
  state.value = accepted
  state.auth = false
  await app.press("id:provider-save")
  await app.waitUntil(() => state.probes === 2 && app.enabled("id:provider-save"))
  expect(state.writes).toBe(1)
  expect(app.count("text:model-ready")).toBe(0)
  expect(markers(app.storage()).length).toBe(1)
})

test("lost setup request can be resubmitted only after an explicit retry on an unchanged empty host", async () => {
  const { state, launch } = scenario()
  state.accept = false
  const app = await launch()
  await app.press("id:provider-save")
  await app.waitFor("id:settings-error")
  expect(state.writes).toBe(1)
  state.accept = true
  await app.press("id:provider-save")
  await app.waitUntil(() => state.writes === 2 && app.enabled("id:provider-save"))
  expect(state.probes).toBe(2)
  await app.press("id:provider-save")
  await app.waitFor("text:model-ready")
  expect(state.writes).toBe(2)
})

const status = api + "bamboo/setup/status"
for (const failure of ["unavailable", "invalid flag", "incomplete", "denied"]) {
  test("unknown setup status blocks an unverified first default, then reloads · " + failure, async () => {
    let ok = false
    const app = await open("./ProviderFixture.tsx", {
      platform: "macos", width: 740, height: 1140,
      network: {
        [providers]: { body: initial },
        [status]: () => {
          if (ok) return { body: { model_setup_in_app: true } }
          if (failure === "invalid flag") return { body: { model_setup_in_app: "true" } }
          if (failure === "incomplete") return { body: {} }
          return { status: failure === "denied" ? 403 : 503, body: "hidden-error" }
        },
      },
    })
    await app.press("id:providers")
    await app.waitUntil(() => app.shows("id:settings-error") || app.shows("id:chat-model"))
    expect(app.shows("id:settings-error")).toBe(true)
    expect(app.shows("id:chat-model")).toBe(false)
    expect(app.texts().join("").includes("hidden")).toBe(false)
    ok = true
    await app.press("id:provider-reload")
    await app.waitFor("id:first-model-hint")
    expect(app.requests().filter(r => r.method !== "GET").length).toBe(0)
  })
}

for (const host of ["legacy", "explicit off", "not found", "updated", "read failed"]) {
  test("legacy default entry must still be available and legacy at save time · " + host, async () => {
    let reviewing = false, saved = false
    const app = await open("./ProviderFixture.tsx", {
      platform: "macos", width: 740, height: 1140,
      network: {
        [providers]: () => ({ body: saved ? accepted : initial }),
        [status]: () => {
          if (host === "not found") return { status: 404, body: {} }
          if (host === "legacy") return { body: { is_complete: true, has_proxy_config: false, has_proxy_env: false } }
          if (host === "read failed" && reviewing) return { status: 503, body: "hidden-error" }
          return { body: { model_setup_in_app: reviewing && host === "updated" } }
        },
        ["POST " + api + "bamboo/config"]: () => {
          saved = true
          return { body: {} }
        },
      },
    })
    await app.press("id:providers")
    await app.waitFor("id:chat-provider")
    await app.press("id:chat-provider")
    await app.press("role:option[Local]")
    await app.waitFor("text:edited-0")
    reviewing = true
    await app.press("id:provider-save")
    const failed = host === "updated" || host === "read failed"
    await app.waitUntil(() => app.shows("id:settings-error") || saved)
    expect(saved).toBe(!failed)
    expect(app.requests().filter(r => r.method === "POST").length).toBe(failed ? 0 : 1)
  })
}
