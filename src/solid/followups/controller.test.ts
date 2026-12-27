import { createRoot, flush } from "solid-js"
import { afterEach, expect, it, vi } from "vitest"
import { apiClient, ApiError } from "@services/api"
import type { FollowupSnapshot } from "@services/personalFollowups"
import { createFollowups } from "./controller"

const mock = vi.hoisted(() => ({ scope: "server-a" }))
vi.mock("@services/api", async original => ({ ...await original<typeof import("@services/api")>(),
  apiClient: { getOnce: vi.fn(), postOnce: vi.fn() }, getBackendStorageScope: () => mock.scope }))

const get = vi.mocked(apiClient.getOnce)
const post = vi.mocked(apiClient.postOnce)
const state: FollowupSnapshot = { revision: "1", watches: [], reports: [], settings: null, next_brief_at: null, paused: false }
const counts = { active: 1, paused: false, proposed: 0, unread: 2 }
let cleanup = () => {}
afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.resetAllMocks()
  mock.scope = "server-a"
})

async function settle() {
  for (let i = 0; i < 5; i++) { await Promise.resolve(); flush() }
}
async function mount() {
  const register = vi.fn()
  const c = createRoot(dispose => {
    cleanup = dispose
    return createFollowups(register)
  })
  await settle()
  return { c, register, open: () => c.show(document.createElement("button")) }
}

it("polls only counts while visible, aborts on teardown and never fetches details automatically", async () => {
  vi.useFakeTimers()
  const hidden = vi.spyOn(document, "hidden", "get").mockReturnValue(false)
  get.mockResolvedValue({ ...counts, text: "private" })
  const { c } = await mount()
  expect(get).toHaveBeenCalledWith("personal/followups/status", expect.objectContaining({ cache: "no-store", redirect: "error" }))
  expect(c.status()).toEqual(counts)
  expect(c.showNotice()).toBe(true)
  c.dismiss()
  await settle()
  hidden.mockReturnValue(true)
  document.dispatchEvent(new Event("visibilitychange"))
  await vi.advanceTimersByTimeAsync(25_000)
  expect(get).toHaveBeenCalledTimes(1)
  hidden.mockReturnValue(false)
  get.mockResolvedValue({ ...counts, unread: 0 })
  document.dispatchEvent(new Event("visibilitychange"))
  await settle()
  expect(c.showNotice()).toBe(false)
  get.mockResolvedValue(counts)
  await vi.advanceTimersByTimeAsync(25_000)
  await settle()
  expect(c.showNotice()).toBe(true)
  expect(get).toHaveBeenCalledTimes(3)
  cleanup()
  await vi.advanceTimersByTimeAsync(25_000)
  expect(get).toHaveBeenCalledTimes(3)
})

it("discards late responses from a closed panel or a previous backend", async () => {
  get.mockResolvedValueOnce(counts)
  const { c, open } = await mount()
  let resolve!: (v: FollowupSnapshot) => void
  get.mockReturnValueOnce(new Promise(done => { resolve = done }))
  open()
  await settle()
  expect(c.loading()).toBe(true)
  c.close()
  await settle()
  get.mockResolvedValueOnce(state)
  open()
  await settle()
  resolve({ ...state, revision: "stale" })
  await settle()
  expect(c.snapshot()).toEqual(state)
  mock.scope = "server-b"
  await c.apply({ action: "pause_all" }, state)
  expect(post).not.toHaveBeenCalled()
})

it("binds consent to the displayed snapshot and sends a single revision even on double clicks", async () => {
  get.mockResolvedValueOnce(counts).mockResolvedValueOnce(state)
  const { c, open } = await mount()
  open()
  await settle()
  post.mockResolvedValueOnce({ ...state, revision: "2" })
  const action = { action: "resume", id: "proposed" } as const
  const first = c.apply(action, state)
  const second = c.apply(action, state)
  await Promise.all([first, second])
  await settle()
  await c.apply(action, state)
  expect(post).toHaveBeenCalledTimes(1)
  expect(post).toHaveBeenCalledWith("personal/followups/actions", {
    ...action, expected_revision: "1", timezone: Intl.DateTimeFormat().resolvedOptions().timeZone, language: navigator.language,
  }, expect.objectContaining({ cache: "no-store", redirect: "error" }))
  expect(c.snapshot()?.revision).toBe("2")
})

