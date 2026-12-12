import { flush } from "solid-js"
import { render } from "@solidjs/web"
import { afterEach, expect, it, vi } from "vitest"
import { ApiError, apiClient } from "@services/api"
import i18n, { i18nReady } from "@shared/i18n/runtime"
import { MagpieSetup } from "./MagpieSetup"

const path = "/bamboo/settings/magpie/handoff"
const witness = { host_incarnation: "local-host-generation", provider_revision: 7 }
const fixture = {
  ...witness, available: true, model: "fixture/model", gateway: "http://127.0.0.1:3425",
  handoff_digest: "a".repeat(64), native_protocols: ["chat", "responses"],
}
let cleanup: (() => void) | undefined
async function settle() {
  await new Promise<void>((resolve) => setTimeout(resolve, 0))
  flush()
}
async function mount(selection: unknown = fixture) {
  await i18nReady
  await i18n.changeLanguage("en-US")
  const read = vi.spyOn(apiClient, "getOnce").mockResolvedValue(selection)
  const write = vi.spyOn(apiClient, "postOnce").mockResolvedValue({
    revision: 8, provider_instance_id: "magpie-managed", chat_binding: "not_requested",
  })
  const changed = vi.fn().mockResolvedValue(undefined)
  const div = document.body.appendChild(document.createElement("div"))
  const dispose = render(() => <MagpieSetup onChanged={changed} />, div)
  cleanup = () => { dispose(); div.remove() }
  await settle()
  const button = (copy: string) => [...div.querySelectorAll("button")].find((b) => b.textContent?.trim() === copy)
  const click = async (copy: string) => {
    const el = button(copy)
    expect(el).toBeDefined()
    el!.click()
    await settle()
  }
  const choose = async (wire: string) => {
    const select = div.querySelector("select")!
    select.value = wire
    select.dispatchEvent(new Event("change", { bubbles: true }))
    await settle()
  }
  return { div, read, write, changed, click, choose, button, unmount: cleanup }
}
afterEach(() => { cleanup?.(); cleanup = undefined; vi.restoreAllMocks() })

it("does not change settings on mount, review or choose; applies only the reviewed witness without changing chat by default", async () => {
  const ui = await mount()
  expect(ui.read).not.toHaveBeenCalled()
  expect(ui.write).not.toHaveBeenCalled()
  await ui.click("Review Magpie selection")
  expect(ui.read).toHaveBeenCalledWith(path, expect.objectContaining({ cache: "no-store" }))
  expect(ui.div.textContent).toContain("fixture/model")
  expect(ui.div.textContent).toContain("http://127.0.0.1:3425")
  expect([...ui.div.querySelectorAll("option")].map((el) => el.textContent)).toEqual([
    "Choose a protocol", "OpenAI Chat Completions (native)", "OpenAI Responses (native)",
    "Anthropic Messages (translation required)", "Gemini GenerateContent (translation required)",
  ])
  expect(ui.button("Apply Magpie setup")?.disabled).toBe(true)
  await ui.choose("responses")
  expect(ui.write).not.toHaveBeenCalled()
  await ui.click("Apply Magpie setup")
  expect(ui.write.mock.calls).toEqual([[path + "/apply", {
    host_incarnation: witness.host_incarnation, expected_revision: 7, handoff_digest: fixture.handoff_digest,
    protocol: "responses", allow_translation: false, use_for_chat: false,
  }]])
  expect(ui.changed).toHaveBeenCalledTimes(1)
  expect(ui.div.textContent).toContain("The chat default did not change")
})

