import { currentRequest, stages, timelineStage, type Stage } from "../../src/services/tickets/workTimeline"
import { text } from "./preferences"
import { supervisorLabels } from "./SupervisorLabels"
import type { Inspection, WorkScope } from "./SupervisorTickets"
import { sameBinding } from "./SupervisorTickets"

type Group = Stage | "goal" | "archived"
const order: Group[] = ["goal", ...Object.keys(stages) as Stage[], "archived"]

export function stageLabel(stage: Group) {
  if (stage === "goal") return text("objectives_goal_review")
  if (stage === "archived") return supervisorLabels.archived
  return text(stages[stage])
}

export const filters = () => [
  { value: "all", label: supervisorLabels.allTickets },
  ...order.map(value => ({ value, label: stageLabel(value) })),
]

export function supervisorTimeline(
  records: Inspection[], selected: string, filter: string, query: string, incomplete: boolean,
) {
  const goals = records.filter(({ view }) => view.ticket.kind === "goal" && !view.ticket.archived)
  const groups = new Map(order.map(stage => [stage, [] as Inspection[]]))
  const match = query.trim().toLowerCase()
  for (const item of records) {
    const { ticket, requests } = item.view
    const pending = requests.some(request => currentRequest(ticket, request))
    const stage = timelineStage(ticket.state, pending)
    // A single goal is the entry point to the hierarchy. A goal awaiting a
    // decision stays with the other requests instead of hiding in that header.
    const section = ticket.archived ? "archived" :
      !incomplete && goals.length === 1 && goals[0] === item && !pending && stage !== "submitted" ? "goal" : stage
    if (selected) {
      if (ticket.id !== selected) continue
    } else {
      if (filter === "goal" ? ticket.archived || ticket.kind !== "goal" : filter === "all" ? ticket.archived : section !== filter) continue
      if (match && ![ticket.id, ticket.contract.title, ticket.contract.objective, ...requests.map(r => r.prompt)]
        .some(value => value.toLowerCase().includes(match))) continue
    }
    groups.get(section)!.push(item)
  }
  return Array.from(groups, ([stage, items]) => ({ stage, items })).filter(group => group.items.length)
}

// Never show a previously closed action again because a refresh raced a newer
// commit. A new binding needs a separate visit, even if ticket IDs are reused.
export function checkAdvance(previous: WorkScope, next: WorkScope, committed: number) {
  const before = previous.overview.snapshot, after = next.overview.snapshot
  if (!sameBinding(previous.binding, next.binding) || after.authority_epoch < before.authority_epoch ||
    (after.authority_epoch === before.authority_epoch &&
      (after.seq < Math.max(before.seq, committed) || (after.seq === before.seq && after.commit !== before.commit))))
    throw Error("conflict")
}
