import { batch, cleanup, computed, effect, lifecycle, signal, untracked } from "nsh"
import { projectGoalsPath, type ProjectReports } from "../../src/services/project/goalProtocol"
import { goalVisitKey, verifyVisit, type GoalHost, type GoalVisit } from "./ProjectGoalController"
import { confirmedAck, createGoalExchange } from "./ProjectGoalExchange"
import type { Conversation } from "./conversation"
import { supervisorId, type ProjectSummary } from "./ProjectService"
import { sameAuthorization, sendRequest } from "./Transport"

export type ReportInbox = ProjectReports & { projects: Map<string, ProjectSummary> }

export function createPersonalReports(chat: GoalHost & Pick<Conversation, "panel" | "openProjects">) {
  const key = computed(() => chat.selected() === supervisorId && !chat.info()?.projectId && !chat.panel()
    ? goalVisitKey(chat) : undefined)
  const entry = signal<GoalVisit | undefined>(undefined)
  const opened = signal(false)
  const unread = signal<number | undefined>(undefined)
  function clear() {
    batch(() => {
      entry.set(undefined)
      opened.set(false)
      unread.set(undefined)
    })
  }
  effect(() => {
    const visit = key()
    clear()
    if (!visit) return
    let alive = true
    cleanup(() => { alive = false })
    const { created, birth } = untracked(() => chat.info()!)
    const base = untracked(chat.base)
    entry.set({
      base, session: supervisorId, created: created!, birth, personal: true,
      language: () => chat.preferences.prefs().locale,
      current: () => alive && key() === visit,
      authorized: sameAuthorization(base), pendingPlans: new Map(),
      openTicket: (link) => chat.openProjects("work", link),
    })
  })
  effect(() => {
    const visit = entry()
    if (!visit || opened() || lifecycle() === "background") return
    const abort = new AbortController()
    const visible = () => !abort.signal.aborted && visit.current()
    let pending = false
    const read = async () => {
      if (!visible() || pending) return
      pending = true
      try {
        const response = await sendRequest(visit.base + "/api/v1/" + projectGoalsPath(null) + "/status", {
          cache: "no-store", signal: AbortSignal.any([abort.signal, AbortSignal.timeout(10000)]),
        })
        if (!visible()) return
        if ([401, 403, 404].includes(response.status)) return clear()
        if (!response.ok) throw Error("unavailable")
        const value = (await response.json())?.unread
        if (visible()) unread.set(Number.isSafeInteger(value) && value >= 0 ? value : undefined)
      } catch {
        if (visible()) unread.set(undefined)
      } finally {
        pending = false
      }
    }
    untracked(() => void read())
    const interval = setInterval(() => void read(), 25000)
    cleanup(() => {
      abort.abort()
      clearInterval(interval)
    })
  })
  return {
    entry, opened, unread,
    open() { if (entry()?.current()) opened.set(true) },
    close(lost: boolean) { if (lost) clear(); else opened.set(false) },
  }
}

export function sameProject(a?: ProjectSummary, b?: ProjectSummary) {
  return !!a && !!b && a.id === b.id && a.created_at === b.created_at && a.project_path === b.project_path
}

export function createInbox(scope: GoalVisit, replacing: (before: ReportInbox, after: ReportInbox) => void) {
  return createGoalExchange<ReportInbox>({
    base: scope.base, projectId: null, current: scope.current,
    async authorize(current, edit) {
      if (!scope.personal || scope.session !== supervisorId) throw Error("forbidden")
      const api = await verifyVisit(scope, current)
      const projects = new Map((await api.verifiedProjects())
        .filter((p) => p.status === "active" && Number.isFinite(Date.parse(p.created_at)))
        .map((p) => [p.id, p]))
      if (edit) {
        const action = edit.action
        if (action.action !== "ack") throw Error("invalid")
        for (const id of action.ids) {
          const report = edit.source.reports.find((r) => r.id === id)
          if (!report || report.read ||
              !sameProject(projects.get(report.project_id), edit.source.projects.get(report.project_id)))
            throw Error("forbidden")
        }
      }
      return ({ revision, reports }) => ({
        revision, projects, reports: reports.filter((r) => projects.has(r.project_id)),
      })
    },
    same(before, after) {
      return before.projects.size === after.projects.size && [...before.projects].every(([id, project]) => {
        const current = after.projects.get(id)
        return sameProject(project, current) && project.name === current?.name
      })
    },
    committed(data, action, source) {
      return action.action === "ack" && confirmedAck(source, data, action.ids)
    },
    replacing,
  })
}
