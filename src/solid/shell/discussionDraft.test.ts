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
