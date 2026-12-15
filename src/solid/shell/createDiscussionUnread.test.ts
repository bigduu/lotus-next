import { createRoot, createSignal, flush } from "solid-js"
import { afterEach, beforeEach, expect, it, vi } from "vitest"
import { discussionsService, type DiscussionBinding } from "@services/discussions"
import { createDiscussionUnread } from "./createDiscussionUnread"

const binding: DiscussionBinding = {
  group_id: "room", title: "Release", member: { id: "reader", name: "Lin", role: "Host" },
  local_members: [], can_add_members: false,
}
const activity = (last_sequence: number, last_incoming_sequence = last_sequence) => [{
  group_id: binding.group_id, member_id: binding.member.id, last_sequence, last_incoming_sequence,
}]

let dispose: (() => void) | undefined

beforeEach(() => {
  localStorage.clear()
  vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible")
})

afterEach(() => {
  dispose?.()
  vi.restoreAllMocks()
})

async function settle() {
  flush()
  await Promise.resolve()
  flush()
}

async function mount() {
  const mounted = createRoot(cleanup => {
    dispose = cleanup
    const [host, setHost] = createSignal("host-a")
    return { read: createDiscussionUnread(host, () => true), setHost }
  })
  await settle()
  return mounted
}

it("keeps the same room and reader independent across Host changes", async () => {
  const service = vi.spyOn(discussionsService, "activity").mockResolvedValue(activity(0))
  const { read, setHost } = await mount()
  expect(read.status(binding)?.unread).toBe(false)

  service.mockResolvedValue(activity(1))
  window.dispatchEvent(new Event("online"))
  await settle()
  expect(read.status(binding)?.unread).toBe(true)
  setHost("host-b")
  await settle()
  expect(read.status(binding)?.unread).toBe(false)
  setHost("host-a")
  await settle()
  expect(read.status(binding)?.unread).toBe(true)
})

it("uses displayed posts to close a gap and skips own posts without skipping an incoming post", async () => {
  const service = vi.spyOn(discussionsService, "activity").mockResolvedValue(activity(1))
  const { read } = await mount()
  service.mockResolvedValue(activity(6, 5))
  window.dispatchEvent(new Event("online"))
  await settle()

  expect(read.status(binding)?.hasEarlierGap).toBe(false)
  read.recordDisplayed(binding, [4, 5], [3, 6])
  await settle()
  expect(read.status(binding)).toMatchObject({ unread: true, hasEarlierGap: true })
  read.recordDisplayed(binding, [2], [3, 6])
  await settle()
  expect(read.status(binding)).toMatchObject({ unread: false, hasEarlierGap: false })
})

it("marks the authorized, already-fetched room tail even while activity is behind", async () => {
  const service = vi.spyOn(discussionsService, "activity").mockResolvedValue(activity(45))
  const { read, setHost } = await mount()
  service.mockResolvedValue(activity(119))
  window.dispatchEvent(new Event("online"))
  await settle()

  // A newer tail can be in the transcript without being visible in the viewport.
  read.recordDisplayed(binding, [75], [])
  await settle()
  expect(read.status(binding)).toMatchObject({ unread: true, hasEarlierGap: true })
  read.markRead({ ...binding, member: { ...binding.member, id: "another-reader" } }, 121)
  await settle()
  expect(read.status(binding)?.unread).toBe(true)
  read.markRead(binding, 120)
  await settle()
  expect(read.status(binding)).toMatchObject({ unread: false, hasEarlierGap: false })

  service.mockResolvedValue(activity(120))
  window.dispatchEvent(new Event("online"))
  await settle()
  expect(read.status(binding)?.unread).toBe(false)
  setHost("host-b")
  await settle()
  setHost("host-a")
  await settle()
  expect(read.status(binding)?.unread).toBe(false)

  service.mockResolvedValue(activity(121))
  window.dispatchEvent(new Event("online"))
  await settle()
  expect(read.status(binding)?.unread).toBe(true)
})

it("publishes own-message recency without a new unread flag and ignores a stale poll for that reader", async () => {
  const service = vi.spyOn(discussionsService, "activity").mockResolvedValue(activity(0))
  const { read } = await mount()
  const latest = { ...activity(2, 0)[0]!, last_message_at: "2026-12-08T10:00:00Z" }
  service.mockResolvedValue([latest])
  window.dispatchEvent(new Event("online"))
  await settle()
  expect(read.status(binding)).toMatchObject({ activity: latest, unread: false })
  service.mockResolvedValue(activity(1, 0))
  window.dispatchEvent(new Event("online"))
  await settle()
  expect(read.status(binding)?.activity).toEqual(latest)
  expect(read.status({ ...binding, member: { ...binding.member, id: "other" } })).toBeUndefined()
})
