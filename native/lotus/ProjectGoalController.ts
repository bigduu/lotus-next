import { cleanup, computed, effect, signal, untracked } from "nsh"
import {
  validTickets,
  type GoalAction,
  type ProjectGoal,
  type ProjectGoals,
} from "../../src/services/project/goalProtocol"
import { projectClient, safeId, supervisorId, type ProjectSummary } from "./ProjectService"
import { confirmedAck, createGoalExchange } from "./ProjectGoalExchange"
import type { Conversation } from "./conversation"

export const goalCapability = "projects.manager_goals.v1"
export type GoalDraft = { objective: string; acceptance: string; tickets: string }
export type GoalVisit = {
  personal?: boolean
  base: string
  session: string
  created: string
  birth?: string
  language: () => string
  current: () => boolean
}
export type ManagerGoals = ReturnType<typeof createManagerGoals>
export type GoalScope = GoalVisit & { project: ProjectSummary; draft?: GoalDraft }

export function goalFields(draft: GoalDraft) {
  const objective = draft.objective.trim()
  const acceptance = draft.acceptance.trim()
  const ticket_ids = draft.tickets.split(/\r?\n/).map((s) => s.trim()).filter(Boolean)
  if (!objective || !acceptance || [...objective].length > 500 || [...acceptance].length > 1000 ||
      [objective, acceptance].some((s) => /\p{Cc}/u.test(s.replace(/[\n\t]/g, ""))) ||
      (draft.tickets.length && !ticket_ids.length) || !validTickets(ticket_ids)) return
  return { objective, acceptance, ticket_ids }
}

// A manager is verified against the manifest. A matching project_id alone
// also describes workers, ordinary conversations and previous managers.
export type GoalHost = Pick<Conversation, "base" | "owner" | "selected" | "connecting" | "capabilities" | "info" | "preferences">
export function goalVisitKey(c: GoalHost) {
  const info = c.info()
  if (!c.owner() || c.connecting() || !c.capabilities().includes(goalCapability) ||
      !info?.created || !Number.isFinite(Date.parse(info.created)) || info.localText ||
      !c.base() || !safeId(c.selected())) return
  return JSON.stringify([c.base(), c.selected(), info.created, info.birth, info.projectId])
}

export function createManagerGoals(c: GoalHost, enabled: () => boolean = () => true) {
  const key = computed(() => enabled() ? goalVisitKey(c) : undefined)
  const entry = signal<GoalScope | undefined>(undefined)
  const opened = signal(false)
  const refresh = signal(0)
  effect(() => {
    const visit = key()
    refresh()
    opened.set(false)
    entry.set(undefined)
    if (!visit) return
    const { projectId, created, birth } = untracked(() => c.info()!)
    const base = untracked(c.base), session = untracked(c.selected)
    if (!safeId(projectId) || !created || session === supervisorId) return
    let alive = true
    cleanup(() => { alive = false })
    const current = () => alive && key() === visit
    const api = projectClient(base, current, goalCapability)
    void api.owner().then(() => api.manifest(projectId)).then((project) => {
      if (current() && project.status === "active" && project.project_manager_session_id === session &&
          Number.isFinite(Date.parse(project.created_at))) {
        entry.set({ base, session, created, birth, project, current, language: () => c.preferences.prefs().locale })
      }
    }).catch(() => {})
  })
  return {
    entry, opened,
    open() { if (entry()?.current()) opened.set(true) },
    close(lost: boolean) {
      opened.set(false)
      if (lost) refresh.update((v) => v + 1)
    },
  }
}

export async function verifyVisit(scope: GoalVisit, current: () => boolean, managerProject?: string) {
  const api = projectClient(scope.base, current, goalCapability)
  await api.owner()
  const session = await api.session(scope.session, managerProject ?? null, scope.created).catch((e) => {
    // A changed actor or a project mismatch ends the draft's lifetime.
    if (e instanceof Error && e.message === "invalid") throw Error("forbidden")
    throw e
  })
  if (session.parent_session_id || (scope.birth && scope.birth !== session.root_mode_birth_token)) throw Error("forbidden")
  return api
}

async function verify(scope: GoalScope, current: () => boolean) {
  const expected = scope.project
  const api = await verifyVisit(scope, current, scope.personal ? undefined : expected.id)
  const fresh = await api.manifest(expected.id)
  if (fresh.status !== "active" || fresh.created_at !== expected.created_at ||
      fresh.project_path !== expected.project_path || (!scope.personal && fresh.project_manager_session_id !== scope.session))
    throw Error("forbidden")
}

function sameObjective(goal: ProjectGoal, expected: Pick<ProjectGoal, "objective" | "acceptance" | "ticket_ids">) {
  return goal.objective === expected.objective && goal.acceptance === expected.acceptance &&
    goal.ticket_ids.length === expected.ticket_ids.length &&
    goal.ticket_ids.every((id, i) => id === expected.ticket_ids[i])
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
    case "approve":
    case "resume": return goal?.id === action.id && goal.status === "active"
    case "pause": return goal?.id === action.id && goal.status === "paused"
    case "stop": return goal?.id === action.id && goal.status === "stopped"
    case "complete": return goal?.id === action.id && goal.status === "completed"
    case "ack": return confirmedAck(source, data, action.ids)
  }
}

export function createGoalController(scope: GoalScope, replacing?: (before: ProjectGoals, after: ProjectGoals) => void) {
  return createGoalExchange<ProjectGoals>({
    base: scope.base, current: scope.current, projectId: scope.project.id,
    async authorize(current) {
      await verify(scope, current)
      return (response) => {
        if (!("project_id" in response)) throw Error("receipt")
        return response as ProjectGoals
      }
    },
    committed, replacing,
    saved: (action) => { if (action.action === "start") scope.draft = undefined },
    revoke: () => { scope.draft = undefined },
  })
}
