import type { DiscussionActivity, DiscussionBinding } from "@services/discussions"
import { compareRfc3339Instants } from "@shared/utils/compareRfc3339Instants"

function instant(value: string | null | undefined) {
  return typeof value === "string" && Number.isFinite(Date.parse(value)) ? value : undefined
}

function recentTime(binding: DiscussionBinding, activity?: DiscussionActivity) {
  // Binding responses and the activity poll can arrive in either order.
  const latest = activity && activity.last_sequence >= (binding.last_sequence ?? 0)
    ? instant(activity.last_message_at) : undefined
  return latest ?? instant(binding.last_message_at) ?? instant(binding.created_at) ?? instant(activity?.created_at)
}

// A metadata revision does not version the transcript. Keep the caller's
// preferred binding on a tie, and never carry activity across readers.
function reconcile(preferred: DiscussionBinding, other: DiscussionBinding): DiscussionBinding {
  if (preferred.member.id !== other.member.id) return preferred
  const metadata = (other.revision ?? 0) > (preferred.revision ?? 0) ? other : preferred
  const alternate = metadata === preferred ? other : preferred
  const sequence = metadata.last_sequence ?? -1
  const candidate = alternate.last_sequence ?? -1
  const fillsMissingTime = candidate === sequence && !instant(metadata.last_message_at) && instant(alternate.last_message_at)
  const messages = candidate > sequence || fillsMissingTime ? alternate : metadata
  const created = metadata.created_at ?? alternate.created_at
  if (messages === metadata && created === metadata.created_at) return metadata
  return { ...metadata, created_at: created, last_sequence: messages.last_sequence, last_message_at: messages.last_message_at }
}

export function mergeDiscussionList(
  previous: DiscussionBinding[], bindings: DiscussionBinding[], retired: ReadonlySet<string>,
): DiscussionBinding[] {
  const rooms = new Map(previous.map(room => [room.group_id, room]))
  for (const binding of bindings) {
    if (retired.has(binding.group_id)) continue
    const current = rooms.get(binding.group_id)
    rooms.set(binding.group_id, current ? reconcile(current, binding) : binding)
  }
  return [...rooms.values()]
}

export function saveDiscussion(
  previous: DiscussionBinding[], binding: DiscussionBinding, created: boolean,
): DiscussionBinding[] {
  const index = previous.findIndex(room => room.group_id === binding.group_id)
  const current = previous[index]
  if (!current) return created ? [binding, ...previous] : [...previous, binding]
  // The first list may already include a create whose confirmation was delayed.
  const saved = reconcile(binding, current)
  if (created) return [saved, ...previous.filter(room => room !== current)]
  return previous.map(room => room === current ? saved : room)
}

export function recentDiscussions(
  bindings: readonly DiscussionBinding[],
  activityFor: (binding: DiscussionBinding) => DiscussionActivity | undefined,
): DiscussionBinding[] {
  return bindings.map(binding => ({ binding, time: recentTime(binding, activityFor(binding)) }))
    .sort((a, b) => {
      // Stable sort preserves the confirmed creation order on an older Host.
      if (!a.time || !b.time) return Number(!!b.time) - Number(!!a.time)
      return compareRfc3339Instants(b.time, a.time) || a.binding.group_id.localeCompare(b.binding.group_id)
    })
    .map(row => row.binding)
}
