import { targets, type Member, type Post, type RoomMessage } from "./DiscussionService"

export type DraftBody = { text: string; ids: string[] }

// Only the posted version owns an operation. A later edit can survive an
// acknowledgement without being mistaken for a new submission or a retry.
export type RoomDraft = DraftBody & { pending?: Post; edit?: DraftBody }

export const blankDraft = (): RoomDraft => ({ text: "", ids: [] })

export function reviseDraft(previous: RoomDraft, text: string, ids: string[]): RoomDraft {
  const { pending } = previous
  if (!pending) return { text, ids }
  if (pending.text === text.trim() && JSON.stringify(targets(pending)) === JSON.stringify(ids))
    return { text, ids, pending }
  return { ...previous, edit: { text, ids } }
}

export function received(draft: RoomDraft, member: string | undefined, messages: RoomMessage[]) {
  const sent = draft.pending
  return !!sent && messages.some((m) =>
    m.kind === "human" && m.author.id === member && m.post.operation_id === sent.operation_id &&
    m.post.text === sent.text && JSON.stringify(targets(m.post)) === JSON.stringify(targets(sent)),
  )
}

export function mentionLabels(members: Member[]) {
  const key = (name: string) => name.normalize("NFKC").trim().toLowerCase()
  const names = new Set<string>(), repeated = new Set<string>()
  for (const { name } of members) {
    const label = key(name)
    if (names.has(label)) repeated.add(label)
    names.add(label)
  }
  return members.map((m) => repeated.has(key(m.name)) ? { ...m, name: m.name + " · " + m.id } : m)
}
