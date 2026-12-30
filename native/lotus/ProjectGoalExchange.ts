import { batch, cleanup, effect, lifecycle, signal, untracked } from "nsh"
import {
  checkedProjectGoals, projectGoalsPath, type GoalAction, type ProjectReports,
} from "../../src/services/project/goalProtocol"
import { BambooResponseError } from "./BambooSession"
import type { LabelKey } from "./preferences"
import { sendRequest } from "./Transport"

export function confirmedAck(before: ProjectReports, after: ProjectReports, ids: string[]) {
  return ids.every((id) => {
    const original = before.reports.find((r) => r.id === id)
    return original && !original.read && after.reports.some((r) =>
      r.id === id && r.read && r.project_id === original.project_id && r.goal_id === original.goal_id)
  })
}

type Authority<T extends ProjectReports> = {
  base: string
  current: () => boolean
  authorized: () => boolean
  projectId: string | null
  // Project membership and visibility are checked before the request. Bind
  // that lookup to this response only, even if another read supersedes it.
  authorize: (current: () => boolean, edit?: { source: T; action: GoalAction }) =>
    Promise<(response: ProjectReports) => T | Promise<T>>
  committed: (result: T, action: GoalAction, source: T) => boolean
  dispatched?: (source: T, action: GoalAction) => (() => void) | undefined
  revoke?: () => void
  saved?: (action: GoalAction) => void
  same?: (before: T, after: T) => boolean
  replacing?: (before: T, after: T) => void
}

// A read may be superseded by an explicit action. Writes are single flight,
// never follow redirects, and never repeat after a lost acknowledgement.
export function createGoalExchange<T extends ProjectReports>(scope: Authority<T>) {
  const view = signal<{ key: number; data: T } | undefined>(undefined)
  const writing = signal(false), loading = signal(false)
  const notice = signal<LabelKey | undefined>(undefined)
  const denied = () => notice() === "goals_denied"
  const busy = () => writing() || loading()
  let pending: AbortController | undefined
  let alive = true, serial = 0
  function publish(data?: T) {
    view.set(data && { key: ++serial, data })
  }
  // An authenticated owner may lose one project without losing the inbox.
  let projectChanged = false
  function deny(onlyThisProject = false) {
    projectChanged = onlyThisProject
    pending?.abort()
    pending = undefined
    scope.revoke?.()
    batch(() => {
      publish()
      writing.set(false)
      loading.set(false)
      notice.set("goals_denied")
    })
  }
  effect(() => {
    if (!scope.authorized()) untracked(deny)
  })

  async function exchange(edit?: { source: T; action: GoalAction }, background = false, message?: LabelKey) {
    if (!alive || !scope.current() || busy() || denied()) return
    if (!scope.authorized()) return deny()
    if (edit && (view()?.data !== edit.source || (scope.projectId === null && edit.action.action !== "ack"))) return
    if (edit?.action.action === "ack") {
      const ids = edit.action.ids
      if (!ids.length || new Set(ids).size !== ids.length ||
          ids.some((id) => !edit.source.reports.some((r) => r.id === id && !r.read))) return
    }
    if (background && (!view() || pending || lifecycle() === "background")) return
    pending?.abort()
    const request = pending = new AbortController()
    const current = () => alive && scope.current() && scope.authorized() && pending === request
    if (edit) writing.set(true)
    else if (!background) loading.set(true)
    let recover: LabelKey | undefined
    let sent = false
    let settle: (() => void) | undefined
    try {
      const authorized = await scope.authorize(current, edit)
      if (!current()) return
      const path = projectGoalsPath(scope.projectId)
      const init: RequestInit = {
        cache: "no-store",
        signal: AbortSignal.any([request.signal, AbortSignal.timeout(15000)]),
      }
      if (edit) {
        init.method = "POST"
        init.headers = { "Content-Type": "application/json" }
        init.body = JSON.stringify({ ...edit.action, expected_revision: edit.source.revision })
        // The view can disappear while waiting for the receipt. Keep the
        // decision pending until a matching result or an explicit refusal.
        settle = scope.dispatched?.(edit.source, edit.action)
        sent = true
      }
      const response = await sendRequest(scope.base + "/api/v1/" + path + (edit ? "/actions" : ""), init)
      if (!current()) return
      if (edit && ([400, 409, 412].includes(response.status) ||
          (response.status === 403 && scope.projectId !== null && edit.action.action !== "ack"))) {
        settle?.()
        publish()
        recover = response.status === 400 ? "goals_invalid" :
          response.status === 403 ? "goals_rejected" : "followups_conflict"
        return
      }
      if ([401, 403, 404].includes(response.status)) throw Error("forbidden")
      if (!response.ok) throw Error("unavailable")
      const value = await response.json()
      if (!current()) return
      const data = await authorized(checkedProjectGoals(value, scope.projectId))
      if (!current()) return
      const prior = view()?.data
      if (background && prior?.revision === data.revision && (!scope.same || scope.same(prior, data))) return
      if (edit && (data.revision === edit.source.revision || !scope.committed(data, edit.action, edit.source))) throw Error("receipt")
      settle?.()
      if (edit) scope.saved?.(edit.action)
      if (prior) scope.replacing?.(prior, data)
      batch(() => {
        publish(data)
        notice.set(edit ? "followups_updated" : message)
      })
    } catch (e) {
      if (!current()) return
      if (e instanceof Error && e.message === "project-changed") return deny(true)
      if ((e instanceof Error && e.message === "forbidden") ||
          (e instanceof BambooResponseError && [401, 403].includes(e.status))) return deny()
      publish()
      if (edit && !sent && e instanceof Error && e.message === "conflict") {
        recover = "followups_conflict"
      } else {
        notice.set(sent ? "followups_uncertain" : "goals_unavailable")
      }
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
    visitLost: () => denied() && !projectChanged,
    reload: () => void exchange(),
    apply: (source: T, action: GoalAction) => void exchange({ source, action }),
  }
}