it("requires explicit translation consent and an Anthropic cap, and consumes stale confirmations", async () => {
  const ui = await mount({ ...fixture, output_cap: 4096 })
  ui.write.mockRejectedValue(new ApiError("secret-like server error", 409, "Conflict"))
  await ui.click("Review Magpie selection")
  await ui.choose("anthropic")
  const input = ui.div.querySelector<HTMLInputElement>('input[inputmode="numeric"]')!
  expect(input.value).toBe("4096")
  expect(ui.button("Apply Magpie setup")?.disabled).toBe(true)
  const checks = ui.div.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')
  checks[0].click()
  checks[1].click()
  input.value = "0"
  input.dispatchEvent(new Event("input", { bubbles: true }))
  await settle()
  expect(ui.button("Apply Magpie setup")?.disabled).toBe(true)
  input.value = "2048"
  input.dispatchEvent(new Event("input", { bubbles: true }))
  await settle()
  await ui.click("Apply Magpie setup")
  expect(ui.write).toHaveBeenCalledWith(path + "/apply", expect.objectContaining({
    protocol: "anthropic", allow_translation: true, use_for_chat: true, max_output_tokens: 2048,
  }))
  expect(ui.div.querySelector('[role="alert"]')?.textContent).toContain("Review again")
  expect(ui.div.textContent).not.toContain("secret-like")
  expect(ui.button("Apply Magpie setup")).toBeUndefined()
  expect(ui.changed).not.toHaveBeenCalled()
})

it("labels non-local access without exposing a review or submitting changes", async () => {
  const ui = await mount()
  ui.read.mockRejectedValue(new ApiError("Forbidden", 403, "Forbidden"))
  await ui.click("Review Magpie selection")
  expect(ui.div.querySelector('[role="alert"]')?.textContent).toContain("on the Bamboo Host itself")
  expect(ui.button("Apply Magpie setup")).toBeUndefined()
  expect(ui.write).not.toHaveBeenCalled()
})

it("only removes the reviewed managed chat binding after confirmation even when the selection file is invalid", async () => {
  const ui = await mount({ ...witness, available: false, handoff_error: "unsafe internal detail", active_provider_instance_id: "magpie-managed" })
  ui.write.mockResolvedValue({
    revision: 8, provider_instance_id: "magpie-managed", chat_binding: "preserved_operator_change",
    provider_retained: true, credential_action: "unchanged", may_still_route: true,
  })
  await ui.click("Review Magpie selection")
  expect(ui.button("Apply Magpie setup")).toBeUndefined()
  expect(ui.div.querySelector('[role="alert"]')?.textContent).toContain("could not be verified")
  expect(ui.div.textContent).not.toContain("unsafe internal detail")
  await ui.click("Remove Magpie’s default chat binding")
  expect(ui.write).not.toHaveBeenCalled()
  expect(ui.div.textContent).toContain("existing sessions or projects")
  await ui.click("Confirm removal")
  expect(ui.write.mock.calls).toEqual([[path + "/disconnect", {
    host_incarnation: witness.host_incarnation, expected_revision: 7, provider_instance_id: "magpie-managed",
  }]])
  expect(ui.div.textContent).toContain("Your newer chat default was kept")
})

it.each([false, true])("refreshes after dismissal on the same backend (removing=%s)", async (removing) => {
  const ui = await mount(removing
    ? { ...witness, available: false, active_provider_instance_id: "magpie-managed" }
    : fixture)
  let complete!: (value: unknown) => void
  ui.write.mockReturnValueOnce(new Promise((resolve) => { complete = resolve }))
  await ui.click("Review Magpie selection")
  if (removing) {
    await ui.click("Remove Magpie’s default chat binding")
    await ui.click("Confirm removal")
  } else {
    await ui.choose("responses")
    await ui.click("Apply Magpie setup")
  }
  expect(ui.changed).not.toHaveBeenCalled()
  ui.unmount()
  complete({ revision: 8, provider_instance_id: "magpie-managed", chat_binding: removing ? "restored" : "bound" })
  await settle()
  expect(ui.changed).toHaveBeenCalledExactlyOnceWith()
})

it("does not refresh a different backend after a dismissed mutation", async () => {
  const resolveUrl = vi.spyOn(apiClient, "resolveUrl").mockReturnValue("http://127.0.0.1:7001/api/v1/")
  const ui = await mount()
  let complete!: (value: unknown) => void
  ui.write.mockReturnValueOnce(new Promise((resolve) => { complete = resolve }))
  await ui.click("Review Magpie selection")
  await ui.choose("responses")
  await ui.click("Apply Magpie setup")
  ui.unmount()
  resolveUrl.mockReturnValue("http://127.0.0.1:7002/api/v1/")
  complete({ revision: 8, provider_instance_id: "magpie-managed", chat_binding: "bound" })
  await settle()
  expect(ui.changed).not.toHaveBeenCalled()
})
