import { expect, test } from "nsh/test"
import { api, bootstrap, composerApp, root } from "./composerHarness"
import { retentionKey } from "./DraftStorage"
import { managedOrigin } from "./Transport"

const profile = "a7".repeat(16)
const policy = (accepted: boolean) => ({ body: { ...bootstrap.body, auth: {
  policy: "credential_required", password_enabled: false, device_auth_enabled: true,
  request_state: accepted ? "authenticated" : "required",
} } })

for (const check of ["credentials", "drafts"]) {
  test("a revoked credential visit drops its " + check + " without a host restart", async () => {
    let allowed = true, credential = false
    const app = await composerApp("", {
      [api + "bootstrap"]: req => {
        credential = new Headers(req.headers).has("authorization")
        return policy(credential && allowed)
      },
    }, {}, "./CredentialVisitFixture.tsx", profile)
    await app.press("id:first")
    await app.waitFor("text:primary two||")
    await app.press("id:split")
    await app.waitFor("text:secondary two||")
    await app.press("id:type")
    await app.waitFor("text:primary two|primary draft|primary side")
    await app.waitFor("text:secondary two|split draft|split side")
    await app.press("id:remember")
    await app.waitFor("text:primary one||")
    await app.waitFor("text:secondary one||")
    allowed = false
    await app.press("id:recheck")
    await app.waitFor("text:primary offline")
    await app.waitFor("text:secondary offline")
    if (check === "credentials") {
      await app.press("id:probe")
      await app.waitFor("text:checked")
      expect(credential).toBe(false)
    } else {
      allowed = true
      await app.press("id:next")
      await app.waitUntil(() => app.texts().some(s => s.startsWith("primary two|")))
      await app.press("id:split")
      await app.waitUntil(() => app.texts().some(s => s.startsWith("secondary two|")))
      expect(app.shows("text:primary two||")).toBe(true)
      expect(app.shows("text:secondary two||")).toBe(true)
    }
    expect(JSON.stringify(app.storage()).includes("test-a")).toBe(false)
    expect(app.requests().some(r => r.method !== "GET")).toBe(false)
  })
}

for (const status of [401, 403, 503]) {
  test("managed credential recheck handles HTTP " + status, async () => {
    let failed = false, credential = false
    const app = await composerApp("", {
      [api + "bootstrap"]: req => {
        credential = new Headers(req.headers).has("authorization")
        return failed ? { status } : policy(credential)
      },
    }, {}, "./CredentialVisitFixture.tsx", profile)
    await app.press("id:first")
    await app.waitFor("text:primary two||")
    failed = true
    await app.press("id:recheck")
    await app.waitFor("text:refreshed")
    failed = false
    await app.press("id:probe")
    await app.waitFor("text:checked")
    expect(credential).toBe(status === 503)
    expect(app.shows("text:primary offline")).toBe(status !== 503)
  })
}

for (const entry of ["direct", "stale-visit", "stale-origin"]) {
  test("a credential connection cannot clear local drafts through " + entry, async () => {
    const app = await composerApp("", {
      [api + "bootstrap"]: req => policy(new Headers(req.headers).has("authorization")),
    }, {}, "./CredentialVisitFixture.tsx", profile)
    await app.press("id:" + entry)
    await app.waitFor("text:checked")
    expect(app.shows("text:primary offline")).toBe(true)
    expect(app.requests().length).toBe(0)
  })
}

const rooms = "lotus.discussion.drafts.v1." + profile
function stored() {
  const at = Date.now()
  const copy = {
    origin: managedOrigin, resource: "one", actor: profile + ":" + root.root_mode_birth_token, at,
    value: { revision: "review", content: { text: "private pending copy", files: [], images: [] },
      delivery: { id: "c54d1271-dea5-49d2-887a-3e17ff1c0ec8" } },
  }
  const other = { ...copy, actor: "b8".repeat(16) + ":" + root.root_mode_birth_token }
  return {
    [retentionKey]: JSON.stringify([copy, other]),
    [rooms]: JSON.stringify([{ origin: managedOrigin, actor: "owner", resource: "group", at,
      value: { text: "room note", ids: [] } }]),
  }
}

