import { cleanup, computed, effect, signal, untracked } from "nsh"
import {
  canDecidePlan,
  checkedProjectGoals,
  projectGoalsPath,
  validTickets,
  type GoalAction,
  type ProjectGoal,
  type ProjectGoals,
} from "../../src/services/project/goalProtocol"
import { projectClient, projectErrorKey, safeId, supervisorId, type ProjectSummary, type ProjectTicketLink } from "./ProjectService"
import { confirmedAck, createGoalExchange } from "./ProjectGoalExchange"
import { goalCapability, sameProject, type GoalCopies, type GoalDraft } from "./ProjectGoalMemory"
import type { Conversation } from "./conversation"

export type { GoalDraft } from "./ProjectGoalMemory"
export type GoalVisit = {
  personal?: boolean
  base: string
  session: string
  created: string
  birth?: string
  language: () => string
  current: () => boolean
  authorized: () => boolean
  openTicket: (link: ProjectTicketLink) => void
  pendingPlans: Map<string, string>
}
export type ManagerGoals = ReturnType<typeof createManagerGoals>
export type GoalScope = GoalVisit & { project: ProjectSummary; draft?: GoalDraft }

// Keep the editor connected to its conversation even if a transient session
// refresh unmounts the panel without sending a close event.
export function goalEditor(visit: GoalVisit, project: ProjectSummary, drafts: GoalCopies): GoalScope {
  if (!sameProject(project, drafts.get(project.id)?.project)) drafts.delete(project.id)
  return {
    ...visit, project,
    get draft() { return drafts.get(project.id)?.draft },
    set draft(value: GoalDraft | undefined) {
      if (!visit.current()) return
      if (value && visit.authorized()) drafts.set(project.id, { project, draft: value })
      else drafts.delete(project.id)
    },
  }
}

export function goalFields(draft: GoalDraft) {
  const objective = draft.objective.trim()
  const acceptance = draft.acceptance.trim()
  const ticket_ids = draft.tickets.split(/\r?\n/).map((s) => s.trim()).filter(Boolean)
  if (!objective || !acceptance || [...objective].length > 500 || [...acceptance].length > 1000 ||
      [objective, acceptance].some((s) => /\p{Cc}/u.test(s.replace(/[\n\t]/g, ""))) ||
      (draft.tickets.length && !ticket_ids.length) || !validTickets(ticket_ids)) return
  return { objective, acceptance, ticket_ids }
}

export type GoalHost = Pick<Conversation, "base" | "owner" | "selected" | "connecting" | "capabilities" | "info" | "preferences" | "goalMemory">

// A manager is verified against the manifest. A matching project_id alone
// also describes workers, ordinary conversations and previous managers.
export function createManagerGoals(c: GoalHost & Pick<Conversation, "openWork">, enabled: () => boolean = () => true) {
  const key = computed(() => enabled() ? c.goalMemory() : undefined)
  const entry = signal<GoalScope | undefined>(undefined)
  const opened = signal(false)
  const refresh = signal(0)
  effect(() => {
    const visit = key()
    refresh()
    opened.set(false)
    entry.set(undefined)
    if (!visit || !untracked(visit.authorized)) return
    const { authorized, drafts, pendingPlans } = visit
    const { projectId, created, birth } = untracked(() => c.info()!)
    const base = untracked(c.base), session = untracked(c.selected)
    if (!safeId(projectId) || !created || session === supervisorId) return
    let alive = true
    cleanup(() => { alive = false })
    const current = () => alive && key() === visit
    const api = projectClient(base, () => current() && authorized(), goalCapability)
    void untracked(api.owner).then(() => api.manifest(projectId)).then((project) => {
      if (!current() || !authorized()) return
      if (project.status !== "active" || project.project_manager_session_id !== session ||
          !Number.isFinite(Date.parse(project.created_at))) {
        drafts.delete(projectId)
        return
      }
      entry.set(goalEditor({
        base, session, created, birth, current, authorized, language: () => c.preferences.prefs().locale,
        pendingPlans, openTicket: c.openWork,
      }, project, drafts))
    }).catch(error => {
      if (current() && projectErrorKey(error) === "forbidden") drafts.delete(projectId)
    })
  })
  effect(() => {
    const scope = entry()
    if (!scope || scope.authorized()) return
    scope.draft = undefined
    if (!opened()) entry.set(undefined)
  })
  return {
    entry, opened,
    open() { if (entry()?.current() && entry()?.authorized()) opened.set(true) },
    close(lost: boolean) {
      const refreshAccess = lost && entry()?.authorized()
      opened.set(false)
      if (refreshAccess) refresh.update((v) => v + 1)
    },
  }
}

export async function verifyVisit(scope: GoalVisit, current: () => boolean, managerProject?: string) {
  if (!scope.authorized()) throw Error("forbidden")
  const api = projectClient(scope.base, () => current() && scope.authorized(), goalCapability)
  await api.owner()
  const session = await api.session(scope.session, managerProject ?? null, scope.created).catch((e) => {
    // A changed actor or a project mismatch ends the draft's lifetime.
    if (e instanceof Error && e.message === "invalid") throw Error("forbidden")
    throw e
  })
  // Legacy visits stay valid only while both sides omit the birth token.
  if (!scope.authorized() || session.parent_session_id ||
      scope.birth !== session.root_mode_birth_token) throw Error("forbidden")
  return api
}

