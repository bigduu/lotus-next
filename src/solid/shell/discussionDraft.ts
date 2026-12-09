import { createSignal } from "solid-js"
import { prepareDiscussionPost, type DiscussionMember, type DiscussionMessage, type DiscussionPost } from "@services/discussions"
import { discussionDraftPrefix } from "@/lib/composer/recoverableDrafts"

type PendingPost = Readonly<{ revision: number; post: DiscussionPost }>
type Draft = Readonly<{
  text: string
  recipients: readonly DiscussionMember[]
  revision: number
  pending: readonly PendingPost[]
}>
export type DiscussionDrafts = Map<string, Draft>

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
  let current = rooms.get(key) ?? (canRecover() ? readDraft(key) : undefined) ?? emptyDraft()
  const [draft, setDraft] = createSignal(current)

  const write = (next: Draft) => {
    current = next
    setDraft(next)
    const keep = next.text.length > 0 || next.recipients.length > 0 || next.pending.length > 0
    if (keep) rooms.set(key, next)
    else rooms.delete(key)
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
    const recipients = selected(current)
    return entry.revision === current.revision && entry.post.text === current.text.trim()
      && expected.length === recipients.length && expected.every((recipient, index) => recipient === recipients[index]?.id)
  }
  const changeRecipients = (recipients: readonly DiscussionMember[]) => {
    if (current.recipients.length === recipients.length && current.recipients.every((member, index) => member.id === recipients[index]?.id)) return
    write({ ...current, recipients, revision: current.revision + 1 })
  }
  const acknowledge = (operationIds: ReadonlySet<string>) => {
    const acknowledged = current.pending.filter(entry => operationIds.has(entry.post.operation_id))
    if (!acknowledged.length) return
    const pending = current.pending.filter(entry => !operationIds.has(entry.post.operation_id))
    if (acknowledged.some(matches)) write({ ...emptyDraft(), revision: current.revision + 1, pending })
    else write({ ...current, pending })
  }

  return {
    draft,
    selected: () => selected(draft()),
    addRecipient(member: DiscussionMember) {
      if (!multiple()) changeRecipients([member])
      else if (!current.recipients.some(recipient => recipient.id === member.id)) changeRecipients([...current.recipients, member])
    },
    removeRecipient(memberId: string) { changeRecipients(current.recipients.filter(member => member.id !== memberId)) },
    edit(text: string) {
      if (text !== current.text) write({ ...current, text, revision: current.revision + 1 })
    },
    prepare(): { post: DiscussionPost; fresh: boolean } | undefined {
      const text = current.text.trim()
      if (!text) return undefined
      const retry = current.pending.find(matches)
      if (retry) return { post: retry.post, fresh: false }
      const post = prepareDiscussionPost(text, selected(current).map(member => member.id))
      write({ ...current, pending: [...current.pending, { revision: current.revision, post }] })
      return { post, fresh: true }
    },
    hasPending(operationId: string) { return current.pending.some(entry => entry.post.operation_id === operationId) },
    confirm(operationId: string) { acknowledge(new Set([operationId])) },
    reconcile(messages: readonly DiscussionMessage[]) {
      if (!current.pending.length) return
      const accepted = messages.filter(message => message.kind === "human" && message.author.id === scope.reader)
      acknowledge(new Set(accepted.map(message => message.post.operation_id)))
    },
    reject(operationId: string) { write({ ...current, pending: current.pending.filter(entry => entry.post.operation_id !== operationId) }) },
    discard() { write(emptyDraft()) },
  }
}
