import { createEffect, createMemo, createSignal, type Accessor } from "solid-js"
import { apiClient, getBackendStorageScope } from "@services/api"
import type { ProjectManifest } from "@services/project/types"

export type GoalDraft = { objective: string; acceptance: string; tickets: string }
export type ReportLauncher = { open: (button: HTMLElement) => void; readonly unread?: number }
export type GoalPanel = {
  projectId: string | null
  project: (id: string) => ProjectManifest | undefined
  drafts: Map<string, GoalDraft>
  opener: HTMLElement
  current: () => boolean
  close: () => void
  openTicket?: (projectId: string, ticketId: string, opener: HTMLElement) => void
}

// undefined has no entry. null is reserved for the default Personal Bot.
export function createGoalLauncher(scope: Accessor<string | null | undefined>, session: Accessor<unknown>,
  projects: Accessor<Record<string, ProjectManifest>>, openTicket?: GoalPanel["openTicket"]) {
  const drafts = new Map<string, GoalDraft>()
  const project = (id: string) => {
    const value = projects()[id]
    return value?.id === id && value.status === "active" ? value : undefined
  }
  const projectId = createMemo(() => {
    const id = scope()
    return id === null || (id && project(id)) ? id : undefined
  })
  const [opened, setOpened] = createSignal<GoalPanel>()
  const access = createMemo(() => {
    const id = projectId()
    if (id === undefined) return
    const backend = getBackendStorageScope()
    const visit = session()
    return { id, backend, visit }
  })
  const panel = () => opened()?.current() ? opened() : undefined
  const [count, setCount] = createSignal<{ scope: NonNullable<ReturnType<typeof access>>; unread: number }>()
  const entry = createMemo(() => {
    const key = access()
    if (!key) return
    const current = () => key === access() && getBackendStorageScope() === key.backend
    return {
      id: key.id,
      get unread() { return count()?.scope === key ? count()?.unread : undefined },
      open(opener: HTMLElement) {
        if (!current() || panel()) return
        const value: GoalPanel = {
          projectId: key.id, opener, drafts, project, openTicket,
          current: () => current() && opened() === value,
          close: () => { if (opened() === value) setOpened(undefined) },
        }
        setOpened(value)
      },
    }
  })

  // Only a visible Personal Bot may poll, and only a number leaves this scope.
  // Closing a report or a linked project rechecks unread counts immediately.
  createEffect(() => access()?.id === null && !panel() ? access() : undefined, key => {
    if (!key) return
    let pending: AbortController | undefined
    function stop() {
      pending?.abort()
      pending = undefined
    }
    async function refresh() {
      if (document.hidden) return stop()
      if (!key || pending || key.backend !== getBackendStorageScope()) return
      const request = pending = new AbortController()
      try {
        const result = await apiClient.getOnce<{ unread: number }>("personal/project-reports/status",
          { signal: request.signal, cache: "no-store", redirect: "error" })
        if (pending === request && key === access() && key.backend === getBackendStorageScope()) {
          const unread = result?.unread
          setCount(Number.isSafeInteger(unread) && unread >= 0 ? { scope: key, unread } : undefined)
        }
      } catch {
        if (pending === request) setCount(undefined)
      } finally {
        if (pending === request) pending = undefined
      }
    }
    void refresh()
    const timer = window.setInterval(refresh, 25_000)
    document.addEventListener("visibilitychange", refresh)
    return () => {
      stop()
      window.clearInterval(timer)
      document.removeEventListener("visibilitychange", refresh)
    }
  })
  return {
    panel,
    reports: () => entry()?.id === null ? entry() : undefined,
    forProject: (id: string) => entry()?.id === id ? entry()?.open : undefined,
  }
}
