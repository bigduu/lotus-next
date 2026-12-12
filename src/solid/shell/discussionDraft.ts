import { createSignal } from "solid-js"
import { prepareDiscussionPost, type DiscussionMember, type DiscussionMessage, type DiscussionPost } from "@services/discussions"
import { discardDiscussionDrafts, discussionDraftPrefix } from "@/lib/composer/recoverableDrafts"

type PendingPost = Readonly<{ revision: number; post: DiscussionPost }>
type Draft = Readonly<{
  text: string
  recipients: readonly DiscussionMember[]
  revision: number
  pending: readonly PendingPost[]
}>
type RoomSend = Readonly<{ operationId: string; status: "sending" | "confirmed" | "rejected" | "unconfirmed"; error?: unknown }>
function createRoom(initial: Draft) {
  const [draft, setDraft] = createSignal(initial)
  const [sendState, setSendState] = createSignal<RoomSend>()
  return { current: initial, draft, setDraft, sendState, setSendState, activeSend: undefined as string | undefined }
}
export type DiscussionDrafts = Map<string, ReturnType<typeof createRoom>>

export function forgetDiscussionDraft(rooms: DiscussionDrafts, backend: string, group: string, reader: string) {
  const key = discussionDraftPrefix + JSON.stringify([backend, group, reader])
  const room = rooms.get(key)
  if (room) resetRoom(room)
  rooms.delete(key)
  try { sessionStorage.removeItem(key) } catch { /* Recovery may be disabled. */ }
}

function resetRoom(room: ReturnType<typeof createRoom>, result?: RoomSend) {
  room.current = emptyDraft()
  room.activeSend = undefined
  room.setDraft(room.current)
  room.setSendState(result)
}

const emptyDraft = (): Draft => ({ text: "", recipients: [], revision: 0, pending: [] })
const revision = (value: unknown): value is number => typeof value === "number" && Number.isSafeInteger(value) && value >= 0
const id = (value: unknown): value is string => typeof value === "string" && value.length > 0

function readDraft(key: string): Draft | undefined {
  try {
    const draft: Partial<Draft> | null = JSON.parse(sessionStorage.getItem(key) ?? "null")
    if (!draft || typeof draft.text !== "string" || !revision(draft.revision)
      || !Array.isArray(draft.recipients) || !draft.recipients.every(member => member && id(member.id)
        && typeof member.name === "string" && typeof member.role === "string")
      || !Array.isArray(draft.pending) || !draft.pending.every(entry => entry && revision(entry.revision)
        && entry.post && id(entry.post.operation_id) && typeof entry.post.text === "string"
        && (entry.post.mention === null || id(entry.post.mention))
        && (entry.post.mentions === undefined || Array.isArray(entry.post.mentions) && entry.post.mentions.every(id)))) return undefined
    return { text: draft.text, recipients: draft.recipients, revision: draft.revision, pending: draft.pending }
  } catch { return undefined }
}

