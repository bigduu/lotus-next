import { checkReplyAuthority, clearReplyTexts, postReply, type ReplyVisit } from "./TicketReplies"
import { projectText } from "./locales/project"
import { supervisorLabels } from "./SupervisorLabels"
import {
  workPriorities,
  type WorkPriority,
  type WorkState,
  type TicketScope as Scope,
} from "../../src/services/tickets/types"
import type { SprintFilter } from "../../src/services/tickets/sprintProtocol"
import type { BoardWorkView } from "../../src/services/tickets/assignmentTypes"
import {
  association,
  canHandoff,
  localClaim,
  type ProjectContext,
  canSetOutputs,
  deliveryOperations,
  outputPaths,
  prepareHandoff,
  validDeadline,
} from "./ProjectDelivery"
import { provenSubmission, reviewable, reviewCommand, type RequestDecision } from "./ProjectReview"
import { validActions, type ScopedAction } from "../../src/services/scopedActions"
import {
  ensure,
  safeId,
  hostPath,
  supervisorId,
  verifyTicketProject,
  type ProjectClient,
  type ProjectManifest,
  type ProjectSession,
} from "./ProjectService"
interface Snapshot {
  commit: string
  seq: number
  authority_epoch: number
}
interface Cursor {
  commit: string
  query_hash: string
  offset: number
}
export interface Envelope<T> {
  snapshot: Snapshot
  index_seq: number
  coverage: string
  omitted_count: number
  truncated: boolean
  next_cursor: Cursor | null
  data: T
}
export type Ticket = {
  id: string
  scope_id: string
  kind: string
  record_revision: number
  generation: number
  contract_revision: number
  archived: boolean
  paused?: boolean
  state: WorkState
  blocked?: { reason: string } | null
  active_assignment: string | null
  current_submission: string | null
  accepted_submission?: string | null
  priority?: string
  updated_seq?: number
  expected_completion_at?: string | null
  required_new_files?: string[]
  expected_artifact_sha256?: string | null
  contract: { title: string; objective: string; constraints: string[]; acceptance: string[]; allowed_tools?: string[] }
  draft_brief?: { open_questions: string[] } | null
}
const boardStages = ["todo", "doing", "testing", "done"] as const
const boardOrders = ["updated", "priority", "expected_completion"] as const
export type BoardQuery = {
  includeCancelled: boolean
  order?: (typeof boardOrders)[number]
  priority?: WorkPriority
  overdueAsOf?: string
  sprintFilter?: SprintFilter
}
interface Row {
  context?: ProjectContext | null
  pending_context?: ProjectContext | null
  adopted_context?: ProjectContext | null
  ticket: Ticket
  stage: (typeof boardStages)[number] | null
}
interface Board extends Envelope<{ rows: Row[]; project_id: string; counts: Record<string, number> }> {
  scoped_actions_v2?: Record<string, ScopedAction[]>
  owner_actions?: Record<string, string[]>
  project_board_planning_v1?: boolean
  project_run_v1?: boolean
  ticket_owner_actions_v1?: boolean
  codex_handoff_available?: boolean
  bind_execution_session_available?: boolean
}
interface Inspection extends Omit<BoardWorkView, "ticket"> {
  ticket: Ticket
}
export interface TicketScope {
  can_initialize?: boolean
  initialization?: Scope["initialization"]
  availability?: { kind: string; reason_code: string }
  available: boolean
  readable: boolean
  mutation_enabled: boolean
  dispatch_enabled: boolean
  health?: string
  capabilities?: Scope["capabilities"]
  binding?: { scope_id: string; binding_revision: number; supervisor_session_id: string }
  overview?: Envelope<{
    pending_ingress?: { count: number; oldest: { message_id: string; proposal_saved: boolean } | null }
    work_count: number
    open_questions: number
    open_approvals: number
    needs_acceptance: number
  }>
}
export function workUnavailable(s: TicketScope) {
  const key = workUnavailableKey(s)
  return key ? projectText(key) : ""
}
// An unreadable service may just be recovering. A live service that withdraws
// access, the scope binding or the Ticket API must retire previous reply text.
export function replyScopeRevoked(scope: TicketScope, state = workUnavailableKey(scope)) {
  return scope.availability?.kind === "forbidden" || state === "scopeOff" || state === "initFromSupervisor" ||
    (!!state && (scope.available === true || scope.readable === true || scope.availability?.kind === "ready"))
}
export function workUnavailableKey(s: TicketScope) {
  const a = s.availability
  if (s.available === false && s.readable === false) {
    if (a?.kind === "disabled" && a.reason_code === "ticket_mutation_disabled") return "scopeOff"
    if (a?.kind === "uninitialized" && a.reason_code === "scope_uninitialized") return "initFromSupervisor"
    if (a?.kind === "forbidden") return "scopeDenied"
    if (a?.reason_code === "scope_requires_recovery") return "scopeRecovery"
    if (a?.reason_code === "scope_io_error") return "scopeStorage"
  }
  if (
    s.available !== true ||
    s.readable !== true ||
    s.binding?.supervisor_session_id !== supervisorId ||
    !s.binding.scope_id ||
    (a !== undefined && (a?.kind !== "ready" || a.reason_code !== "scope_ready"))
  )
    return "noScope"
  if (s.capabilities?.ticket_scope_v1 !== true) return "unsupported"
  return ""
}
interface RunTarget {
  project_id: string
  scope_id: string
  work_id: string
  record_revision: number
  authority_epoch: number
}
export interface RunPlan {
  target: RunTarget
  project_revision: number
  worktrees: { worktree: string; head: string; branch: string }[]
  sections: { id: string; name: string }[]
}
export const labels = {
  get pause() {
    return projectText("pause")
  },
  get resume() {
    return projectText("resume")
  },
  get reopen() {
    return projectText("reopen")
  },
  get cancel() {
    return projectText("cancelTicket")
  },
  get resolve_draft_questions() {
    return projectText("clarify")
  },
  get planning() {
    return projectText("editPlan")
  },
  get outputs() {
    return projectText("verifyFiles")
  },
  get associate() {
    return projectText("linkFolder")
  },
  get codex() {
    return projectText("continueCodex")
  },
  get start() {
    return projectText("run")
  },
  get bind() {
    return projectText("bindRun")
  },
  get accept() {
    return supervisorLabels.accept
  },
  get reject() {
    return supervisorLabels.revise
  },
}
export type Command = keyof typeof labels
export const valid = (value: number, min = 0) => Number.isSafeInteger(value) && value >= min
export function matching(a: Snapshot, b: Snapshot) {
  return (
    typeof a?.commit === "string" &&
    !!a.commit &&
    a.commit === b?.commit &&
    valid(a.seq) &&
    a.seq === b.seq &&
    valid(a.authority_epoch, 1) &&
    a.authority_epoch === b.authority_epoch
  )
}
export function complete(page: Envelope<unknown>) {
  return (
    ["complete", "authoritative_scope"].includes(page.coverage) &&
    valid(page.index_seq) &&
    page.index_seq >= page.snapshot.seq &&
    page.truncated === false &&
    page.omitted_count === 0
  )
}
export function validTicket(t: Ticket) {
  return (
    safeId(t?.id) &&
    !!t.scope_id &&
    valid(t.record_revision, 1) &&
    typeof t.contract?.title === "string" &&
    typeof t.contract.objective === "string"
  )
}
// Bamboo 2026.12.4 predates the board's capability fields. Its owner endpoint
// supports these exact operations, but no project-run or submission grants.
// Any advertised policy (including an explicit denial) wins over this adapter.
export function legacyBoard(page: Board, version: string) {
  return (
    version === "2026.12.4" &&
    page.project_board_planning_v1 === undefined &&
    page.ticket_owner_actions_v1 === undefined &&
    page.project_run_v1 === undefined &&
    page.scoped_actions_v2 === undefined &&
    page.owner_actions === undefined
  )
}

