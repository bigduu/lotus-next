import {
  acceptedRun, codingIdentity, runRequest, validRunOptions, type RunOptions, type RunReceipt,
} from "../../src/services/tickets/projectRunProtocol"
import { profileVisit } from "./ProfileIdentity"
import { projectSelectionAccess, type PatrolSelection } from "./ProjectPatrol"
import { ensure, hostPath, ProjectAccessLost, safeId, type ProjectClient } from "./ProjectService"
import { ticketActions, type TicketScope } from "./ProjectTickets"
import { sameAuthorization } from "./Transport"

export type { RunOptions }
export type RunChoice = { plan: RunOptions; path: string; section: string; coding: boolean }

const writable = (scope: TicketScope) =>
  scope.health === "writable" && scope.mutation_enabled === true && scope.dispatch_enabled === true

export async function prepareRun(api: ProjectClient, selection: PatrolSelection) {
  const { ticket, project, page } = selection
  ensure(ticketActions(page, ticket).includes("start"))
  const target = {
    project_id: project.id, scope_id: ticket.scope_id, work_id: ticket.id,
    record_revision: ticket.record_revision, authority_epoch: page.snapshot.authority_epoch,
  }
  const result = await api.call<RunOptions>("tickets/project-run", "POST", { target })
  ensure(validRunOptions(result, target) && result.worktrees.every(t => hostPath(t.worktree)) &&
    result.sections.every(item => safeId(item.id) && typeof item.name === "string" && !!item.name.trim()) &&
    new Set(result.sections.map(item => item.id)).size === result.sections.length)
  if (result.project_revision !== project.revision) throw Error("conflict")
  // Echo only the requested fields. The response is never a start payload.
  return { ...result, target, coding_available: result.coding_available === true && writable(selection.scope) }
}

// Retain an idempotency key across panel remounts, never the permission or
// checkout text. A new login or managed engine visit cannot reuse it.
const attempts = new Map<string, { current(): boolean; ids: Map<string, string> }>()
function operation(selection: PatrolSelection, identity: (string | number)[]) {
  const { base, project, ticket, scope } = selection
  let visit = attempts.get(base)
  if (!visit?.current()) {
    const account = sameAuthorization(base), profile = profileVisit(base)
    visit = { current: () => account() && (!profile || profile.current()), ids: new Map() }
    attempts.set(base, visit)
  }
  const key = crypto.createHash("sha256").update(JSON.stringify([
    project.created_at, scope.binding?.binding_revision, ticket.generation, ticket.contract_revision, ...identity,
  ])).digest("hex")
  const id = visit.ids.get(key) ?? crypto.randomUUID()
  visit.ids.set(key, id)
  return id
}

export class UnconfirmedCodingRun extends Error {}

export async function dispatchRun(api: ProjectClient, selection: PatrolSelection, choice: RunChoice, current: () => boolean) {
  const { page, project, ticket } = selection
  const { plan, path, section, coding } = choice
  const target = plan.target
  ensure(current() && ticketActions(page, ticket).includes("start") && page.data.project_id === project.id &&
    page.data.rows.some(row => row.ticket === ticket) && target.work_id === ticket.id && target.scope_id === ticket.scope_id &&
    target.authority_epoch === page.snapshot.authority_epoch && target.record_revision === ticket.record_revision &&
    target.project_id === project.id && plan.project_revision === project.revision)
  let client = api, id: string
  if (coding) {
    const selected = codingIdentity(plan, path, section)
    ensure(selected && writable(selection.scope))
    const review = projectSelectionAccess(selection, current)
    client = review.api
    await client.owner()
    const latest = await prepareRun(client, selection)
    if (JSON.stringify(codingIdentity(latest, path, section)) !== JSON.stringify(selected) ||
        latest.sections.find(s => s.id === section)?.name !== plan.sections.find(s => s.id === section)?.name ||
        (!section && latest.sections.length)) throw Error("conflict")
    if (!writable(await review.verify()) || !current()) throw Error("conflict")
    id = operation(selection, selected)
  } else {
    await client.owner()
    ensure(current())
    const fresh = await client.manifest(project.id)
    ensure(fresh.status === "active" && fresh.revision === project.revision)
    id = crypto.randomUUID()
  }
  const body = runRequest(plan, path, section, id, coding ? "allow_host_commands" : undefined)
  ensure(body && current())
  try {
    const receipt = await client.call<RunReceipt>("tickets/project-run", "POST", body)
    ensure(current() && acceptedRun(receipt, id, ticket.id) && safeId(receipt.assignment_id))
    return receipt.errors.length ? "assignmentFailed" as const : "runSent" as const
  } catch (error) {
    if (!coding || (error instanceof Error && !(error instanceof ProjectAccessLost) &&
        ["conflict", "forbidden", "unsupported", "rejected"].includes(error.message))) throw error
    throw new UnconfirmedCodingRun()
  }
}
