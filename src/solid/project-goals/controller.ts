import { createSignal, onSettled } from "solid-js"
import { getBackendStorageScope, isApiError } from "@services/api"
import { canDecidePlan, projectGoalsApi, type GoalAction, type ProjectGoals, type ProjectReports } from "@services/projectGoals"
import type { GoalDraft, GoalPanel } from "./launcher"

type Snapshot = ProjectReports | ProjectGoals
type Notice = "followups_conflict" | "goals_rejected"
type Problem = Notice | "goals_invalid" | "goals_denied" | "goals_unavailable" | "followups_uncertain"

// Bind the open view, each request, and drafts to the same workspace as Bamboo.
export function goalScope(panel: GoalPanel, projectId: string | null) {
  const project = projectId === null ? undefined : panel.project(projectId)
  if (projectId !== null && !project) return
  return JSON.stringify([getBackendStorageScope(), projectId, project?.created_at, project?.project_path])
}

export function createGoalController(panel: GoalPanel, projectId: string | null, scope: string) {
  const [snapshot, render] = createSignal<Snapshot>()
  const [error, setError] = createSignal<Problem>()
  const [loading, setLoading] = createSignal(false)
  const [writing, setWriting] = createSignal(false)
  const [saved, setSaved] = createSignal(false)
  let read: AbortController | undefined
  let write: AbortController | undefined
  let alive = true
  // Changes to the Solid tree are batched. Invalidate the old form and
  // revision synchronously, including two clicks within a single batch.
  let displayed: Snapshot | undefined
  const current = () => alive && panel.current() && goalScope(panel, projectId) === scope
  function display(value?: Snapshot) {
    displayed = value
    render(value)
  }
  function revoke() {
    display()
    panel.drafts.delete(scope)
    setError("goals_denied")
  }
  function cancelRead() {
    read?.abort()
    read = undefined
    setLoading(false)
  }
  async function load(notice?: Notice, background = false) {
    if (!current() || write || read || (background && (!displayed || document.hidden))) return
    const request = read = new AbortController()
    if (!background) {
      setError(undefined)
      setSaved(false)
      setLoading(true)
    }
    try {
      const data = await projectGoalsApi.load(projectId, request.signal)
      if (!current() || read !== request) return
      if (background && displayed?.revision === data.revision) return
      display(data)
      setSaved(false)
      setError(notice)
    } catch (failure) {
      if (!current() || read !== request) return
      if (isApiError(failure) && [401, 403, 404].includes(failure.status)) revoke()
      else {
        display()
        setError("goals_unavailable")
      }
    } finally {
      if (read === request) {
        read = undefined
        setLoading(false)
      }
    }
  }
  async function apply(source: Snapshot, action: GoalAction) {
    if (!current() || write || loading() || source !== displayed) return
    if (action.action === "approve_plan" || action.action === "reject_plan") {
      if (!("project_id" in source) || action.id !== source.goal?.id || !canDecidePlan(source)) {
        void load("followups_conflict")
        return
      }
    }
    cancelRead()
    const request = write = new AbortController()
    setWriting(true)
    setSaved(false)
    setError(undefined)
    let recover: Notice | undefined
    try {
      const data = await projectGoalsApi.apply(projectId, action, source.revision, request.signal)
      if (!current() || write !== request) return
      if (action.action === "start") panel.drafts.delete(scope)
      display(data)
      setSaved(true)
    } catch (failure) {
      if (!current() || write !== request) return
      const code = isApiError(failure) ? failure.status : undefined
      if (code === 400) return setError("goals_invalid")
      display()
      if (code === 403 || code === 409) recover = code === 403 ? "goals_rejected" : "followups_conflict"
      else if (code === 401 || code === 404) revoke()
      else setError("followups_uncertain")
    } finally {
      if (write === request) {
        write = undefined
        setWriting(false)
        // Recheck read access once. Never replay a write, including a denial.
        if (recover) void load(recover)
      }
    }
  }
  onSettled(() => {
    void load()
    const refresh = () => { void load(undefined, true) }
    const timer = window.setInterval(refresh, 25_000)
    document.addEventListener("visibilitychange", refresh)
    return () => {
      alive = false
      cancelRead()
      write?.abort()
      write = undefined
      window.clearInterval(timer)
      document.removeEventListener("visibilitychange", refresh)
    }
  })
  return {
    snapshot, error, loading, writing, saved, busy: () => loading() || writing(),
    refresh: () => void load(), apply,
    openTicket(source: ProjectGoals, id: string) {
      if (!current() || write || loading() || displayed !== source || source.project_id !== projectId
        || !source.goal?.planned_tickets?.includes(id) || !panel.openTicket) return
      panel.close()
      panel.openTicket(projectId, id, panel.opener)
    },
    draft: () => current() ? panel.drafts.get(scope) : undefined,
    saveDraft: (draft: GoalDraft) => { if (current()) panel.drafts.set(scope, draft) },
  }
}
export type GoalController = ReturnType<typeof createGoalController>
