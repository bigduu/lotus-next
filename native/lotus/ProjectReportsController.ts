import { batch, cleanup, computed, effect, lifecycle, signal, untracked, windowSize } from "nsh"
import { text } from "./preferences"
import { projectGoalsPath, type ProjectReports } from "../../src/services/project/goalProtocol"
import { verifyVisit, type GoalHost, type GoalVisit } from "./ProjectGoalController"
import { sameProject, type GoalCopies } from "./ProjectGoalMemory"
import { confirmedAck, createGoalExchange } from "./ProjectGoalExchange"
import type { Conversation } from "./conversation"
import { supervisorId, type ProjectSummary } from "./ProjectService"
import { sendRequest } from "./Transport"

// Only the text fields survive closing this dialog. Access, delegation and
// confirmation are always established again by the current project view.
export type ReportVisit = GoalVisit & {
  drafts: GoalCopies
}
export type ReportInbox = ProjectReports & { projects: Map<string, ProjectSummary> }

// Leave the count on the chat title when there is no separate report button.
export const showReportButton = (split: boolean) => !split && windowSize().width >= 1160
export const reportTitle = (count: number | undefined) => text("goals_reports") + (count
  ? " · " + text("followups_unread").replace("{{count}}", String(count)) : "")

export function createPersonalReports(chat: GoalHost & Pick<Conversation, "panel" | "openProjects">) {
  const key = computed(() => chat.selected() === supervisorId && !chat.info()?.projectId && !chat.panel()
    ? chat.goalMemory() : undefined)
  const entry = signal<ReportVisit | undefined>(undefined)
  const opened = signal(false)
  const unread = signal<number | undefined>(undefined)
  function clear(lost = true) {
    if (lost) untracked(entry)?.drafts.clear()
    batch(() => {
      entry.set(undefined)
      opened.set(false)
      unread.set(undefined)
    })
  }
  effect(() => {
    const visit = key()
    clear(false)
    if (!visit || !untracked(visit.authorized)) return
    let alive = true
    cleanup(() => { alive = false })
    const { created, birth } = untracked(() => chat.info()!)
    const base = untracked(chat.base)
    entry.set({
      base, session: supervisorId, created: created!, birth, personal: true,
      language: () => chat.preferences.prefs().locale,
      current: () => alive && key() === visit,
      authorized: visit.authorized, pendingPlans: visit.pendingPlans, drafts: visit.drafts,
      openTicket: (link) => chat.openProjects("work", link),
    })
  })
  effect(() => {
    const visit = entry()
    if (!visit) return
    if (!visit.authorized()) {
      visit.drafts.clear()
      unread.set(undefined)
      if (!opened()) clear()
      return
    }
    if (opened() || lifecycle() === "background") return
    const abort = new AbortController()
    const visible = () => !abort.signal.aborted && visit.current() && visit.authorized()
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
    open() { if (entry()?.current() && entry()?.authorized()) opened.set(true) },
    close(lost: boolean) { if (lost) clear(); else opened.set(false) },
  }
}

export function createInbox(scope: ReportVisit, replacing: (before: ReportInbox, after: ReportInbox) => void) {
  return createGoalExchange<ReportInbox>({
    base: scope.base, projectId: null, current: scope.current, authorized: scope.authorized,
    async authorize(current, edit) {
      if (!scope.personal || scope.session !== supervisorId) throw Error("forbidden")
      const api = await verifyVisit(scope, current)
      const projects = new Map((await api.verifiedProjects())
        .filter((p) => p.status === "active" && Number.isFinite(Date.parse(p.created_at)))
        .map((p) => [p.id, p]))
      // Even if reading reports subsequently fails, a verified project
      // removal or replacement already ended the old workspace's lifetime.
      if (current()) {
        for (const [id, entry] of scope.drafts) {
          if (!sameProject(entry.project, projects.get(id))) scope.drafts.delete(id)
        }
      }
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
    revoke: () => scope.drafts.clear(),
    replacing,
  })
}