for (const choice of ["cancel", "denied", "accept", "live-denied", "live-accept", "rebound", "lost-owner"]) {
  test("Settings protects interrupted drafts before credential takeover on " + choice, async () => {
    let phase = "local", attempts = 0, verified = 0
    const saved = stored()
    const app = await composerApp("", {
      [api + "bootstrap"]: req => {
        if (phase === "local") return bootstrap
        if (phase === "restart") return { status: 403 }
        if (choice === "lost-owner" && attempts && ++verified > 1) return { status: 403 }
        return { delay: choice === "rebound" ? 350 : 0, body: { ...bootstrap.body, auth: {
          policy: "credential_required", password_enabled: true, device_auth_enabled: false,
          verify_path: "/api/v1/bamboo/access/verify",
          request_state: new Headers(req.headers).has("cookie") ? "authenticated" : "required",
        } } }
      },
      ["POST " + api + "bamboo/access/verify"]: () => {
        attempts++
        return choice.endsWith("denied") ? { status: 403 } :
          { body: { success: true }, headers: { "Set-Cookie": "bamboo_access_verified=test; Path=/; HttpOnly" } }
      },
    }, saved, "./CredentialVisitFixture.tsx", profile)
    await app.press("id:local")
    await app.waitFor("text:primary two||")
    await app.waitFor("text:retained-1")
    await app.press("id:split")
    await app.waitFor("text:secondary two||")
    await app.press("id:type")
    await app.waitFor("text:primary two|primary draft|primary side")
    await app.waitFor("text:secondary two|split draft|split side")
    const active = choice.startsWith("live-")
    if (!active) {
      phase = "restart"
      await app.press("id:restart")
      await app.waitFor("text:restarts-1")
      expect(app.shows("text:primary offline")).toBe(true)
    }
    if (choice === "rebound") await app.press("id:late")
    phase = "credentials"
    await app.press("id:settings")
    await app.waitFor("id:auth-value")
    await app.type("id:auth-value", "test-password")
    const before = app.requests().length
    await app.press("id:connect")
    await app.waitUntil(() => app.shows("id:confirm") || attempts > 0)
    expect(app.shows("id:confirm")).toBe(true)
    expect(app.requests().length).toBe(before)
    const warning = app.texts("id:modal").join("")
    expect(warning.includes("侧聊") && warning.includes("待核对") && warning.includes("讨论")).toBe(true)
    expect(warning.includes("private") || warning.includes("room note")).toBe(false)
    await app.press(choice === "cancel" ? "id:cancel" : "id:confirm")
    if (choice.endsWith("accept")) {
      await app.waitUntil(() => !app.shows("id:auth-value"))
      await app.waitUntil(() => !app.storage()[rooms] && JSON.parse(app.storage()[retentionKey]).length === 1)
      expect(JSON.parse(app.storage()[retentionKey])[0].actor.startsWith("b8")).toBe(true)
      await app.press("id:split")
      await app.waitFor("text:secondary two||")
    } else {
      await app.waitUntil(() => app.enabled("id:connect"))
      expect(app.value("id:auth-value")).toBe("")
      expect(app.storage()[retentionKey]).toBe(saved[retentionKey])
      expect(app.storage()[rooms]).toBe(saved[rooms])
      await app.press("id:settings-back")
      phase = "local"
      await app.press("id:restart")
      await app.waitFor(active ? "text:restarts-1" : "text:restarts-2")
      await app.waitFor("text:primary two|primary draft|primary side")
      await app.waitFor("text:secondary two|split draft|split side")
    }
    expect(attempts).toBe(choice === "cancel" || choice === "rebound" ? 0 : 1)
    expect(JSON.stringify([app.storage(), app.texts()]).includes("test-password")).toBe(false)
    expect(app.requests().every(r => r.url.startsWith(managedOrigin + "/") &&
      (r.method === "GET" || r.url.endsWith("/bamboo/access/verify")))).toBe(true)
  })
}