export function ticketActions(page: Board, t: Ticket, view?: Inspection, version = "") {
  if (t.kind !== "work" || t.archived !== false || !validTicket(t) || (!complete(page) && !page.next_cursor)) return []
  const grants =
    page.scoped_actions_v2 !== undefined
      ? (page.scoped_actions_v2[t.id] ?? [])
          .filter(
            (a) =>
              a.allowed &&
              !a.reason &&
              a.responsible === "user" &&
              a.revision === t.record_revision &&
              a.target_kind === "ticket" &&
              a.target_id === t.id,
          )
          .map((a) => a.action)
      : page.owner_actions?.[t.id]
  const options: Command[] = []
  const legacy = legacyBoard(page, version)
  if (page.project_board_planning_v1 === true || legacy) options.push("planning")
  if (canHandoff(page, t, grants)) {
    const row = page.data.rows.find((r) => r.ticket.id === t.id)
    if (
      row?.context === null &&
      !row.pending_context &&
      !row.adopted_context &&
      (legacy || grants?.includes("set_project_context"))
    )
      options.push("associate")
    else options.push("codex")
  }
  if (legacy) {
    if (canSetOutputs(t)) options.push("outputs")
    if (!t.paused && !t.active_assignment && ["draft", "ready", "blocked"].includes(t.state)) options.push("pause")
    if (t.paused && !t.active_assignment) options.push("resume")
    if (t.state === "cancelled" && !t.active_assignment) options.push("reopen")
    if (!["cancelled", "accepted"].includes(t.state) && !t.active_assignment) options.push("cancel")
    return options
  }
  if (!Array.isArray(grants)) return options
  if (t.state === "submitted" && t.active_assignment === null && provenSubmission(t, view)) {
    if (grants.includes("accept")) options.push("accept")
    if (page.ticket_owner_actions_v1 === true && grants.includes("reject")) options.push("reject")
  }
  if (page.project_run_v1 === true && grants.includes("start")) options.push("start")
  if (page.ticket_owner_actions_v1 === true) {
    if (grants.includes("set_artifact_verification") && canSetOutputs(t)) options.push("outputs")
    if (grants.includes("pause") && !t.paused && ["draft", "ready", "blocked", "active"].includes(t.state))
      options.push("pause")
    if (grants.includes("resume") && t.paused && !t.active_assignment) options.push("resume")
    if (grants.includes("reopen") && t.state === "cancelled" && !t.active_assignment) options.push("reopen")
    if (grants.includes("cancel") && !["accepted", "cancelled"].includes(t.state)) options.push("cancel")
    if (
      grants.includes("resolve_draft_questions") &&
      t.draft_brief?.open_questions?.length &&
      !t.paused &&
      !t.blocked &&
      !t.generation &&
      !t.active_assignment &&
      !t.current_submission &&
      ["ready", "draft"].includes(t.state)
    )
      options.push("resolve_draft_questions")
  }
  return options
}
function readyToBind(page: Board, t: Ticket) {
  return (
    page.bind_execution_session_available === true &&
    t.archived === false &&
    t.kind === "work" &&
    !t.paused &&
    !t.active_assignment &&
    ["draft", "ready"].includes(t.state)
  )
}
const pending = new Map<
  string,
  {
    operation_id: string
    project_id: string
    work_id: string
    expected_record_revision: number
    session_id: string
    session_created_at: string
  }