export function createDiscussionDraft(rooms: DiscussionDrafts, scope: { backend: string; group: string; reader: string },
  canRecover: () => boolean, multiple: () => boolean) {
  const key = discussionDraftPrefix + JSON.stringify([scope.backend, scope.group, scope.reader])
  // The app owns one mutable source of truth per Host, room and reader. A
  // remounted editor and an outstanding send must never write from separate snapshots.
  const room = rooms.get(key) ?? createRoom((canRecover() ? readDraft(key) : undefined) ?? emptyDraft())
  rooms.set(key, room)

  const write = (next: Draft) => {
    room.current = next
    room.setDraft(next)
    const keep = next.text.length > 0 || next.recipients.length > 0 || next.pending.length > 0
    if (canRecover()) {
      try {
        if (keep) sessionStorage.setItem(key, JSON.stringify(next))
        else sessionStorage.removeItem(key)
      } catch {
        try { sessionStorage.removeItem(key) } catch { /* The in-memory draft remains usable. */ }
      }
    }
  }

  const selected = (value: Draft) => multiple() ? value.recipients : value.recipients.slice(0, 1)
  const matches = (entry: PendingPost) => {
    const expected = entry.post.mentions ?? (entry.post.mention === null ? [] : [entry.post.mention])
    const recipients = selected(room.current)
    return entry.revision === room.current.revision && entry.post.text === room.current.text.trim()
      && expected.length === recipients.length && expected.every((recipient, index) => recipient === recipients[index]?.id)
  }
  const changeRecipients = (recipients: readonly DiscussionMember[]) => {
    if (room.current.recipients.length === recipients.length && room.current.recipients.every((member, index) => member.id === recipients[index]?.id)) return
    write({ ...room.current, recipients, revision: room.current.revision + 1 })
  }
  const acknowledge = (operationIds: ReadonlySet<string>) => {
    const acknowledged = room.current.pending.filter(entry => operationIds.has(entry.post.operation_id))
    if (!acknowledged.length) return
    const pending = room.current.pending.filter(entry => !operationIds.has(entry.post.operation_id))
    if (acknowledged.some(matches)) write({ ...emptyDraft(), revision: room.current.revision + 1, pending })
    else write({ ...room.current, pending })
  }

  return {
    draft: room.draft,
    selected: () => selected(room.draft()),
    sendState: room.sendState,
    startSend(operationId: string) {
      if (room.activeSend || !room.current.pending.some(entry => entry.post.operation_id === operationId)) return false
      room.activeSend = operationId
      room.setSendState({ operationId, status: "sending" })
      return true
    },
    finishSend(result: RoomSend, accessDenied?: "room" | "host") {
      if (room.activeSend !== result.operationId) return
      if (accessDenied) {
        if (accessDenied === "host") {
          for (const entry of rooms.values()) resetRoom(entry, entry === room ? result : undefined)
          discardDiscussionDrafts()
        } else {
          write(emptyDraft())
          resetRoom(room, result)
        }
        return
      }
      if (result.status === "confirmed") acknowledge(new Set([result.operationId]))
      if (result.status === "rejected") {
        write({ ...room.current, pending: room.current.pending.filter(entry => entry.post.operation_id !== result.operationId) })
      }
      room.activeSend = undefined
      room.setSendState(result)
    },
    isSending: () => !!room.activeSend,
    addRecipient(member: DiscussionMember) {
      if (!multiple()) changeRecipients([member])
      else if (!room.current.recipients.some(recipient => recipient.id === member.id)) changeRecipients([...room.current.recipients, member])
    },
    removeRecipient(memberId: string) { changeRecipients(room.current.recipients.filter(member => member.id !== memberId)) },
    edit(text: string) {
      if (text !== room.current.text) write({ ...room.current, text, revision: room.current.revision + 1 })
    },
    prepare(): { post: DiscussionPost; fresh: boolean } | undefined {
      const text = room.current.text.trim()
      if (!text) return undefined
      const retry = room.current.pending.find(matches)
      if (retry) return { post: retry.post, fresh: false }
      const post = prepareDiscussionPost(text, selected(room.current).map(member => member.id))
      write({ ...room.current, pending: [...room.current.pending, { revision: room.current.revision, post }] })
      return { post, fresh: true }
    },
    confirm(operationId: string) { acknowledge(new Set([operationId])) },
    reconcile(messages: readonly DiscussionMessage[]) {
      if (!room.current.pending.length) return
      const accepted = messages.filter(message => message.kind === "human" && message.author.id === scope.reader)
      acknowledge(new Set(accepted.map(message => message.post.operation_id)))
    },
    discard(all = false) {
      if (all) {
        for (const entry of rooms.values()) resetRoom(entry)
        discardDiscussionDrafts()
      } else {
        write(emptyDraft())
        resetRoom(room)
      }
    },
  }
}
