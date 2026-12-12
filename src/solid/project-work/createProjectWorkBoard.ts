import { createEffect, createMemo, createSignal, onSettled, type Accessor } from "solid-js"
import { getErrorMessage, isApiError } from "@services/api"
import { ticketClient } from "@services/tickets/client"
import { projectBoardClient, ProjectBoardPlanningUnavailable, type ProjectBoardPage, type ProjectBoardPlanningQuery } from "@services/tickets/projectBoard"
import type { SprintFilter } from "@services/tickets/sprints"
import { createUiText } from "../shell/uiText"

export function createProjectWorkBoard(
  projectId: Accessor<string>, includeCancelled: Accessor<boolean>,
  filter: Accessor<SprintFilter | null>, owner: Accessor<boolean>,
  canRefresh: (displayed: ProjectBoardPage) => boolean,
  planning: Accessor<ProjectBoardPlanningQuery | undefined>,
) {
  const text = createUiText()
  const [revision, setRevision] = createSignal(0)
  const [page, setPage] = createSignal<ProjectBoardPage | null>(null)
  const [error, setError] = createSignal<string | null>(null)
  const [busy, setBusy] = createSignal(false)
  // A Project manifest refresh (for example, a PM binding) does not change board access.
  const access = createMemo(() => ({ projectId: projectId(), owner: owner() }), {
    equals: (previous, next) => previous?.projectId === next.projectId && previous?.owner === next.owner,
  })
  const [planningSupport, setPlanningSupport] = createSignal<{ access: ReturnType<typeof access>; supported: boolean }>()
  const supportsPlanning = () => {
    const known = planningSupport()
    return known?.access === access() ? known.supported : null
  }
  const confirmedPlanning = createMemo(() => supportsPlanning() === true ? planning() : undefined)
  const scope = createMemo(() => ({
    ...access(), access: access(), cancelled: includeCancelled(), filter: filter(), planning: confirmedPlanning(), revision: revision(),
  }))
  let active: { scope: ReturnType<typeof scope>; controller: AbortController; paging: boolean; checking: boolean } | undefined
  let pendingLoadedRefresh: (() => boolean) | undefined
  const current = (read: NonNullable<typeof active>) =>
    read === active && !read.controller.signal.aborted && scope() === read.scope
  const readPage = (read: NonNullable<typeof active>, previous?: ProjectBoardPage) => {
    const { projectId, cancelled, filter, planning } = read.scope
    const args = [projectId, cancelled, previous, read.controller.signal, filter] as const
    return planning ? projectBoardClient.page(...args, planning) : projectBoardClient.page(...args)
  }
  const publish = (read: NonNullable<typeof active>, next: ProjectBoardPage) => {
    setPlanningSupport({ access: read.scope.access, supported: next.project_board_planning_v1 === true })
    setPage(next)
  }
  const recoverPlanning = async (read: NonNullable<typeof active>, failure: unknown, stillCurrent = () => current(read)) => {
    if (!read.scope.planning || !stillCurrent()) return false
    if (!(failure instanceof ProjectBoardPlanningUnavailable)) {
      // Older Hosts may reject the new fields before returning a board envelope.
      if (!isApiError(failure) || ![400, 422].includes(failure.status)) return false
      const { projectId, cancelled, filter } = read.scope
      try {
        const probe = await projectBoardClient.page(projectId, cancelled, undefined, read.controller.signal, filter)
        if (probe.project_board_planning_v1 === true) return false
      } catch { return false }
    }
    if (!stillCurrent()) return false
    // Scope changes and starts a fresh page without the old filters or cursor.
    setPlanningSupport({ access: read.scope.access, supported: false })
    return true
  }
  const refresh = () => {
    active?.controller.abort()
    setPage(null)
    setRevision((value) => value + 1)
  }

  createEffect(scope, (query) => {
    const read = { scope: query, controller: new AbortController(), paging: false, checking: false }
    active = read
    setPage(null)
    setError(null)
    setBusy(query.owner)
    if (query.owner) {
      void readPage(read)
        .then((next) => { if (current(read)) publish(read, next) })
        .catch(async (failure) => {
          if (await recoverPlanning(read, failure)) return
          if (current(read)) setError(isApiError(failure) && failure.status === 404
            ? text("project_work_unsupported") : getErrorMessage(failure))
        })
        .finally(() => { if (current(read)) setBusy(false) })
    } else pendingLoadedRefresh = undefined
    return () => read.controller.abort()
  })
  const readLoadedPages = async (
    read: NonNullable<typeof active>, minimumRows: number, stillCurrent: () => boolean,
  ) => {
    let next = await readPage(read)
    // Rebuild the loaded rows from one newer immutable snapshot.
    while (stillCurrent() && next.next_cursor && next.data.rows.length < minimumRows) {
      next = await readPage(read, next)
    }
    return next
  }
  const refreshLoaded = async (canUpdate: () => boolean) => {
    if (!owner() || !canUpdate()) return
    const read = active
    if (!read || !current(read) || busy()) {
      pendingLoadedRefresh = canUpdate
      return
    }
    const previous = page()
    if (!previous) return
    const stillCurrent = () => current(read) && page() === previous && canUpdate()
    setBusy(true)
    try {
      const next = await readLoadedPages(read, previous.data.rows.length, stillCurrent)
      if (stillCurrent()) { publish(read, next); setError(null) }
    } catch (failure) {
      if (!await recoverPlanning(read, failure, stillCurrent) && stillCurrent()) setError(getErrorMessage(failure))
    } finally {
      if (current(read)) setBusy(false)
    }
  }
  createEffect(busy, (loading) => {
    // Start from the loaded page once the foreground read has published it.
    if (loading || !pendingLoadedRefresh) return
    const canUpdate = pendingLoadedRefresh
    pendingLoadedRefresh = undefined
    void refreshLoaded(canUpdate)
  })
  const revalidate = async () => {
    const read = active, previous = page()
    if (!read || !previous || !read.scope.owner || read.checking
      || !previous.data.rows.some((row) => row.ticket.state === "active")) return
    const stillCurrent = () => current(read) && page() === previous && !busy()
      && !document.hidden && canRefresh(previous)
    if (!stillCurrent()) return
    read.checking = true
    const signal = read.controller.signal
    try {
      try {
        const changes = await ticketClient.changes(previous.snapshot.seq, signal)
        if (changes.snapshot.commit === previous.snapshot.commit && changes.snapshot.seq === previous.snapshot.seq
          && changes.snapshot.authority_epoch === previous.snapshot.authority_epoch) return
      } catch (failure) {
        if (!isApiError(failure) || ![409, 410].includes(failure.status)) return
      }
      if (!stillCurrent()) return
      const next = await readLoadedPages(read, previous.data.rows.length, stillCurrent)
      if (stillCurrent()
        && (next.snapshot.authority_epoch !== previous.snapshot.authority_epoch || next.snapshot.seq >= previous.snapshot.seq)) {
        publish(read, next)
        setError(null)
      }
    } catch (failure) {
      await recoverPlanning(read, failure, stillCurrent)
      // Keep the displayed snapshot available while a background read retries.
    } finally {
      read.checking = false
    }
  }
  onSettled(() => {
    window.addEventListener("online", refresh)
    const timer = window.setInterval(() => void revalidate(), 5_000)
    return () => {
      window.clearInterval(timer)
      window.removeEventListener("online", refresh)
    }
  })

  const loadMore = async () => {
    const firstPages = page()
    const read = active
    if (!firstPages?.next_cursor || !read || !current(read) || !read.scope.owner || busy() || read.paging) return
    read.paging = true
    setBusy(true)
    try {
      const next = await readPage(read, firstPages)
      if (current(read)) { publish(read, next); setError(null) }
    } catch (failure) {
      if (await recoverPlanning(read, failure) || !current(read)) return
      // An expired immutable cursor requires a new board snapshot.
      if (isApiError(failure) && [409, 410].includes(failure.status)) refresh()
      else setError(getErrorMessage(failure))
    } finally {
      read.paging = false
      if (current(read)) setBusy(false)
    }
  }

  return {
    page: () => {
      const value = page()
      return owner() && active?.scope === scope() ? value : null
    },
    error: () => {
      const value = error()
      return active?.scope === scope() ? value : null
    },
    busy: () => {
      const value = busy()
      return owner() && (active?.scope !== scope() || value)
    },
    supportsPlanning,
    refresh,
    refreshLoaded,
    loadMore,
  }
}
