import { flush } from "solid-js"
import { afterEach, expect, it } from "vitest"
import { discardDiscussionDrafts } from "@/lib/composer/recoverableDrafts"
import type { DiscussionMessage } from "@services/discussions"
import { createDiscussionDraft, type DiscussionDrafts } from "./discussionDraft"

const scope = { backend: "http://127.0.0.1:9562/api/v1", group: "room-a", reader: "reader" }
const recipient = { id: "peer", name: "Ada", role: "Reviewer" }
const open = (rooms: DiscussionDrafts, identity = scope, durable = false) =>
  createDiscussionDraft(rooms, identity, () => durable, () => true)

afterEach(discardDiscussionDrafts)

it("recovers only the matching authorized Host, group and reader", () => {
  const drafts: DiscussionDrafts = new Map()
  const current = open(drafts, scope, true)
  current.edit("Keep this draft")
  current.addRecipient(recipient)
  const pending = current.prepare()!.post

  const restored = open(new Map(), scope, true)
  expect(restored.draft().text).toBe("Keep this draft")
  expect(restored.selected()).toEqual([recipient])
  expect(restored.prepare()).toEqual({ post: pending, fresh: false })
  expect(open(new Map(), scope).draft().text).toBe("")
  expect(open(new Map(), { ...scope, backend: "http://127.0.0.1:9563/api/v1" }, true).draft().text).toBe("")
  expect(open(new Map(), { ...scope, group: "room-b" }, true).draft().text).toBe("")
  expect(open(new Map(), { ...scope, reader: "other" }, true).draft().text).toBe("")
  discardDiscussionDrafts()
  expect(open(new Map(), scope, true).draft().pending).toEqual([])
})

it("acknowledges an older operation without dropping a new draft with the same text", () => {
  const current = open(new Map())
  current.edit("A reusable phrase")
  const older = current.prepare()!.post
  current.edit("An edit")
  current.edit("A reusable phrase")
  const newer = current.prepare()!.post
  expect(newer.operation_id).not.toBe(older.operation_id)

  const receipt: DiscussionMessage = { sequence: 1, created_at: "2026-12-08T00:00:00.000Z", kind: "human",
    author: { id: scope.reader, name: "Lin", role: "Owner" }, post: older }
  current.reconcile([{ ...receipt, author: recipient }, { ...receipt, kind: "agent" }])
  flush()
  expect(current.draft().pending.map(entry => entry.post)).toEqual([older, newer])
  current.reconcile([receipt])
  flush()
  expect(current.draft().text).toBe("A reusable phrase")
  expect(current.draft().pending.map(entry => entry.post)).toEqual([newer])
  current.confirm(newer.operation_id)
  flush()
  expect(current.draft().text).toBe("")
  expect(current.draft().pending).toEqual([])
})

it.each(["confirmed", "rejected", "unconfirmed"] as const)(
  "settles a %s send against the current draft after leaving and returning",
  (status) => {
    const rooms: DiscussionDrafts = new Map()
    const outgoing = open(rooms, scope, true)
    outgoing.edit("Original message")
    outgoing.addRecipient(recipient)
    const { post } = outgoing.prepare()!
    expect(outgoing.startSend(post.operation_id)).toBe(true)

    const other = open(rooms, { ...scope, group: "room-b" }, true)
    other.edit("Unrelated draft")
    const reopened = open(rooms, scope, true)
    expect(reopened.isSending()).toBe(true)
    expect(reopened.startSend(post.operation_id)).toBe(false)
    reopened.edit("New message")
    reopened.removeRecipient(recipient.id)
    const newestRecipient = { id: "peer-2", name: "Bea", role: "Implementer" }
    reopened.addRecipient(newestRecipient)

    outgoing.finishSend({ status, operationId: post.operation_id })
    flush()
    expect(reopened.sendState()?.status).toBe(status)
    expect(reopened.isSending()).toBe(false)
    expect(reopened.draft().text).toBe("New message")
    expect(reopened.selected()).toEqual([newestRecipient])
    expect(other.draft().text).toBe("Unrelated draft")
    expect(reopened.draft().pending.map(entry => entry.post)).toEqual(status === "unconfirmed" ? [post] : [])
    expect(open(new Map(), scope, true).draft()).toEqual(reopened.draft())

    if (status === "unconfirmed") {
      expect(reopened.startSend(post.operation_id)).toBe(true)
      reopened.finishSend({ status: "confirmed", operationId: post.operation_id })
      flush()
      expect(reopened.draft().pending).toEqual([])
      expect(reopened.draft().text).toBe("New message")
    }
  },
)

it("does not apply a late result after the room's send authority was discarded", () => {
  const rooms: DiscussionDrafts = new Map()
  const old = open(rooms, scope, true)
  old.edit("Old")
  const { post } = old.prepare()!
  old.startSend(post.operation_id)
  old.discard()

  const current = open(rooms, scope, true)
  current.edit("New")
  const other = open(rooms, { ...scope, reader: "different-reader" }, true)
  other.edit("New reader draft")
  old.finishSend({ status: "rejected", operationId: post.operation_id }, "host")
  flush()
  expect(current.draft().text).toBe("New")
  expect(other.draft().text).toBe("New reader draft")
})

it("retains the room-only versus owner-auth draft revocation boundaries", () => {
  const rooms: DiscussionDrafts = new Map()
  const current = open(rooms, scope, true)
  const other = open(rooms, { ...scope, group: "room-b" }, true)
  other.edit("Other room")
  current.edit("First")
  const first = current.prepare()!.post
  current.startSend(first.operation_id)
  current.finishSend({ status: "rejected", operationId: first.operation_id }, "room")
  flush()
  expect(current.draft().text).toBe("")
  expect(current.sendState()?.status).toBe("rejected")
  expect(other.draft().text).toBe("Other room")

  current.edit("Second")
  const second = current.prepare()!.post
  current.startSend(second.operation_id)
  current.finishSend({ status: "rejected", operationId: second.operation_id }, "host")
  flush()
  expect(current.draft().text).toBe("")
  expect(current.sendState()?.status).toBe("rejected")
  expect(other.draft().text).toBe("")
  expect(open(new Map(), { ...scope, group: "room-b" }, true).draft().text).toBe("")
})
