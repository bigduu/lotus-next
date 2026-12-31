import { expect, test } from "nsh/test"
import { api, composerApp, knownImageRoute, root } from "./composerHarness"
import { managedOrigin } from "./Transport"

const key = "lotus.composer.recovery.v1", profile = "a7".repeat(16)
const previous = "Earlier text from an independent edit"
const stored = JSON.stringify([{
  origin: managedOrigin, resource: root.id, actor: profile + ":" + root.root_mode_birth_token,
  created: root.created_at, value: previous, at: Date.now(),
}])

async function reading(saved: boolean, timing: string) {
  let release!: () => void, waiting = false
  const gate = new Promise<void>(resolve => { release = resolve })
  const a = await composerApp("one", {
    ...knownImageRoute,
    [api + "sessions/one"]: async () => {
      waiting = true
      await gate
      return { headers: { etag: '"1"' }, body: { session: root } }
    },
  }, saved ? { [key]: stored } : {}, undefined, profile, true)
  async function finish() {
    await a.press("id:defer-photo")
    await a.waitFor("text:Photo settled")
  }
  try {
    await a.waitUntil(() => waiting && a.enabled("id:attach-photo") && a.enabled("id:message-input"))
    await a.press("id:defer-recovery")
    await a.press("id:defer-photo")
    await a.paste("id:message-input", { files: ["./fixtures/icon.png"] })
    await a.waitFor("text:Photo pending")
    if (timing === "before") await finish()
  } finally { release() }
  await a.waitFor("text:Release recovery")
  await a.waitFor("text:First session")
  expect(a.enabled("id:message-input")).toBe(false)
  expect(a.enabled("id:attach-photo")).toBe(false)
  if (timing === "during") await finish()
  return { a, finish }
}

for (const saved of [false, true]) {
  for (const timing of ["before", "during", "after"]) {
    test("an accepted paste survives file completion " + timing + " recovery · saved " + saved, async () => {
      const { a, finish } = await reading(saved, timing)
      await a.press("id:defer-recovery")
      await a.waitUntil(() => a.enabled("id:message-input") || a.shows("id:review-recovery"))
      if (timing === "after") await finish()
      await a.waitFor("id:photo-0")
      expect(a.count("id:photo-1")).toBe(0)
      expect(a.value("id:message-input")).toBe("")
      if (saved) {
        await a.press("id:review-recovery")
        await a.waitFor("id:prior-recovery-text")
        expect(a.shows("text:" + previous)).toBe(true)
        await a.press("id:cancel")
        expect(a.storage()[key]).toBe(stored)
        expect(a.enabled("id:send")).toBe(false)
      }
      expect(JSON.stringify(a.storage()).includes("base64")).toBe(false)
      expect(a.requests().some(r => r.method === "POST")).toBe(false)
    })
  }
}

for (const saved of [false, true]) {
  test("a pending paste through a failed recovery read stays local until retry · saved " + saved, async () => {
    const { a, finish } = await reading(saved, "after")
    await a.press("id:fail-recovery")
    await a.waitFor("id:reload-drafts")
    await finish()
    await a.waitFor("id:photo-0")
    expect(a.enabled("id:send")).toBe(false)
    expect(a.enabled("id:attach-photo")).toBe(false)
    if (saved) expect(a.storage()[key]).toBe(stored)
    await a.press("id:reload-drafts")
    if (saved) {
      await a.waitFor("id:review-recovery")
      expect(a.storage()[key]).toBe(stored)
    } else await a.waitUntil(() => a.enabled("id:message-input"))
    expect(a.shows("id:photo-0")).toBe(true)
    expect(a.value("id:message-input")).toBe("")
    expect(a.requests().some(r => r.method === "POST")).toBe(false)
  })
}

for (const action of ["session-two", "host-exit", "disconnect"]) {
  test("a late paste never follows the editor through " + action, async () => {
    const { a, finish } = await reading(false, "after")
    await a.press("id:" + action)
    await a.waitUntil(() => !a.shows("text:First session"))
    await finish()
    await a.press("id:defer-recovery")
    if (action === "session-two") {
      await a.waitFor("text:Second session")
      expect(a.count("id:photo-0")).toBe(0)
      await a.press("id:session-one")
      await a.waitFor("text:First session")
    }
    expect(a.count("id:photo-0")).toBe(0)
    expect(a.requests().some(r => r.method === "POST")).toBe(false)
  })
}
