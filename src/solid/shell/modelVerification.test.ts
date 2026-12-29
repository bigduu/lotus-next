import { flush } from "solid-js"
import { afterEach, expect, it, vi } from "vitest"
import { getBackendStorageScope } from "@services/api"
import { createModelVerification } from "./modelVerification"

vi.mock("@services/api", () => ({ getBackendStorageScope: vi.fn() }))

afterEach(() => {
  vi.restoreAllMocks()
  localStorage.clear()
})

it("persists only at write dispatch and clears after verification in the replacement renderer", () => {
  const backend = vi.mocked(getBackendStorageScope)
  backend.mockReturnValue("host-a")
  const original = createModelVerification()
  let mounted = true
  const abandoned = original.begin(() => mounted)
  mounted = false
  expect(abandoned.beforeWrite()).toBe(false)
  expect(createModelVerification().pending()).toBe(false)

  const sent = original.begin(() => true)
  expect(sent.beforeWrite()).toBe(true)
  backend.mockReturnValue("host-b")
  expect(createModelVerification().pending()).toBe(false)
  backend.mockReturnValue("host-a")
  const replacement = createModelVerification()
  expect(replacement.pending()).toBe(true)
  expect(replacement.begin(() => true).confirm()).toBe(true)
  flush()
  expect(replacement.pending()).toBe(false)
  expect(createModelVerification().pending()).toBe(false)
  expect(sent.confirm()).toBe(false)
})

it("does not clear a newer renderer’s unresolved write with an older readback", () => {
  vi.mocked(getBackendStorageScope).mockReturnValue("host")
  const observer = createModelVerification()
  const stop = observer.observe()
  const earlier = createModelVerification().begin(() => true)
  expect(earlier.beforeWrite()).toBe(true)
  window.dispatchEvent(new StorageEvent("storage", { key: localStorage.key(0) }))
  flush()
  expect(observer.pending()).toBe(true)
  const next = createModelVerification().begin(() => true)
  expect(next.beforeWrite()).toBe(true)
  expect(earlier.confirm()).toBe(false)
  expect(createModelVerification().pending()).toBe(true)
  expect(next.confirm()).toBe(true)
  expect(createModelVerification().pending()).toBe(false)
  stop()
})

it("declines a first-run write if the marker cannot be retained", () => {
  vi.mocked(getBackendStorageScope).mockReturnValue("host")
  vi.spyOn(localStorage, "setItem").mockImplementation(() => { throw new Error("unavailable") })
  const verification = createModelVerification()
  expect(verification.begin(() => true).beforeWrite()).toBe(false)
  flush()
  expect(verification.pending()).toBe(true)
  expect(createModelVerification().pending()).toBe(false)
})

it("only releases the latest first-run attempt in its own shell and backend", () => {
  const backend = vi.mocked(getBackendStorageScope)
  backend.mockReturnValue("host-a")
  const setup = createModelVerification()
  expect(setup.pending()).toBe(false)
  const earlier = setup.begin(() => true)
  flush()
  const latest = setup.begin(() => true)
  expect(latest.isCurrent()).toBe(true)
  expect(earlier.isCurrent()).toBe(false)
  flush()
  expect(earlier.confirm()).toBe(false)
  expect(setup.pending()).toBe(true)
  expect(createModelVerification().pending()).toBe(false)

  backend.mockReturnValue("host-b")
  expect(setup.pending()).toBe(false)
  expect(latest.confirm()).toBe(false)
  backend.mockReturnValue("host-a")
  expect(setup.pending()).toBe(true)
  expect(latest.confirm()).toBe(true)
  flush()
  expect(setup.pending()).toBe(false)
})