it("rejects malformed snapshots and revokes access on a forbidden response", async () => {
  get.mockResolvedValueOnce(counts).mockResolvedValueOnce({ ...state, watches: [{ id: "bad" }] })
  const { c, register, open } = await mount()
  open()
  await settle()
  expect(c.snapshot()).toBeUndefined()
  expect(c.error()).toBe("followups_unavailable")
  get.mockRejectedValueOnce(new ApiError("denied", 403, "Forbidden"))
  await c.load()
  await settle()
  expect(c.status()).toBeUndefined()
  expect(register).toHaveBeenLastCalledWith(undefined)
  expect(c.error()).toBe("followups_denied")
  await c.load()
  expect(get).toHaveBeenCalledTimes(3)
})

it("rechecks owner access after POST 403 and still lets the owner pause Inbox when only Agenda is disabled", async () => {
  const watch = { id: "inbox", source: { kind: "inbox" }, goal: "Delivery", status: "active",
    reason: "waiting", next_check_at: null, last_check_at: null, expires_at: null } as const
  const original = { ...state, watches: [watch] }
  const refreshed = { ...original }
  let resolve!: (value: FollowupSnapshot) => void
  get.mockResolvedValueOnce(counts).mockResolvedValueOnce(original)
    .mockReturnValueOnce(new Promise(done => { resolve = done }))
  post.mockRejectedValueOnce(new ApiError("disabled", 403, "Forbidden"))
  const { c, register, open } = await mount()
  open()
  await settle()
  const action = { action: "start", goal: "Check dues", source: { kind: "agenda" } } as const
  await c.apply(action, original)
  await settle()
  expect(c.loading()).toBe(true)
  expect(c.snapshot()).toBeUndefined()
  expect(c.status()).toBeUndefined()
  expect(get).toHaveBeenLastCalledWith("personal/followups", expect.objectContaining({ cache: "no-store", redirect: "error" }))
  resolve(refreshed)
  await settle()
  expect(get).toHaveBeenCalledTimes(3)
  expect(register).not.toHaveBeenCalledWith(undefined)
  expect(c.snapshot()).toBe(refreshed)
  expect(c.status()?.active).toBe(1)
  expect(c.error()).toBe("followups_action_denied")
  await c.apply(action, original)
  expect(post).toHaveBeenCalledTimes(1)
  post.mockResolvedValueOnce({ ...refreshed, revision: "2", watches: [{ ...watch, status: "paused" }] })
  await c.apply({ action: "pause", id: watch.id }, refreshed)
  await settle()
  expect(c.snapshot()?.watches[0].status).toBe("paused")
  expect(c.error()).toBeUndefined()
  expect(post).toHaveBeenCalledTimes(2)
})

it("revokes the launcher after POST 403 when a single follow-up GET also returns 403", async () => {
  const forbidden = new ApiError("denied", 403, "Forbidden")
  get.mockResolvedValueOnce(counts).mockResolvedValueOnce(state).mockRejectedValueOnce(forbidden)
  post.mockRejectedValueOnce(forbidden)
  const { c, register, open } = await mount()
  open()
  await settle()
  await c.apply({ action: "start", goal: "Check dues", source: { kind: "agenda" } }, state)
  await settle()
  expect(c.snapshot()).toBeUndefined()
  expect(c.status()).toBeUndefined()
  expect(register).toHaveBeenLastCalledWith(undefined)
  expect(c.error()).toBe("followups_denied")
  await c.load()
  expect(get).toHaveBeenCalledTimes(3)
  expect(post).toHaveBeenCalledTimes(1)
})
