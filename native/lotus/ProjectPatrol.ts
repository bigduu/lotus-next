import { currentAssignment, controlStopStatus, patrolReadTargets, type AssignmentAttempt } from "../../src/lib/project-work/assignmentHealth"
import { patrolFailure, patrolRequest } from "../../src/services/tickets/patrolProtocol"
import { decodeRuntimeObservation, type RuntimeObservationRead } from "../../src/services/tickets/runtimeObservationProtocol"
import { decodePatrolStatus, type PatrolStatusRead } from "../../src/services/tickets/patrolStatusProtocol"
import { BambooResponseError } from "./BambooSession"
import { nativeProfileScope } from "./ProfileIdentity"
import { ensure, projectClient, safeId, type ProjectManifest } from "./ProjectService"
import { complete, matching, valid, workUnavailableKey, type BoardPage, type Details, type Ticket, type TicketScope } from "./ProjectTickets"
import { sendRequest } from "./Transport"

interface Host {
  base(): string
  selected(): string
  connecting(): boolean
  owner?(): boolean
  online?(): boolean
  info?(): { birth?: string; created?: string; projectId?: string } | null
}

export function patrolAccess(chat: Host) {
  const base = chat.base(), info = chat.info?.(), session = chat.selected()
  // A fresh workspace has no chat stream. The independent project page still
  // verifies owner, manifest and board binding on each explicit request.
  return {
    key: JSON.stringify([base, nativeProfileScope(base), session, info?.birth, info?.created, info?.projectId]),
    ready: !!base && !chat.connecting() && !!chat.owner?.() && (!session || chat.online?.() !== false),
  }
}

export interface ProjectSnapshot {
  base: string
  project: ProjectManifest
  scope: TicketScope
  page: BoardPage
  observeScope?(scope: TicketScope): void
}

export interface PatrolSelection extends ProjectSnapshot {
  ticket: Ticket
  details: Details
}

function verifyScope(selection: ProjectSnapshot, scope: TicketScope) {
  const { project, page } = selection
  const unavailable = workUnavailableKey(scope)
  if (scope.availability?.kind === "forbidden" || unavailable === "scopeOff") throw Error("forbidden")
  if (unavailable || !scope.overview) throw Error("unsupported")
  if (project.id !== page.data.project_id || !scope.binding || scope.binding.scope_id !== selection.scope.binding?.scope_id
    || !valid(scope.binding.binding_revision, 1)
    || scope.binding.binding_revision !== selection.scope.binding?.binding_revision
    || !matching(scope.overview.snapshot, page.snapshot) || !complete(scope.overview)) throw Error("conflict")
}

// A legacy assignment can lack identity fields. Keep such rows in history but
// never select an executor from a title, a session name or list order.
function verifySelection(selection: PatrolSelection) {
  const { page, project, ticket, details } = selection
  const seen = details.ticket
  ensure(project.id === page.data.project_id && ticket.scope_id === selection.scope.binding?.scope_id
    && page.data.rows.some(row => row.ticket === ticket)
    && ticket.id === seen.id && ticket.scope_id === seen.scope_id && ticket.record_revision === seen.record_revision
    && ticket.generation === seen.generation && valid(ticket.generation)
    && ticket.kind === "work" && seen.kind === "work" && seen.state === ticket.state
    && valid(ticket.contract_revision, 1) && ticket.contract_revision === seen.contract_revision
    && ticket.active_assignment === seen.active_assignment && ticket.current_submission === seen.current_submission
    && ticket.accepted_submission === seen.accepted_submission
    && [ticket.active_assignment, ticket.current_submission, ticket.accepted_submission].every(id => id == null || safeId(id)))
  if (!Array.isArray(details.sections) || !details.sections.includes("assignments")
    || !details.sections.includes("requests") || !details.sections.includes("submissions")) throw Error("unsupported")
  ensure(details.assignments.every((a: AssignmentAttempt) =>
    safeId(a?.id) && typeof a.state === "string" && (!a.runtime || (safeId(a.runtime.session_id)
      && (a.runtime.run_id === undefined || safeId(a.runtime.run_id))))
    && (a.work_id === undefined || a.work_id === ticket.id)
    && (a.authority_epoch === undefined || valid(a.authority_epoch, 1))
    && (a.generation === undefined || valid(a.generation, 1))
    && (a.process_stopped === undefined || typeof a.process_stopped === "boolean"))
    && new Set(details.assignments.map(a => a.id)).size === details.assignments.length)
}