async function verify(scope: GoalScope, current: () => boolean) {
  const expected = scope.project
  const api = await verifyVisit(scope, current, scope.personal ? undefined : expected.id)
  const fresh = await api.manifest(expected.id)
  if (!scope.authorized()) throw Error("forbidden")
  if (fresh.status !== "active" || !sameProject(fresh, expected))
    throw Error(scope.personal ? "project-changed" : "forbidden")
  if (!scope.personal && fresh.project_manager_session_id !== scope.session) throw Error("forbidden")
  return api
}

function sameObjective(goal: ProjectGoal, expected: Pick<ProjectGoal, "objective" | "acceptance" | "ticket_ids">) {
  return goal.objective === expected.objective && goal.acceptance === expected.acceptance &&
    goal.ticket_ids.length === expected.ticket_ids.length &&
    goal.ticket_ids.every((id, i) => id === expected.ticket_ids[i])
}

// A server may update dispatch availability without advancing the goal revision.
// Compare the displayed contract, including order, independently of JSON key order.
function planIdentity(source: ProjectGoals) {
  const g = source.goal
  if (!g?.proposed_plan && !g?.planned_tickets) return
  return JSON.stringify([
    source.project_id, source.revision, source.dispatch_enabled, source.activity.paused, source.activity.needs_resume,
    g.id, g.created_at, g.expires_at, g.mode, g.language, g.status, g.objective, g.acceptance, g.planned_tickets,
    g.proposed_plan?.map((item) => [item.title, item.objective, item.acceptance, item.depends_on]),
  ])
}

function deciding(action?: GoalAction): action is { action: "approve_plan" | "reject_plan"; id: string } {
  return action?.action === "approve_plan" || action?.action === "reject_plan"
}

function committed(data: ProjectGoals, action: GoalAction, source: ProjectGoals) {
  const goal = data.goal
  // Renewals can change the schedule. Only explicit approval can change
  // language or delegation, and no existing goal can acquire a new scope.
  if (action.action === "start") return goal?.status === "active" && sameObjective(goal, action) &&
    goal.mode === action.mode && goal.language === action.language
  const prior = source.goal
  if (action.action !== "ack" && (prior || goal)) {
    if (!prior || !goal || goal.id !== prior.id || goal.created_at !== prior.created_at ||
        !sameObjective(goal, prior)) return false
    const consent = action.action === "approve" ? action : prior
    if (goal.mode !== consent.mode || goal.language !== consent.language) return false
  }
  switch (action.action) {
    case "pause_activity": return data.activity.paused
    case "resume_activity": return !data.activity.paused && !data.activity.needs_resume
    case "approve_plan": return goal?.id === action.id && goal.status === "active" &&
      !!goal.planned_tickets && goal.planned_tickets.length === prior?.proposed_plan?.length
    case "reject_plan": return goal?.id === action.id && goal.status === "paused" &&
      !goal.proposed_plan && !goal.planned_tickets
    case "approve":
    case "resume": return goal?.id === action.id && goal.status === "active"
    case "pause": return goal?.id === action.id && goal.status === "paused"
    case "stop": return goal?.id === action.id && goal.status === "stopped"
    case "complete": return goal?.id === action.id && goal.status === "completed"
    case "ack": return confirmedAck(source, data, action.ids)
  }
}

export function createGoalController(scope: GoalScope, replacing?: (before: ProjectGoals, after: ProjectGoals) => void) {
  const project = scope.project.id
  // A report can reopen an earlier project during this visit. Keep only its
  // unconfirmed revision, and never carry the decision to another project.
  const key = JSON.stringify([project, scope.project.created_at, scope.project.project_path])
  const readOnly = (data: ProjectGoals) => scope.pendingPlans.get(key) === data.revision
  const exchange = createGoalExchange<ProjectGoals>({
    base: scope.base, current: scope.current, authorized: scope.authorized, projectId: scope.project.id,
    async authorize(current, edit) {
      if (edit && readOnly(edit.source)) throw Error("conflict")
      const api = await verify(scope, current)
      if (edit && deciding(edit.action)) {
        const { source, action } = edit
        if (action.id !== source.goal?.id || !canDecidePlan(source)) throw Error("conflict")
        const latest = checkedProjectGoals(await api.call<ProjectGoals>(projectGoalsPath(project)), project) as ProjectGoals
        await verify(scope, current)
        if (planIdentity(source) !== planIdentity(latest) || !canDecidePlan(latest)) throw Error("conflict")
      }
      return async (response) => {
        if (!("project_id" in response)) throw Error("receipt")
        const data = response as ProjectGoals
        if (deciding(edit?.action) || data.goal?.proposed_plan || data.goal?.planned_tickets)
          await verify(scope, current)
        return data
      }
    },
    committed, replacing,
    same: (before, after) => planIdentity(before) === planIdentity(after),
    dispatched(source, action) {
      if (!deciding(action)) return
      scope.pendingPlans.set(key, source.revision)
      return () => {
        if (scope.pendingPlans.get(key) === source.revision) scope.pendingPlans.delete(key)
      }
    },
    saved: (action) => { if (action.action === "start") scope.draft = undefined },
    revoke: () => { scope.draft = undefined },
  })
  function openTicket(source: ProjectGoals, id: string, close: () => void) {
    if (exchange.busy() || readOnly(source) || !scope.current() || !scope.authorized() ||
        exchange.view()?.data !== source || !source.goal?.planned_tickets?.includes(id)) return
    const { session, created, birth } = scope
    const { id: projectId, project_path, created_at } = scope.project
    close()
    scope.openTicket({ project: { id: projectId, project_path, created_at }, ticket: id, session, created, birth })
  }
  return { ...exchange, readOnly, openTicket }
}
