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

export function saveDiscussion(
  previous: DiscussionBinding[], binding: DiscussionBinding, created: boolean,
): DiscussionBinding[] {
  const index = previous.findIndex(room => room.group_id === binding.group_id)
  const current = previous[index]
  if (!current) return created ? [binding, ...previous] : [...previous, binding]
  // The first list may already include a create whose confirmation was delayed.
  const saved = (current.revision ?? 0) > (binding.revision ?? 0) ? current : binding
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
