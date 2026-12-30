import { batch, cleanup, computed, effect, lifecycle, signal, untracked } from "nsh"
import {
  checkedProjectGoals,
  projectGoalsPath,
  validTickets,
  type GoalAction,
  type ProjectGoal,
  type ProjectGoals,
} from "../../src/services/project/goalProtocol"
import { projectClient, safeId, supervisorId, type ProjectSummary } from "./ProjectService"
import { BambooResponseError } from "./BambooSession"
import type { Conversation } from "./conversation"
import type { LabelKey } from "./preferences"
import { sendRequest } from "./Transport"

export const goalCapability = "projects.manager_goals.v1"
export type GoalDraft = { objective: string; acceptance: string; tickets: string }
export type GoalVisit = {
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
type Host = Pick<Conversation, "base" | "owner" | "selected" | "connecting" | "capabilities" | "info" | "preferences">
export function goalVisitKey(c: Host) {
  const info = c.info()
  if (!c.owner() || c.connecting() || !c.capabilities().includes(goalCapability) ||
      !info?.created || !Number.isFinite(Date.parse(info.created)) || info.localText ||
      !c.base() || !safeId(c.selected())) return
  return JSON.stringify([c.base(), c.selected(), info.created, info.birth, info.projectId])
}

export function createManagerGoals(c: Host, enabled: () => boolean = () => true) {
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

async function verify(scope: GoalScope, current: () => boolean) {
  const api = projectClient(scope.base, current, goalCapability)
  const expected = scope.project
  await api.owner()
  const session = await api.session(scope.session, expected.id, scope.created).catch((e) => {
    // A changed actor or a project mismatch ends the draft's lifetime.
    if (e instanceof Error && e.message === "invalid") throw Error("forbidden")
    throw e
  })
  if (session.parent_session_id || (scope.birth && scope.birth !== session.root_mode_birth_token)) throw Error("forbidden")
  const fresh = await api.manifest(expected.id)
  if (fresh.status !== "active" || fresh.created_at !== expected.created_at ||
      fresh.project_path !== expected.project_path || fresh.project_manager_session_id !== scope.session)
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
    case "ack": return action.ids.every((id) => data.reports.some((r) => r.id === id && r.read))
  }
}

// A read may be superseded by an explicit action. Writes are single flight,
// never follow redirects, and never repeat after a lost acknowledgement.
export function createGoalController(scope: GoalScope) {
  const view = signal<{ key: number; data: ProjectGoals } | undefined>(undefined)
  const writing = signal(false), loading = signal(false)
  const notice = signal<LabelKey | undefined>(undefined)
  const denied = () => notice() === "goals_denied"
  const busy = () => writing() || loading()
  let pending: AbortController | undefined
  let alive = true, serial = 0
  function publish(data?: ProjectGoals) {
    view.set(data && { key: ++serial, data })
  }

  async function exchange(edit?: { source: ProjectGoals; action: GoalAction }, background = false, message?: LabelKey) {
    if (!alive || !scope.current() || busy() || denied()) return
    if (edit && view()?.data !== edit.source) return
    if (background && (!view() || pending || lifecycle() === "background")) return
    pending?.abort()
    const request = pending = new AbortController()
    const current = () => alive && scope.current() && pending === request
    if (edit) writing.set(true)
    else if (!background) loading.set(true)
    let recover: LabelKey | undefined
    let sent = false
    try {
      await verify(scope, current)
      if (!current()) return
      const path = projectGoalsPath(scope.project.id)
      const init: RequestInit = {
        cache: "no-store",
        signal: AbortSignal.any([request.signal, AbortSignal.timeout(15000)]),
      }
      if (edit) {
        init.method = "POST"
        init.headers = { "Content-Type": "application/json" }
        init.body = JSON.stringify({ ...edit.action, expected_revision: edit.source.revision })
        sent = true
      }
      const response = await sendRequest(scope.base + "/api/v1/" + path + (edit ? "/actions" : ""), init)
      if (!current()) return
      if (edit && [400, 403, 409, 412].includes(response.status)) {
        publish()
        recover = response.status === 400 ? "goals_invalid" :
          response.status === 403 ? "goals_rejected" : "followups_conflict"
        return
      }
      if ([401, 403, 404].includes(response.status)) throw Error("forbidden")
      if (!response.ok) throw Error("unavailable")
      const data = checkedProjectGoals(await response.json(), scope.project.id)
      if (!current() || (background && view()?.data.revision === data.revision)) return
      if (!("project_id" in data) || (edit &&
          (data.revision === edit.source.revision || !committed(data, edit.action, edit.source)))) throw Error("receipt")
      if (edit?.action.action === "start") scope.draft = undefined
      batch(() => {
        publish(data)
        notice.set(edit ? "followups_updated" : message)
      })
    } catch (e) {
      if (!current()) return
      publish()
      if ((e instanceof Error && e.message === "forbidden") ||
          (e instanceof BambooResponseError && [401, 403].includes(e.status))) {
        scope.draft = undefined
        notice.set("goals_denied")
      } else notice.set(sent ? "followups_uncertain" : "goals_unavailable")
    } finally {
      if (current()) {
        pending = undefined
        writing.set(false)
        loading.set(false)
        if (recover) void exchange(undefined, false, recover)
      }
    }
  }
  untracked(() => void exchange())
  let suspended = false
  effect(() => {
    const hidden = lifecycle() === "background"
    untracked(() => {
      if (hidden && !busy()) {
        pending?.abort()
        pending = undefined
      }
      if (!hidden && suspended) void exchange(undefined, true)
      suspended = hidden
    })
  })
  const timer = setInterval(() => void exchange(undefined, true), 25000)
  cleanup(() => {
    alive = false
    pending?.abort()
    clearInterval(timer)
  })
  return {
    view, busy, loading, writing, notice, denied,
    reload: () => void exchange(),
    apply: (source: ProjectGoals, action: GoalAction) => void exchange({ source, action }),
  }
}
