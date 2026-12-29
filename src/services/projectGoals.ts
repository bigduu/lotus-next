import { apiClient } from "./api"

const statuses = ["proposed", "active", "paused", "blocked", "review", "completed", "stopped", "expired", "failed"] as const
const reasons = ["busy", "budget", "model", "source", "permission", "stale", "capacity", "cooldown", "owner", "changes"] as const
const kinds = ["progress", "blocked", "review", "completed", "dispatched", "stopped"] as const

export type GoalMode = "observe" | "manage"
export type GoalEvidence = {
  ticket_count: number
  accepted_count: number
  worker_count: number
  pending: boolean
  needs_attention: boolean
  observed_at: string
}
export type ProjectGoal = {
  id: string
  objective: string
  acceptance: string
  ticket_ids: string[]
  mode: GoalMode
  language: string
  status: typeof statuses[number]
  created_at: string
  expires_at: string | null
  last_check_at: string | null
  next_check_at: string | null
  progress: string | null
  evidence?: GoalEvidence | null
  steps?: Array<{ text: string; status: "todo" | "doing" | "done" }>
  blocker: string | null
  next_reason: string | null
  reason: typeof reasons[number] | null
}
export type ProjectReport = {
  id: string
  project_id: string
  goal_id: string
  kind: typeof kinds[number]
  origin?: "manager" | "host"
  evidence?: GoalEvidence | null
  text: string
  created_at: string
  read: boolean
}
export type ProjectReports = { revision: string; reports: ProjectReport[] }
export type ProjectGoals = ProjectReports & {
  project_id: string
  dispatch_enabled?: boolean
  activity: { paused: boolean; needs_resume: boolean; scan_enabled: boolean }
  goal: ProjectGoal | null
}
export type GoalAction =
  | ({ action: "start" } & Pick<ProjectGoal, "objective" | "acceptance" | "ticket_ids" | "mode" | "language">)
  | { action: "approve"; id: string; mode: GoalMode; language: string }
  | { action: "pause" | "resume" | "complete" | "stop"; id: string }
  | { action: "pause_activity" | "resume_activity" }
  | { action: "ack"; ids: string[] }

// A partial response must never look like an empty project with permission to start.
const string = (v: unknown): v is string => typeof v === "string"
const id = (v: unknown) => string(v) && !!v.trim()
const date = (v: unknown) => string(v) && Number.isFinite(Date.parse(v))
const validEvidence = (v: GoalEvidence | null | undefined) => v == null || (
  [v.ticket_count, v.accepted_count, v.worker_count].every(n => Number.isSafeInteger(n) && n >= 0)
  && v.accepted_count <= v.ticket_count && typeof v.pending === "boolean"
  && typeof v.needs_attention === "boolean" && date(v.observed_at)
)
const distinct = (values: string[]) => new Set(values).size === values.length
const bytes = new TextEncoder()
export const validTickets = (tickets: string[]) => Array.isArray(tickets) && tickets.length <= 12
  && distinct(tickets) && tickets.every(value => string(value) && value.length && value.trim() === value
    && bytes.encode(value).length <= 256 && !/\p{Cc}/u.test(value))

function checked(data: ProjectReports, projectId: string | null): ProjectGoals | ProjectReports {
  if (!id(data?.revision) || !Array.isArray(data.reports) || !data.reports.every(report =>
    id(report?.id) && id(report.project_id) && id(report.goal_id)
    && (projectId === null || report.project_id === projectId) && kinds.includes(report.kind)
    && (report.origin === undefined || report.origin === "manager" || report.origin === "host")
    && validEvidence(report.evidence)
    && string(report.text) && date(report.created_at) && typeof report.read === "boolean")
    || !distinct(data.reports.map(r => r.id))) throw new Error("Invalid project reports")
  if (projectId === null) return { revision: data.revision, reports: data.reports }
  const snapshot = data as ProjectGoals
  const { activity, goal } = snapshot
  if (snapshot.project_id !== projectId || !activity
    || (snapshot.dispatch_enabled !== undefined && typeof snapshot.dispatch_enabled !== "boolean")
    || ![activity.paused, activity.needs_resume, activity.scan_enabled].every(flag => typeof flag === "boolean")
    || (goal !== null && (!id(goal?.id) || !id(goal.objective) || !id(goal.acceptance) || !validTickets(goal.ticket_ids)
      || !["observe", "manage"].includes(goal.mode) || !string(goal.language) || !statuses.includes(goal.status)
      || !date(goal.created_at) || ![goal.expires_at, goal.last_check_at, goal.next_check_at].every(v => v === null || date(v))
      || ![goal.progress, goal.blocker, goal.next_reason].every(v => v === null || string(v))
      || !validEvidence(goal.evidence)
      || (goal.steps !== undefined && (!Array.isArray(goal.steps) || goal.steps.length > 6
        || !goal.steps.every(step => id(step?.text) && ["todo", "doing", "done"].includes(step.status))))
      || (goal.reason !== null && !reasons.includes(goal.reason))))) throw new Error("Invalid project goal")
  return snapshot
}

// null is the owner-only Personal Bot inbox. It accepts acknowledgements only.
function path(projectId: string | null) {
  if (projectId === null) return "personal/project-reports"
  if (!id(projectId) || projectId === "." || projectId === "..") throw new Error("Missing project")
  return "projects/" + encodeURIComponent(projectId) + "/goals"
}
const once = (signal: AbortSignal): RequestInit => ({ signal, cache: "no-store", redirect: "error" })

export const projectGoalsApi = {
  async load(projectId: string | null, signal: AbortSignal) {
    return checked(await apiClient.getOnce<ProjectReports>(path(projectId), once(signal)), projectId)
  },
  async apply(projectId: string | null, action: GoalAction, revision: string, signal: AbortSignal) {
    if (projectId === null && action.action !== "ack") throw new Error("Missing project")
    return checked(await apiClient.postOnce<ProjectReports>(path(projectId) + "/actions",
      { ...action, expected_revision: revision }, once(signal)), projectId)
  },
}