>()
function boardFilters({ includeCancelled, order, priority, overdueAsOf, sprintFilter }: BoardQuery) {
  ensure(typeof includeCancelled === "boolean")
  ensure(order === undefined || boardOrders.includes(order))
  ensure(priority === undefined || workPriorities.includes(priority))
  ensure(
    overdueAsOf === undefined ||
      (typeof overdueAsOf === "string" &&
        Number.isFinite(Date.parse(overdueAsOf)) &&
        /(?:Z|[+-]\d{2}:\d{2})$/i.test(overdueAsOf) &&
        !overdueAsOf.endsWith("-00:00")),
  )
  ensure(
    sprintFilter === undefined ||
      sprintFilter?.kind === "backlog" ||
      (sprintFilter?.kind === "sprint" && safeId(sprintFilter.sprint_id)),
  )
  return {
    include_cancelled: includeCancelled,
    ...(order && { order }),
    ...(priority && { priority }),
    ...(overdueAsOf && { overdue_as_of: overdueAsOf }),
    ...(sprintFilter && {
      sprint_filter:
        sprintFilter.kind === "sprint" ? { kind: "sprint", sprint_id: sprintFilter.sprint_id } : { kind: "backlog" },
    }),
  }
}
function validBoardRow({ ticket: t, stage }: Row, filters: ReturnType<typeof boardFilters>) {
  return (
    validTicket(t) &&
    t.kind === "work" &&
    t.archived === false &&
    ["draft", "ready", "active", "submitted", "accepted", "blocked", "cancelled"].includes(t.state) &&
    (stage === null || boardStages.includes(stage)) &&
    (filters.include_cancelled || t.state !== "cancelled") &&
    (t.priority === undefined || workPriorities.some((value) => value === t.priority)) &&
    (!filters.priority || (t.priority ?? "medium") === filters.priority)
  )
}
export function projectBoardReader(call: ProjectClient["call"], projectId: string, version: () => string = () => "") {
  // The final page has no cursor hash. Bind each continuation locally to the
  // original filters, including the exact instant used to evaluate deadlines.
  const queries = new WeakMap<Board, string>()
  return async function read(previous?: Board, query: BoardQuery = { includeCancelled: true }) {
    const filters = boardFilters(query)
    const key = JSON.stringify(filters)
    if (previous) ensure(previous.next_cursor && queries.get(previous) === key)
    const page = await call<Board>("tickets/project-board", "POST", {
      project_id: projectId,
      ...filters,
      include_archived: false,
      limit: 100,
      cursor: previous?.next_cursor ?? null,
      fixed_commit: previous?.snapshot.commit ?? null,
    })
    if (
      (filters.order || filters.priority || (filters.overdue_as_of && !legacyBoard(page, version()))) &&
      page.project_board_planning_v1 !== true
    )
      throw Error("planning-unsupported")
    const rows = page.data?.rows
    const counts = page.data?.counts
    ensure(
      matching(page.snapshot, previous?.snapshot ?? page.snapshot) &&
        page.data.project_id === projectId &&
        Array.isArray(rows) &&
        rows.length <= 100 &&
        rows.every((row) => validBoardRow(row, filters)) &&
        [...boardStages, "blocked", "cancelled", "total"].every((k) => valid(counts[k]) && counts[k] <= counts.total),
    )
    const cursor = page.next_cursor
    // Bamboo counts cancelled work before removing hidden rows from the page.
    const loaded = (previous?.data.rows.length ?? 0) + rows.length
    const visible = counts.total - (filters.include_cancelled ? 0 : counts.cancelled)
    ensure(valid(page.omitted_count) && loaded + page.omitted_count === visible)
    ensure(
      cursor === null ||
        (page.truncated === true &&
          page.omitted_count > 0 &&
          rows.length > 0 &&
          cursor.commit === page.snapshot.commit &&
          cursor.offset === loaded &&
          typeof cursor.query_hash === "string" &&
          !!cursor.query_hash &&
          (!previous || cursor.query_hash === previous.next_cursor?.query_hash)),
    )
    ensure(
      ["complete", "authoritative_scope"].includes(page.coverage) &&
        valid(page.index_seq) &&
        page.index_seq >= page.snapshot.seq &&
        (cursor || complete(page)),
    )
    const actions = page.scoped_actions_v2
    if (actions !== undefined) {
      ensure(actions && typeof actions === "object" && !Array.isArray(actions))
      for (const [id, items] of Object.entries(actions)) {
        const ticket = rows.find((r) => r.ticket.id === id)?.ticket
        ensure(
          ticket &&
            validActions(items) &&
            items.every(
              (a) => a.target_kind === "ticket" && a.target_id === id && a.revision === ticket.record_revision,
            ),
        )
      }
    }
    if (previous) {
      ensure(
        previous.project_board_planning_v1 === page.project_board_planning_v1 &&
          previous.project_run_v1 === page.project_run_v1 &&
          previous.ticket_owner_actions_v1 === page.ticket_owner_actions_v1 &&
          previous.bind_execution_session_available === page.bind_execution_session_available &&
          (previous.scoped_actions_v2 === undefined) === (actions === undefined) &&
          Object.keys(previous.data.counts).every((k) => page.data.counts[k] === previous.data.counts[k]),
      )
      page.scoped_actions_v2 = actions && { ...previous.scoped_actions_v2, ...actions }
      page.owner_actions =
        previous.owner_actions && page.owner_actions ? { ...previous.owner_actions, ...page.owner_actions } : undefined
      page.data.rows = [...previous.data.rows, ...rows]
    }
    ensure(new Set(page.data.rows.map((r) => r.ticket.id)).size === page.data.rows.length)
    if (cursor) queries.set(page, key)
    return page
  }
}
export function projectTickets(api: ProjectClient, p: ProjectManifest, origin: string, visit: ReplyVisit) {
  let observed: TicketScope | undefined
  function observeScope(scope: TicketScope) {
    const state = workUnavailableKey(scope)
    if (replyScopeRevoked(scope, state)) {
      clearReplyTexts(visit)
      observed = undefined
    } else if (!state) {
      checkReplyAuthority(visit, observed, scope)
      observed = scope
    }
  }
  const read = projectBoardReader(api.call, p.id, api.version)
  async function inspect(page: Board, t: Ticket) {
    const result = await api.call<Envelope<Inspection[]>>("tickets/inspect", "POST", {
      ids: [t.id],
      sections: ["assignments", "requests", "submissions", ...(t.state === "submitted" ? ["controls"] : [])],
      depth: 0,
      budget_bytes: 65536,
      fixed_commit: page.snapshot.commit,
    })
    ensure(matching(result.snapshot, page.snapshot) && complete(result) && result.data.length === 1)
    const view = result.data[0],
      seen = view.ticket
    ensure(
      seen.id === t.id &&
        seen.record_revision === t.record_revision &&
        seen.scope_id === t.scope_id &&
        Array.isArray(view.requests) &&
        Array.isArray(view.assignments) &&
        Array.isArray(view.submissions) &&
        view.assignments.every(a => safeId(a?.id) && (a.work_id === undefined || a.work_id === t.id)) &&
        new Set(view.assignments.map(a => a.id)).size === view.assignments.length &&
        new Set(view.requests.map((r) => r.id)).size === view.requests.length &&
        new Set(view.submissions.map((s) => s.id)).size === view.submissions.length,
    )
    return view
  }
  async function authority(page: Board, t: Ticket) {
    await api.owner()
    const fresh = await api.manifest(p.id)
    verifyTicketProject(p, fresh)
    ensure(
      fresh.revision === p.revision &&
        page.data.project_id === p.id &&
        page.data.rows.some((row) => row.ticket === t),
    )
    return fresh
  }
  async function checkedBinding(page: Board, t: Ticket, prior: TicketScope) {
    const project = await authority(page, t)
    const s = await api.call<TicketScope>("tickets/scope"),
      binding = s.binding
    observeScope(s)
    ensure(
      !workUnavailable(s) &&
        s.readable === true &&
        s.mutation_enabled === true &&
        s.health === "writable" &&
        s.capabilities?.ticket_scope_v1 === true &&
        binding?.scope_id === t.scope_id &&
        binding.supervisor_session_id === supervisorId &&
        valid(binding.binding_revision, 1),
    )
    if (!s.overview || !matching(s.overview.snapshot, page.snapshot) || !complete(s.overview)) throw Error("conflict")
    if (binding.binding_revision !== prior.binding?.binding_revision || binding.scope_id !== prior.binding.scope_id)
      throw Error("conflict")
    return {
      project,
      scope: s,
      binding: {
        scope_id: binding.scope_id,
        binding_revision: binding.binding_revision,
        supervisor_session_id: binding.supervisor_session_id,
      },
    }
  }
  // Inspection is a read even though it uses POST. Only invoking the returned
  // function can submit a response, so a failed lookup never needs a receipt.
  async function prepareReply(page: Board, t: Ticket, decision: RequestDecision, prior: TicketScope) {
    const { binding, scope } = await checkedBinding(page, t, prior)
    ensure(reviewable(scope, t, decision.request))
    const current = await inspect(page, t)
    const command = reviewCommand(page, binding, current, scope, decision)
    return () => postReply(api, origin, decision.request, command, visit)
  }
  async function handoff(page: Board, t: Ticket, prior: TicketScope) {
    ensure(ticketActions(page, t, undefined, api.version()).includes("codex"))
    await checkedBinding(page, t, prior)
    ensure(ticketActions(page, t, undefined, api.version()).includes("codex"))
    return prepareHandoff(api, origin, page, t)
  }
  async function update(
    page: Board,
    t: Ticket,
    command: Command,
    input: string,
    view: Inspection,
    prior: TicketScope,
    deadline = t.expected_completion_at ?? "",
  ) {
    const version = api.version()
    ensure(ticketActions(page, t, view, version).includes(command))
    const { binding, project } = await checkedBinding(page, t, prior)
    if (version !== api.version()) throw Error("conflict")
    let operation: object | object[]
    if (command === "accept" || command === "reject") {
      const seen = provenSubmission(t, view)
      ensure(seen && JSON.stringify(seen) === JSON.stringify(provenSubmission(t, await inspect(page, t))))
      if (command === "reject") ensure(input.trim() && input.trim().length <= 512)
      operation = {
        op: command,
        work_id: t.id,
        submission_id: seen.id,
        ...(command === "reject"
          ? { reason: input.trim() }
          : { evidence: ["The User reviewed and accepted this exact submission."] }),
      }
    } else if (command === "planning") {
      ensure(["low", "medium", "high", "critical"].includes(input) && validDeadline(deadline))
      operation = {
        op: "set_planning_metadata",
        ticket_id: t.id,
        expected_record_revision: t.record_revision,
        priority: input,
        expected_completion_at: deadline.trim() || null,
      }
    } else if (command === "associate") {
      ensure(
        localClaim(origin) &&
          p.resource_revision === project.resource_revision &&
          JSON.stringify(association(p, t, input)) === JSON.stringify(association(project, t, input)),
      )
      operation = association(project, t, input)
    } else if (command === "outputs") {
      operation = deliveryOperations(t, outputPaths(input))
    } else if (command === "resolve_draft_questions") {
      ensure(input.trim() && new TextEncoder().encode(input.trim()).length <= 2048)
      operation = { op: command, work_id: t.id, expected_record_revision: t.record_revision, resolution: input.trim() }
    } else {
      ensure(["pause", "resume", "cancel", "reopen"].includes(command) && (command !== "pause" || input.trim()))
      operation = {
        op: command === "resume" ? "ready" : command,
        work_id: t.id,
        ...(command === "pause" ? { reason: input.trim() } : {}),
      }
    }
    const operation_id = crypto.randomUUID()
    const receipt = await api.call<{ operation_id: string; principal: string; committed_seq: number }>(
      "tickets/update",
      "POST",
      {
        operation_id,
        binding,
        expected_seq: page.snapshot.seq,
        expected_epoch: page.snapshot.authority_epoch,
        operations: Array.isArray(operation) ? operation : [operation],
      },
    )
    ensure(
      receipt.operation_id === operation_id &&
        receipt.principal.startsWith("user:") &&
        valid(receipt.committed_seq, page.snapshot.seq + 1),
    )
    return receipt.committed_seq
  }
  async function plan(page: Board, t: Ticket) {
    ensure(ticketActions(page, t).includes("start"))
    const target: RunTarget = {
      project_id: p.id,
      scope_id: t.scope_id,
      work_id: t.id,
      record_revision: t.record_revision,
      authority_epoch: page.snapshot.authority_epoch,
    }
    const result = await api.call<RunPlan>("tickets/project-run", "POST", { target })
    ensure(
      Object.keys(target).every((k) => result.target[k as keyof RunTarget] === target[k as keyof RunTarget]) &&
        result.project_revision === p.revision &&
        Array.isArray(result.worktrees) &&
        Array.isArray(result.sections) &&
        result.worktrees.every((w) => hostPath(w.worktree) && w.head && w.branch) &&
        result.sections.every((s) => safeId(s.id) && s.name),
    )
    return result
  }
  async function start(page: Board, t: Ticket, plan: RunPlan, path: string, section: string) {
    ensure(
      ticketActions(page, t).includes("start") &&
        plan.target.work_id === t.id &&
        plan.target.project_id === p.id &&
        plan.target.record_revision === t.record_revision &&
        plan.project_revision === p.revision,
    )
    const tree = plan.worktrees.find((w) => w.worktree === path)
    ensure(tree && (plan.sections.length ? plan.sections.some((s) => s.id === section) : !section))
    await authority(page, t)
    const operation_id = crypto.randomUUID()
    const result = await api.call<{
      operation_id: string
      status: string
      work_id: string
      assignment_id: string
      errors: unknown[]
    }>("tickets/project-run", "POST", {
      target: plan.target,
      start: {
        operation_id,
        project_revision: p.revision,
        section_id: section || null,
        worktree: tree.worktree,
        head: tree.head,
        branch: tree.branch,
      },
    })
    ensure(
      result.operation_id === operation_id &&
        result.work_id === t.id &&
        result.status === "accepted_for_dispatch" &&
        result.assignment_id &&
        Array.isArray(result.errors),
    )
    return result.errors.length ? ("assignmentFailed" as const) : ("runSent" as const)
  }
  const key = (s: ProjectSession) => JSON.stringify([origin, p.id, s.id, s.created_at])
  function bindable(page: Board, t: Ticket, s: ProjectSession) {
    const prior = pending.get(key(s))
    return (
      readyToBind(page, t) &&
      s.project_id === p.id &&
      s.kind === "root" &&
      !!s.created_at &&
      s.is_running === false &&
      s.id !== supervisorId &&
      s.id !== p.project_manager_session_id &&
      (!prior || (prior.work_id === t.id && prior.expected_record_revision === t.record_revision))
    )
  }
  async function bind(page: Board, t: Ticket, s: ProjectSession) {
    ensure(bindable(page, t, s))
    const fresh = await authority(page, t),
      session = await api.session(s.id, p.id, s.created_at)
    ensure(fresh.project_manager_session_id !== s.id && bindable(page, t, session))
    // A lost receipt may represent a committed dispatch. Keep the same operation across pane changes.
    const request = pending.get(key(s)) ?? {
      operation_id: crypto.randomUUID(),
      project_id: p.id,
      work_id: t.id,
      expected_record_revision: t.record_revision,
      session_id: s.id,
      session_created_at: s.created_at,
    }
    pending.set(key(s), request)
    const result = await api.call<{
      status: string
      receipt: { operation_id: string; ids: { assignment: string } }
      errors: { reason: string }[]
      runtime: { observation: { status: string; session_id?: string; receipt?: { session_id: string } } }[]
    }>("tickets/bind-work-session", "POST", request)
    ensure(
      result.status === "accepted_for_dispatch" &&
        result.receipt.operation_id === "bind-work-session/" + request.operation_id &&
        result.receipt.ids.assignment,
    )
    const observation = result.runtime?.[0]?.observation
    if (
      result.errors?.length ||
      !observation ||
      observation.status === "outcome_unknown" ||
      (observation.receipt?.session_id ?? observation.session_id) !== s.id
    )
      return "bindUnconfirmed" as const
    pending.delete(key(s))
    return "bindSent" as const
  }
  return { read, inspect, update, prepareReply, plan, start, bindable, bind, handoff, observeScope }
}
export type BoardPage = Board
export type Details = Inspection
