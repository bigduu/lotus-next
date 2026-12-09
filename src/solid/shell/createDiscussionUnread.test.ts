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

  read.recordDisplayed(binding, [4, 5], [3, 6])
  await settle()
  expect(read.status(binding)?.unread).toBe(true)
  read.recordDisplayed(binding, [2], [3, 6])
  await settle()
  expect(read.status(binding)?.unread).toBe(false)
})
