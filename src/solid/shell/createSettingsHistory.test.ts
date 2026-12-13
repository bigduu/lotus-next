import { createRoot } from "solid-js"
import { afterEach, expect, it, vi } from "vitest"
import { createSettingsHistory } from "./createSettingsHistory"
import { settingsScopes } from "./settingsSections"

let dispose: (() => void) | undefined
const original = window.location.href
const navigate = vi.fn()
function mount(hash: string, owner = true) {
  history.replaceState({ source: "chat" }, "", "/embedded/lotus-next/?lang=en" + hash)
  return createRoot(cleanup => {
    dispose = cleanup
    return createSettingsHistory(owner, navigate)
  })
}
afterEach(() => {
  dispose?.()
  vi.restoreAllMocks()
  navigate.mockClear()
  history.replaceState(null, "", original)
})

it("preserves the base URL and limits one visit to a single additional history entry", () => {
  const route = mount("#unrelated")
  expect(route.initial).toBeNull()
  expect(location.hash).toBe("#unrelated")
  expect(history.state).toEqual({ source: "chat" })
  const push = vi.spyOn(history, "pushState")
  route.select("general")
  route.select("model-limits")
  expect(push).toHaveBeenCalledTimes(1)
  expect(history.state).toEqual({ lotusNextSettings: true })
  expect(location.href).toBe(location.origin + "/embedded/lotus-next/?lang=en#settings/model-limits")
})

it("only admits the three local sections for guests, including on history traversal", () => {
  const route = mount("#settings/providers", false)
  expect(route.initial).toBe("general")
  for (const name of [...Object.keys(settingsScopes), "__proto__", "constructor", "unknown", "env/detail"]) {
    history.replaceState(null, "", "#settings/" + name)
    window.dispatchEvent(new PopStateEvent("popstate"))
    const tab = ["general", "notifications", "system"].includes(name) ? name : "general"
    expect(navigate).toHaveBeenLastCalledWith(tab)
    expect(location.hash).toBe("#settings/" + tab)
  }
})

it("keeps a rapid reopen while the previous Back is pending and cleans up the listener", () => {
  const route = mount("#settings/permissions")
  expect(route.initial).toBe("permissions")
  const back = vi.spyOn(history, "back").mockImplementation(() => {})
  route.close()
  route.select("system")
  route.select("providers")
  expect(back).toHaveBeenCalledTimes(1)
  history.replaceState(null, "", "/")
  window.dispatchEvent(new PopStateEvent("popstate"))
  expect(location.hash).toBe("#settings/providers")
  expect(navigate).not.toHaveBeenCalled()
  dispose?.()
  dispose = undefined
  window.dispatchEvent(new PopStateEvent("popstate"))
  expect(navigate).not.toHaveBeenCalled()
})

it("keeps local navigation usable if browser history is restricted", () => {
  const route = mount("")
  vi.spyOn(history, "pushState").mockImplementation(() => { throw new DOMException("Blocked", "SecurityError") })
  const back = vi.spyOn(history, "back").mockImplementation(() => {})
  route.select("general")
  route.close()
  expect(back).not.toHaveBeenCalled()
  expect(location.hash).toBe("")
})
