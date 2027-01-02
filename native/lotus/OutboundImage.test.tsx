import { expect, test, type App } from "nsh/test"
import { api, bootstrap, composerApp, knownImageRoute } from "./composerHarness"

const url = api + "bamboo/keyword-masking/preview"
const check = "id:image-privacy-check", report = "id:image-privacy-result"
const status = {
  version: 2, source: "published", matches_published: true, enabled_rules: 0, strict: true,
  coverage: { scope: "outbound_text", text: "checked", file_bytes: "not_checked", image_pixels: "not_checked",
    external_tools: "not_checked", protocol_fields: "not_checked" },
  placeholder_scope: "preview", hold: "unchecked_media", categories: { email: { count: 1, action: "warn" } },
  configured_roles: { chat: { provider: "x", model: "chat" }, vision: null }, replacements: 0,
  provider_runtime: { state: "applied", published_revision: 3, applied_revision: 3 },
}
const calls = (a: App) => a.requests().filter(r => r.url === url)

for (const phase of ["before", "during", "after", "other host"]) {
  test("photo privacy binds previews to the original login · " + phase, async () => {
    let release!: () => void
    const hold = new Promise<void>(resolve => { release = resolve })
    const a = await composerApp("one", {
      ...knownImageRoute, ["http://127.0.0.1:19352/api/v1/bootstrap"]: bootstrap,
      ["POST " + url]: async () => {
        if (phase === "during") await hold
        return { body: status }
      },
    }, {}, "./OutboundPhotoFixture.tsx")
    await a.waitFor("id:image-request-status")
    await a.press("id:stage")
    await a.waitFor(check)
    expect(a.shows("id:staged")).toBe(true)
    try {
      if (phase !== "before") {
        await a.press(check)
        await a.waitUntil(() => calls(a).length === 1)
        if (phase !== "during") await a.waitFor(report)
      }
      await a.press(phase === "other host" ? "id:other" : "id:reconnect")
      await a.waitFor("text:replaced")
    } finally {
      release()
    }
    const retained = phase === "other host"
    expect(a.shows(report)).toBe(retained)
    expect(a.shows(check)).toBe(retained)
    expect(a.shows("id:image-request-status")).toBe(retained)
    // A new login retires the old editor and its private image together.
    expect(a.shows("id:staged")).toBe(retained)
    expect(calls(a).length).toBe(phase === "before" ? 0 : 1)
    expect(a.requests().some(r => r.url === api + "chat")).toBe(false)
  })
}

test("observed routes survive terminal, clear on session selection and never enable a Quick check", async () => {
  const a = await composerApp("one", {}, {}, "./OutboundPhotoFixture.tsx")
  await a.waitFor("id:image-request-status")
  const message = a.texts().join(" ")
  expect(message.includes("聊天模型已在本地拦截") && message.includes("视觉模型已尝试但失败")).toBe(true)
  await a.press("id:next")
  await a.waitFor("text:Second session")
  expect(a.shows("id:image-request-status")).toBe(false)
  await a.press("id:quick")
  await a.waitFor("text:staged in Quick")
  expect(a.shows(check)).toBe(false)
  expect(calls(a)).toEqual([])
})

test("a verified text-only offer invalidates a pending image preview even in an ordinary-looking session", async () => {
  const a = await composerApp("one", {
    ...knownImageRoute, ["POST " + url]: { body: status, delay: 530 },
  }, {}, "./OutboundPhotoFixture.tsx")
  await a.waitFor("id:image-request-status")
  await a.press("id:stage")
  await a.waitFor(check)
  await a.press(check)
  await a.waitUntil(() => calls(a).length === 1)
  await a.press("id:refuse")
  expect(a.shows(check)).toBe(false)
  await a.wait(700)
  expect(a.shows(report)).toBe(false)
  await a.press("id:refuse")
  await a.waitFor(check)
  expect(a.shows(report)).toBe(false)
  expect(calls(a).length).toBe(1)
})

async function picture(mode = "") {
  let probed = false
  const a = await composerApp("one", {
    ...knownImageRoute,
    [api + "bootstrap"]: () => probed && mode === "owner" ? { status: 403 } : bootstrap,
    ["POST " + url]: () => {
      probed = true
      return { body: mode === "invalid" ? { ...status, text: "PrivateBody" } : status, delay: mode ? 440 : 0 }
    },
  }, { "lotus.preferences.v1": JSON.stringify({ completion: false }) })
  await a.waitFor("text:First session")
  await a.waitUntil(() => a.enabled("id:attach-photo"))
  await a.paste("id:message-input", { files: ["./fixtures/icon.png"] })
  await a.waitFor("id:photo-0")
  await a.type("id:message-input", "demo@example.invalid")
  return a
}

test("photo privacy sends only the text and media flag on explicit request, never pixels or a chat", async () => {
  const a = await picture()
  expect(calls(a)).toEqual([])
  expect(a.shows(check)).toBe(true)
  await a.press(check)
  await a.waitFor(report)
  expect(a.texts().join(" ").includes("严格模式会阻止发送")).toBe(true)
  expect(calls(a).map(r => JSON.parse(r.body!))).toEqual([{ version: 2, text: "demo@example.invalid", has_media: true }])
  expect(a.requests().some(r => r.url === api + "chat")).toBe(false)
  await a.type("id:message-input", " changed")
  expect(a.shows(report)).toBe(false)
  await a.press("id:remove-photo-0")
  expect(a.shows(check)).toBe(false)
})
for (const reason of ["edit", "remove", "session", "owner", "invalid"]) {
  test("photo privacy discards an unverified result · " + reason, async () => {
    const a = await picture(reason)
    await a.press(check)
    await a.waitUntil(() => calls(a).length === 1)
    if (reason === "edit") await a.type("id:message-input", " changed")
    if (reason === "remove") await a.press("id:remove-photo-0")
    if (reason === "session") await a.press("id:session-two")
    await a.wait(630)
    expect(a.shows(report)).toBe(false)
    expect(a.texts().join(" ").includes("PrivateBody")).toBe(false)
    expect(calls(a).length).toBe(1)
    expect(a.requests().some(r => r.url === api + "chat")).toBe(false)
  })
}
