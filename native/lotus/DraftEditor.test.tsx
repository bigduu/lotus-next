import { expect, test } from "nsh/test"
import { composerApp } from "./composerHarness"

const input = "id:message-input"

for (const switchChat of [false, true]) test("a cleared private edit retains protection only within this editor · switch=" + switchChat, async () => {
  const a = await composerApp("one", {}, {}, undefined, "c0".repeat(16))
  await a.waitFor("text:First session")
  await a.press("id:capture")
  await a.press("id:import")
  await a.waitUntil(() => a.value(input) === "imported")
  const native = await a.screenshot().then(() => true, error => {
    if (!String(error).includes("a screenshot needs a real platform")) throw error
    return false
  })
  await a.type(input, " protected")
  if (native) {
    await a.keyboard.press("meta+a")
    await a.keyboard.press("backspace")
  } else await a.clear(input)
  expect(a.value(input)).toBe("")
  if (switchChat) {
    await a.press("id:session-two")
    await a.waitFor("text:Second session")
    if (native) {
      await a.type(input, "second")
      await a.keyboard.press("meta+z")
      expect(a.value(input)).toBe("")
    }
    await a.keyboard.press("meta+z")
    expect(a.value(input)).toBe("")
    await a.type(input, "draft on two")
    await a.waitUntil(() => JSON.stringify(a.storage()).includes("draft on two"))
  } else {
    if (native) {
      await a.keyboard.press("meta+z")
      expect(a.value(input)?.includes("imported")).toBe(true)
    }
    await a.type(input, "private revision")
    await a.wait(960)
    expect(a.requests().some(r => r.url.endsWith("/draft-completion") && r.body?.includes("private revision"))).toBe(false)
    expect(JSON.stringify(a.storage()).includes("private revision")).toBe(false)
  }
  expect(JSON.stringify(a.storage()).includes("imported")).toBe(false)
  expect(a.requests().some(r => r.method === "POST" && r.url.endsWith("/chat"))).toBe(false)
})

test("a new editor accepts suggestions after leaving a different chat during composition", async () => {
  const a = await composerApp("one")
  await a.waitFor("text:First session")
  await a.compose(input, "zhong")
  await a.press("id:session-two")
  await a.waitFor("text:Second session")
  await a.type(input, "/lo")
  expect(a.shows("id:suggestion-0")).toBe(true)
  expect(a.value(input)).toBe("/lo")
  expect(a.requests().some(r => r.method === "POST" && r.url.endsWith("/chat"))).toBe(false)
})
