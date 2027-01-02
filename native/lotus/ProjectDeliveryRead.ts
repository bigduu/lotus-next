import { checkedOrchestration, sameDelivery, type Orchestration } from "../../src/services/chat/orchestrationProtocol"
import { deliveryFacts, needsInspection, projectChanges } from "../../src/lib/project-work/delivery"
import { accessDenied, projectSnapshotAccess, type PatrolSelection, type ProjectSnapshot } from "./ProjectPatrol"
import { ensure, safeId, type Inventory, type ProjectClient, type ProjectSession } from "./ProjectService"
import { inspectTicket, type Details, type Ticket } from "./ProjectTickets"

export const deliveryBatch = 12
type Identity = Pick<ProjectSession, "id" | "created_at" | "root_mode_birth_token">
export type DeliverySource = ProjectSnapshot & { manager?: Identity }
type Facts = NonNullable<ReturnType<typeof deliveryFacts>>
type Session = NonNullable<Facts["session"]>
export type RecordRead = { details: Details; facts: Facts; worker?: Identity }
export type Change = ReturnType<typeof projectChanges<Ticket>>[number]
type Progress = { summary: Orchestration; manager: Identity; started: number }
export type DeliveryRead = {
  records: Map<string, RecordRead | null>
  progress?: Progress | null
  inventory?: Inventory | null
}

export function needsOwner(source: DeliverySource, t: Ticket) {
  const grants = source.page.scoped_actions_v2
  if (grants !== undefined) return grants[t.id]?.some(a => a.target_kind === "ticket" && a.target_id === t.id &&
    a.revision === t.record_revision && a.allowed && !a.reason && a.responsible === "user" &&
    (a.action === "accept" || a.action === "resolve_draft_questions")) === true
  return t.state === "submitted" && !!t.current_submission && t.contract.user_acceptance_required === true
}

async function identity(api: ProjectClient, project: string, id: string, created?: string, expected?: Identity) {
  const session = await api.session(id, project, created)
  ensure(!session.parent_session_id && Number.isFinite(Date.parse(session.created_at)))
  if (expected) ensure(expected.id === session.id && expected.created_at === session.created_at &&
    expected.root_mode_birth_token === session.root_mode_birth_token)
  return { id, created_at: session.created_at, root_mode_birth_token: session.root_mode_birth_token }
}

async function progress(api: ProjectClient, source: DeliverySource, expected = source.manager,
  requested?: () => boolean): Promise<Progress> {
  const { project } = source
  const id = project.project_manager_session_id
  ensure(safeId(id))
  const manager = await identity(api, project.id, id, expected?.created_at, expected)
  if (requested) ensure(requested())
  const started = Date.now()
  const result = await api.call<unknown>("sessions/" + encodeURIComponent(id) + "/orchestration")
  const summary = checkedOrchestration(id, result)
  ensure(summary && summary.created_at === manager.created_at && summary.scoped_actions_v2?.project_id === project.id &&
    (!summary.wait_routes || summary.wait_routes.project_id === project.id))
  return { summary, manager, started }
}

async function worker(api: ProjectClient, source: DeliverySource, session: Session, expected?: Identity) {
  ensure(safeId(session.run_id) && safeId(session.session_id) && session.session_id !== source.project.project_manager_session_id)
  return identity(api, source.project.id, session.session_id, session.createdAt, expected)
}

// An unavailable inspector, legacy inventory or missing Manager limits just
// that part of the overview. An authorization failure invalidates the visit.
async function optional<T>(read: () => Promise<T>) {
  try { return await read() }
  catch (error) {
    if (accessDenied(error) || (error instanceof Error && error.message === "conflict")) throw error
    return null
  }
}

async function inspect(api: ProjectClient, source: DeliverySource, t: Ticket) {
  const details = await inspectTicket(api, source.page, t, false)
  const facts = deliveryFacts(t, details, source.page.snapshot.authority_epoch)
  ensure(facts && t.scope_id === source.scope.binding?.scope_id)
  const session = facts.session
  return { details, facts, worker: session ? await optional(() => worker(api, source, session)) ?? undefined : undefined }
}

// Keep the board pinned throughout a wave. A wave covers only explicitly
// revealed rows. The three readers share a budget, including ancillary GETs.
export async function readDelivery(source: DeliverySource, rows: Ticket[], live: () => boolean,
  cancel: AbortSignal, previous?: DeliveryRead): Promise<DeliveryRead> {
  ensure(source.project.status === "active" && rows.length <= deliveryBatch)
  const { api, verify } = projectSnapshotAccess(source, live, cancel)
  await verify()
  const result: DeliveryRead = { ...previous, records: new Map(previous?.records) }
  const tasks: (() => Promise<void>)[] = []
  if (!previous && source.project.project_manager_session_id)
    tasks.push(async () => { result.progress = await optional(() => progress(api, source)) })
  const relevant = rows.filter(needsInspection)
  if (relevant.length && result.inventory === undefined)
    tasks.push(async () => { result.inventory = await optional(() => api.inventory(source.project.id)) })
  for (const ticket of relevant) tasks.push(async () => {
    result.records.set(ticket.id, await optional(() => inspect(api, source, ticket)))
  })
  let cursor = 0
  const next = async () => {
    while (live() && cursor < tasks.length) await tasks[cursor++]()
  }
  await Promise.all([next(), next(), next()])
  await verify()
  return result
}

export async function confirmWorker(source: DeliverySource, ticket: Ticket, record: RecordRead, current: () => boolean,
  requested: () => boolean) {
  const { verify, api } = projectSnapshotAccess(source, current)
  await verify(requested)
  const saved = record.facts.session
  const details = await inspectTicket(api, source.page, ticket, false)
  const fresh = deliveryFacts(ticket, details, source.page.snapshot.authority_epoch)?.session
  ensure(record.worker && saved && fresh && fresh.assignment_id === saved.assignment_id &&
    fresh.run_id === saved.run_id && fresh.session_id === saved.session_id && fresh.createdAt === saved.createdAt)
  await verify(requested)
  return worker(api, source, fresh, record.worker)
}

export async function confirmReport(api: ProjectClient, source: PatrolSelection, hash: string) {
  const { ticket, page } = source
  const prior = deliveryFacts(ticket, source.details, page.snapshot.authority_epoch)
  const read = await inspectTicket(api, page, ticket, false)
  const next = deliveryFacts(ticket, read, page.snapshot.authority_epoch)
  if (!prior?.submission || !next?.submission || prior.submission.id !== next.submission.id ||
    prior.submission.assignment_id !== next.submission.assignment_id ||
    !next.submission.artifacts.some(a => a?.sha256 === hash && a.uri === "artifact://ticket/" + hash))
    throw Error("conflict")
}

// The same URL and head can survive a replaced requirement. Observations may
// advance, but confirmation applies only to the original delivery contract.
export function sameChange(a: Change, b: Change) {
  return !!a.url && a.url === b.url && sameDelivery(a.requirement, b.requirement) &&
    a.requirement.delivery_v3?.background === b.requirement.delivery_v3?.background
}

export async function confirmChange(source: DeliverySource, old: Progress, change: Change,
  current: () => boolean, requested: () => boolean) {
  const { api, verify } = projectSnapshotAccess(source, current)
  await verify(requested)
  ensure(requested())
  const fresh = await progress(api, source, old.manager, requested)
  await verify(requested)
  const now = Date.now()
  for (const view of [old, fresh]) {
    ensure(now >= view.started && projectChanges(view.summary, [], now - view.started)
      .filter(c => sameChange(change, c)).length === 1)
  }
}