export function accessDenied(error: unknown) {
  return error instanceof BambooResponseError ? error.status === 401 || error.status === 403
    : error instanceof Error && error.message === "forbidden"
}

// An independent admission cannot unlock the editor. The caller must still
// own the same selection after each read and before any operation.
export function projectSelectionAccess(selection: PatrolSelection, current: () => boolean) {
  const access = projectSnapshotAccess(selection, current)
  verifySelection(selection)
  return access
}

export function projectSnapshotAccess(selection: ProjectSnapshot, current: () => boolean, cancel?: AbortSignal) {
  const { project } = selection
  const api = projectClient(selection.base, current, undefined, { cancel })
  verifyScope(selection, selection.scope)
  // Keep the visit alive while an outstanding response can still deny access.
  // A superseded UI action must not start any subsequent request.
  async function verify(requested: () => boolean = current) {
    ensure(requested())
    await api.owner()
    ensure(requested())
    const fresh = await api.manifest(project.id)
    ensure(requested())
    if (fresh.status !== project.status || fresh.revision !== project.revision
      || fresh.created_at !== project.created_at || fresh.project_path !== project.project_path
      || fresh.project_manager_session_id !== project.project_manager_session_id) throw Error("conflict")
    const scope = await api.call<TicketScope>("tickets/scope")
    ensure(current())
    // A read-only tool can observe the loss of reply authority. Retire
    // private edits before rejecting a disabled or replaced scope.
    selection.observeScope?.(scope)
    verifyScope(selection, scope)
    ensure(current() && requested())
    return scope
  }
  return { api, verify }
}

export async function readProjectPatrol(selection: PatrolSelection, active: () => boolean, signal: AbortSignal) {
  const { base, page, ticket, project, details } = selection
  const current = () => !signal.aborted && active()
  const { verify } = projectSelectionAccess(selection, current)
  await verify()
  const now = Date.now(), authorityEpoch = page.snapshot.authority_epoch
  const owner = currentAssignment({ workId: ticket.id, generation: ticket.generation, authorityEpoch,
    currentAssignmentId: ticket.active_assignment, contractRevision: ticket.contract_revision, nowMs: now,
    attempts: { status: "available", value: details.assignments, updatedAt: null } })
  const targets = patrolReadTargets(ticket, details, authorityEpoch, now)
  const common = { projectId: project.id, workId: ticket.id, generation: ticket.generation, snapshot: page.snapshot }
  async function read<T>(endpoint: "observation" | "status", decode: (value: unknown) => T):
    Promise<T | { status: ReturnType<typeof patrolFailure> }> {
    const target = targets[endpoint === "observation" ? "observation" : "patrol"]
    if (!target) return { status: "unknown" as const }
    const { path, body, headers } = patrolRequest(endpoint, { ...common, ...target })
    ensure(current())
    try {
      const response = await sendRequest(base + "/api/v1/" + path, {
        method: "POST", credentials: "omit", cache: "no-store", redirect: "error",
        signal: AbortSignal.any([signal, AbortSignal.timeout(15000)]),
        headers: { "Content-Type": "application/json", ...headers }, body: JSON.stringify(body),
      })
      if (!response.ok) throw new BambooResponseError(response.status)
      return decode(await response.json())
    } catch (error) {
      if (accessDenied(error)) throw error
      return { status: patrolFailure(error instanceof BambooResponseError ? error.status : undefined) }
    }
  }
  const [observation, patrol]: [RuntimeObservationRead, PatrolStatusRead] = await Promise.all([
    read("observation", value => decodeRuntimeObservation(value, { ...common, ...targets.observation! })),
    read("status", value => decodePatrolStatus(value, { ...common, ...targets.patrol! })),
  ])
  ensure(current())
  await verify()
  return { owner, observation, patrol, at: Date.now(), stop: controlStopStatus(ticket, details, authorityEpoch),
    history: details.assignments.filter(a => a !== owner.attempt) as AssignmentAttempt[] }
}

export type ProjectPatrolReport = Awaited<ReturnType<typeof readProjectPatrol>>
