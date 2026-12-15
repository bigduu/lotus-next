import { render } from "@solidjs/web"
import { flush as commit } from "solid-js"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { SettingsRetry } from "./SettingsRetry"

const cleanups: Array<() => void> = []

const getTypedSection = vi.fn()
const patchTypedSection = vi.fn()
const getEffectiveDefaults = vi.fn()
vi.mock("@services/api", () => ({
  isApiError: (value: { status?: number }) => !!value.status,
  apiClient: { get: (...args: unknown[]) => getEffectiveDefaults(...args) },
}))

vi.mock("@services/config/SettingsService", () => ({
  settingsService: {
    getTypedSection: (...args: unknown[]) => getTypedSection(...args),
    patchTypedSection: (...args: unknown[]) => patchTypedSection(...args),
  },
}))

const policy = {
  max_attempts: 8,
  attempt_timeout_ms: 180_000,
  total_budget_ms: 900_000,
  base_delay_ms: 500,
  max_delay_ms: 30_000,
}

const envelope = (data: unknown, revision: number) => ({ data, revision })

async function settle(action: () => unknown) {
  await action()
  for (let turn = 0; turn < 5; turn += 1) {
    await Promise.resolve()
    commit()
  }
}

async function mount(): Promise<HTMLElement> {
  const host = document.body.appendChild(document.createElement("div"))
  const dispose = render(() => <SettingsRetry />, host)
  cleanups.push(() => { dispose(); host.remove() })
  await settle(() => {})
  return host
}

const flush = () => settle(() => {})

function field(host: HTMLElement, key: string): HTMLInputElement {
  const element = host.querySelector<HTMLInputElement>(`#llm-retry-${key}`)
  if (!element) throw new Error(`missing input ${key}`)
  return element
}

function setValue(input: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set
  setter?.call(input, value)
  input.dispatchEvent(new Event("input", { bubbles: true }))
}

/** Buttons are localized, so match either the English or the Chinese label. */
function button(host: HTMLElement, kind: "save" | "reload"): HTMLButtonElement {
  const labels = kind === "save" ? ["save", "保存"] : ["reload", "重新加载"]
  const all = [...host.querySelectorAll("button")]
  const match = all.find((candidate) =>
    labels.some((label) => candidate.textContent?.toLowerCase().includes(label)),
  )
  if (!match) throw new Error(`missing ${kind} button; found: ${all.map((b) => b.textContent).join("|")}`)
  return match
}

describe("SettingsRetry", () => {
  beforeEach(() => {
    getTypedSection.mockReset()
    patchTypedSection.mockReset()
    getEffectiveDefaults.mockReset()
    getTypedSection.mockResolvedValue(envelope({ llm_retry: policy }, 3))
  })

  afterEach(() => {
    for (const cleanup of cleanups.splice(0)) cleanup()
  })

  it("loads the core section and renders the current policy", async () => {
    const host = await mount()
    await flush()
    expect(getTypedSection).toHaveBeenCalledWith("core")
    expect(field(host, "max_attempts").value).toBe("8")
    expect(field(host, "attempt_timeout_ms").value).toBe("180000")
  })

  it("shows the effective policy when the new install has no saved override", async () => {
    getTypedSection.mockResolvedValue(envelope({}, 3))
    getEffectiveDefaults.mockResolvedValue({ upstream_retry: { ...policy, max_attempts: 6 } })
    const host = await mount()
    await flush()
    expect(getEffectiveDefaults).toHaveBeenCalledWith("execute/defaults", { cache: "no-store" })
    expect(field(host, "max_attempts").value).toBe("6")
    expect(field(host, "base_delay_ms").value).toBe("500")
    expect(button(host, "save").disabled).toBe(true)
    expect(host.querySelector("details")?.open).toBe(false)
  })

  it("writes only llm_retry back into the core section, keeping other keys", async () => {
    const unrelated = { server: { port: 9562 } }
    getTypedSection
      .mockResolvedValueOnce(envelope({ ...unrelated, llm_retry: policy }, 3))
      .mockResolvedValueOnce(envelope({ ...unrelated, llm_retry: policy }, 4))
    patchTypedSection.mockResolvedValue(
      envelope({ ...unrelated, llm_retry: { ...policy, max_attempts: 10 } }, 5),
    )

    const host = await mount()
    await flush()
    await settle(async () => {
      setValue(field(host, "max_attempts"), "10")
    })
    await settle(async () => {
      button(host, "save").click()
    })
    await flush()

    expect(patchTypedSection).toHaveBeenCalledTimes(1)
    expect(patchTypedSection).toHaveBeenCalledWith("core", { llm_retry: { max_attempts: 8 } }, { llm_retry: { max_attempts: 10 } })
  })

  it("refuses an out-of-range value without calling the server", async () => {
    const host = await mount()
    await flush()
    await settle(async () => {
      setValue(field(host, "max_attempts"), "99")
    })
    await settle(async () => {
      button(host, "save").click()
    })
    await flush()

    expect(patchTypedSection).not.toHaveBeenCalled()
    expect(host.querySelector('[role="alert"]')?.textContent).toContain("max_attempts")
  })

  it("keeps a concurrent edit to an untouched field instead of reverting it", async () => {
    // Another panel saved a new deadline after this panel loaded.
    const concurrent = { ...policy, attempt_timeout_ms: 240_000 }
    const unrelated = { server: { port: 9562 } }
    getTypedSection
      .mockResolvedValueOnce(envelope({ ...unrelated, llm_retry: policy }, 3))
      .mockResolvedValueOnce(envelope({ ...unrelated, llm_retry: concurrent }, 4))
    patchTypedSection.mockResolvedValue(
      envelope({ ...unrelated, llm_retry: { ...concurrent, max_attempts: 10 } }, 5),
    )

    const host = await mount()
    await flush()
    await settle(async () => {
      setValue(field(host, "max_attempts"), "10")
    })
    await settle(async () => {
      button(host, "save").click()
    })
    await flush()

    expect(patchTypedSection).toHaveBeenCalledTimes(1)
    expect(patchTypedSection.mock.calls[0][2]).toEqual({ llm_retry: { max_attempts: 10 } })
    expect(field(host, "attempt_timeout_ms").value).toBe("240000")
  })

  it("preserves a conflicting draft until an explicit reload", async () => {
    patchTypedSection.mockRejectedValue({ status: 409 })

    const host = await mount()
    await flush()
    await settle(() => setValue(field(host, "max_attempts"), "7"))
    await settle(async () => {
      button(host, "save").click()
    })
    await flush()

    expect(host.querySelector('[role="alert"]')).not.toBeNull()
    expect(getTypedSection).toHaveBeenCalledTimes(1)
    expect(field(host, "max_attempts").value).toBe("7")
  })
})
