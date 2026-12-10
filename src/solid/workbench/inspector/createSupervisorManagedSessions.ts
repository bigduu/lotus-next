import { createEffect, createMemo, createSignal, untrack, type Accessor } from "solid-js"
import { ApiError, isApiError } from "@services/api"
import { sameProjects, sameSupervisor } from "@services/supervisorScope/client"
import { canWriteManagedSessions, decodeManagedSessionReceipt, managedSessionsClient, managedSessionsProblem,
  type ManagedSessionIntent, type ManagedSessionLink, type ManagedSessionReceipt, type ManagedSessionsQuery, type ManagedSessionsResponse, type SessionCandidate, type SessionCandidatesPage } from "@services/supervisorScope/managedSessions"
import type { ScopeProblem } from "@services/supervisorScope/types"

export interface ManagedSessionsDependencies {
  read(signal?: AbortSignal, page?: ManagedSessionsQuery): Promise<ManagedSessionsResponse>
  candidates(offset?: number): Promise<SessionCandidatesPage>
  describe?(links: readonly ManagedSessionLink[], signal?: AbortSignal): Promise<readonly SessionCandidate[]>
  onReconnected?(listener: () => void): () => void
  update(intent: ManagedSessionIntent): Promise<ManagedSessionReceipt>
}
type Notice = "saved" | "conflict" | "rejected" | "unknown"
interface View {
  observation: ManagedSessionsResponse | null; candidates: readonly SessionCandidate[]; nextOffset: number | null; nextAfter: string | null
  loading: boolean; catalogError: boolean; loadingMore: boolean; problem: ScopeProblem | null
  review: ManagedSessionIntent | null; notice: Notice | null; submitting: boolean; writeBlocked: boolean
}
const emptyDirectory = () => ({ observation: null, candidates: [], nextOffset: null, nextAfter: null, catalogError: false } as const)
const initial = (): View => ({ ...emptyDirectory(), loading: false,
  loadingMore: false, problem: null, review: null, notice: null, submitting: false, writeBlocked: true })
const PAGE_SIZE = 20
const scopeChanged = () => new ApiError("directory_scope_changed", 409, "", JSON.stringify({ code: "scope_revision_conflict" }))
const accessRefused = (problem: ScopeProblem) => ["authentication", "forbidden", "conflict"].includes(problem.kind)

function sameDirectory(a: ManagedSessionsResponse, b: ManagedSessionsResponse) {
  return sameSupervisor(a.scope.supervisor, b.scope.supervisor) && sameProjects(a.scope.allowed_projects, b.scope.allowed_projects)
    && a.management_access?.kind === b.management_access?.kind
    && a.capabilities.current_user_bound_history_v1 === b.capabilities.current_user_bound_history_v1
}

function compareDirectoryKeys(a: string, b: string) {
  // Bamboo orders the directory's session-ID cursor by UTF-8 bytes.
  const encoder = new TextEncoder()
  const left = encoder.encode(a), right = encoder.encode(b)
  for (let index = 0; index < Math.min(left.length, right.length); index += 1) {
    const difference = left[index]! - right[index]!
    if (difference) return difference
  }
  return left.length - right.length
}

function forCurrentTargets(summaries: readonly SessionCandidate[], links: readonly ManagedSessionLink[]) {
  const targets = new Set(links.flatMap((link) => link.current_user_target ? [JSON.stringify(link.current_user_target)] : []))
  return summaries.filter((candidate) => candidate.observedTarget && targets.has(JSON.stringify(candidate.observedTarget)))
}

function forUnchangedLegacyLinks(previous: View, canonical: ManagedSessionsResponse) {
  const before = new Map(previous.observation?.sessions.map((link) => [link.session_id, link]))
  const after = new Map(canonical.sessions.map((link) => [link.session_id, link]))
  return previous.candidates.filter((candidate) => {
    const old = before.get(candidate.session_id), current = after.get(candidate.session_id)
    return !current || old?.target_created_at === current.target_created_at && old.target_project_id === current.target_project_id
      && old.target_metadata_version === current.target_metadata_version
  })
}

export function createSupervisorManagedSessions(active: Accessor<boolean>, dependencies: ManagedSessionsDependencies = managedSessionsClient) {
  // The Inspector's parent can update its session summary while visibility stays the same.
  const visible = createMemo(active)
  const [readView, setView] = createSignal<View>(initial())
  let generation = 0
  let readVersion = 0
  let controller: AbortController | null = null
  let mutation: object | null = null
  let pageFlight: object | null = null
  const hydrate = async (links: readonly ManagedSessionLink[], request: AbortController, current: () => boolean) => {
    if (!dependencies.describe) return
    for (let index = 0; index < links.length && current() && !request.signal.aborted; index += PAGE_SIZE) {
      try {
        const summaries = await dependencies.describe(links.slice(index, index + PAGE_SIZE), request.signal)
        if (!current() || request.signal.aborted) return
        setView((previous) => {
          const observation = previous.observation
          if (!observation?.management_access || !observation.owner_authorization.available) return previous
          const confirmed = forCurrentTargets(summaries, observation.sessions)
          return { ...previous, candidates: [...new Map([...previous.candidates, ...confirmed].map((summary) => [summary.session_id, summary])).values()] }
        })
      } catch { /* Details do not control the canonical directory. */ }
    }
  }
  const readWindow = async (first: ManagedSessionsResponse, through: string | undefined, request: AbortController, current: () => boolean) => {
    if (!through || !first.next_after) return first
    const sessions = new Map(first.sessions.map((session) => [session.session_id, session]))
    let after: string | null = first.next_after
    while (after && compareDirectoryKeys(after, through) < 0) {
      const page = await dependencies.read(request.signal, { after, limit: PAGE_SIZE })
      if (!current()) return null
      if (!sameDirectory(first, page) || page.scope.state_revision !== first.scope.state_revision) throw scopeChanged()
      if (!page.owner_authorization.available) return page
      if (page.next_after && compareDirectoryKeys(page.next_after, after) <= 0) throw scopeChanged()
      for (const session of page.sessions) sessions.set(session.session_id, session)
      after = page.next_after ?? null
    }
    return { ...first, sessions: [...sessions.values()], next_after: after }
  }
  const readCandidates = async (loaded: number, current: () => boolean) => {
    let page = await dependencies.candidates()
    const candidates = new Map(page.sessions.map((session) => [session.session_id, session]))
    while (current() && page.nextOffset !== null && candidates.size < loaded) {
      const offset = page.nextOffset
      page = await dependencies.candidates(offset)
      if (page.nextOffset !== null && page.nextOffset <= offset) throw scopeChanged()
      for (const session of page.sessions) candidates.set(session.session_id, session)
    }
    return { sessions: [...candidates.values()], nextOffset: page.nextOffset }
  }
  const load = async (retainOnFailure = true) => {
    const previous = untrack(readView)
    const scope = generation, version = ++readVersion
    controller?.abort(); pageFlight = null; const request = new AbortController(); controller = request
    setView((previous) => ({ ...previous, loading: true, loadingMore: false, review: null, problem: null, writeBlocked: true }))
    const current = () => active() && generation === scope && readVersion === version
    let canonical: ManagedSessionsResponse
    let candidates: SessionCandidatesPage = { sessions: [], nextOffset: null }, catalogError = false
    try {
      const first = await dependencies.read(request.signal)
      if (!current()) return null
      const before = previous.observation
      const same = before !== null && before.owner_authorization.available && first.owner_authorization.available && sameDirectory(before, first)
      if (before && !same) setView((view) => ({ ...view, ...emptyDirectory(), notice: null }))

      canonical = first
      if (first.management_access && first.owner_authorization.available) {
        const through = same ? before.sessions.at(-1)?.session_id : undefined
        const revalidated = await readWindow(first, through, request, current)
        if (!revalidated) return null
        canonical = revalidated
        if (same && canonical.owner_authorization.available) {
          candidates = { sessions: forCurrentTargets(previous.candidates, canonical.sessions), nextOffset: null }
        }
      } else if (first.owner_authorization.available) {
        try { candidates = await readCandidates(same ? previous.candidates.length : 0, current) }
        catch (error) {
          if (accessRefused(managedSessionsProblem(error))) throw error
          catalogError = true
          if (same) candidates = { sessions: forUnchangedLegacyLinks(previous, canonical), nextOffset: previous.nextOffset }
        }
      }
    } catch (error) {
      if (!current()) return null
      // Invalidate pending navigations immediately, before displaying the refusal.
      readVersion += 1
      const problem = managedSessionsProblem(error)
      setView((view) => ({ ...view, ...(retainOnFailure && problem.kind === "unavailable" ? {} : emptyDirectory()),
        loading: false, problem, writeBlocked: true }))
      return null
    }
    if (!current()) return null
    setView((previous) => ({ ...previous, loading: false, observation: canonical,
      candidates: candidates.sessions, nextOffset: candidates.nextOffset,
      nextAfter: canonical.owner_authorization.available ? canonical.next_after ?? null : null,
      catalogError, problem: null, review: null, writeBlocked: !canonical.owner_authorization.available }))
    if (canonical.management_access && canonical.owner_authorization.available) void hydrate(canonical.sessions, request, current)
    return canonical
  }
  const refresh = () => active() && !mutation ? load() : Promise.resolve(null)
  createEffect(visible, (isVisible) => {
    generation += 1
    mutation = null
    pageFlight = null
    setView(initial())
    const offReconnect = isVisible ? dependencies.onReconnected?.(() => { void refresh() }) : undefined
    if (isVisible) void load()
    return () => { offReconnect?.(); generation += 1; readVersion += 1; controller?.abort() }
  })
  const navigationGuard = (requireObservation = true) => {
    const scope = generation, version = readVersion, observed = readView().observation
    const problem = readView().problem, flight = pageFlight
    return () => active() && generation === scope && readVersion === version
      && (requireObservation ? observed !== null && pageFlight === null && readView().observation === observed
        && !readView().loading && !readView().submitting && !readView().writeBlocked && !readView().problem && observed.owner_authorization.available
        : readView().problem === problem && pageFlight === flight)
  }
  const loadMore = async () => {
    const current = readView()
    if (!active() || pageFlight || mutation || current.loading || current.problem || current.writeBlocked
      || current.nextOffset === null && current.nextAfter === null) return
    const token = {}, scope = generation, version = readVersion, offset = current.nextOffset
    pageFlight = token; setView((previous) => ({ ...previous, loadingMore: true }))
    const stillCurrent = () => active() && generation === scope && readVersion === version && pageFlight === token
    try {
      if (current.observation?.management_access) {
        if (current.nextAfter === null) return
        const page = await dependencies.read(controller?.signal, { after: current.nextAfter, limit: PAGE_SIZE })
        if (!stillCurrent()) return
        if (!sameDirectory(page, current.observation) || page.scope.state_revision !== current.observation.scope.state_revision) {
          throw scopeChanged()
        }
        if (!page.owner_authorization.available) {
          setView((previous) => ({ ...previous, ...emptyDirectory(), observation: page, writeBlocked: true }))
          return
        }
        setView((previous) => ({ ...previous, observation: { ...page,
          sessions: [...new Map([...(previous.observation?.sessions ?? []), ...page.sessions].map((session) => [session.session_id, session])).values()] },
          nextAfter: page.next_after ?? null, problem: null }))
        const request = controller
        if (request) void hydrate(page.sessions, request,
          () => active() && generation === scope && readVersion === version && controller === request)
        return
      }
      const page = await dependencies.candidates(offset ?? undefined)
      if (!stillCurrent()) return
      setView((previous) => ({ ...previous, candidates: [...new Map([...previous.candidates, ...page.sessions].map((session) => [session.session_id, session])).values()], nextOffset: page.nextOffset, catalogError: false }))
    } catch (error) {
      if (stillCurrent()) setView((previous) => {
        const problem = managedSessionsProblem(error)
        if (!current.observation?.management_access && !accessRefused(problem)) return { ...previous, catalogError: true }
        return { ...previous, problem, writeBlocked: true, ...(problem.kind === "unavailable" ? {} : emptyDirectory()) }
      })
    }
    finally { if (pageFlight === token) { const notify = stillCurrent(); pageFlight = null; if (notify) setView((previous) => ({ ...previous, loadingMore: false })) } }
  }
  const rows = createMemo(() => {
    const view = readView()
    if (view.observation?.management_access) {
      // A label is reusable only for the exact decoded target observation.
      const summaries = new Map(view.candidates.map((candidate) => [JSON.stringify(candidate.observedTarget), candidate]))
      const ownerAvailable = view.observation.owner_authorization.available
      return view.observation.sessions.map((link) => ({
        session_id: link.session_id, link, summary: ownerAvailable && link.current_user_target ? summaries.get(JSON.stringify(link.current_user_target)) : undefined,
        status: "current_user" as const, canEnable: false,
      }))
    }
    const allowed = new Set(view.observation?.scope.allowed_projects)
    const candidates = new Map(view.candidates.map((session) => [session.session_id, session]))
    const links = new Map(view.observation?.sessions.map((link) => [link.session_id, link]))
    const ids = new Set([...links.keys(), ...view.candidates.filter((session) => session.project_id !== null && allowed.has(session.project_id)).map((session) => session.session_id)])
    return [...ids].sort().map((session_id) => {
      const link = links.get(session_id), summary = candidates.get(session_id)
      return { session_id, link, summary, status: link?.authorization_error ? "unavailable" as const : link?.authorized ? "authorized" as const : link?.enabled ? "reconfirm" as const : link ? "detached" as const : "available" as const,
        canEnable: !link?.authorization_error && !!summary?.project_id && allowed.has(summary.project_id) }
    })
  })
  const reviewTarget = (target: string, enabled: boolean) => {
    const current = readView(), row = rows().find((session) => session.session_id === target)
    if (!active() || !current.observation || current.loading || current.submitting || current.writeBlocked || !canWriteManagedSessions(current.observation)
      || !row || enabled && (!row.canEnable || current.catalogError || row.link?.authorized) || !enabled && !row.link?.enabled) return
    const intent: ManagedSessionIntent = Object.freeze({ supervisor: Object.freeze({ ...current.observation.scope.supervisor }),
      expected_state_revision: current.observation.scope.state_revision, target_session_id: target, enabled })
    setView((previous) => ({ ...previous, review: intent, notice: null }))
  }
  const confirm = async () => {
    const current = readView(), intent = current.review
    if (!active() || mutation || !intent || !current.observation || current.loading || current.writeBlocked || !canWriteManagedSessions(current.observation)
      || !sameSupervisor(intent.supervisor, current.observation.scope.supervisor) || intent.expected_state_revision !== current.observation.scope.state_revision) return
    const token = {}, scope = generation; mutation = token
    const stillCurrent = () => active() && generation === scope && mutation === token
    setView((previous) => ({ ...previous, submitting: true, notice: null }))
    try {
      let receipt: ManagedSessionReceipt | null = null, notice: Notice = "unknown"
      try { receipt = decodeManagedSessionReceipt(await dependencies.update(intent), intent) }
      catch (error) { if (isApiError(error)) notice = error.status === 409 ? "conflict" : [400, 401, 403, 404].includes(error.status) ? "rejected" : "unknown" }
      if (!stillCurrent()) return
      const canonical = await load(false)
      if (!stillCurrent()) return
      const link = canonical?.sessions.find((session) => session.session_id === intent.target_session_id)
      if (receipt && canonical && !canonical.management_access && sameSupervisor(receipt.supervisor, canonical.scope.supervisor) && receipt.state_revision === canonical.scope.state_revision
        && receipt.link_revision === (link?.link_revision ?? null) && (intent.enabled ? link?.enabled && link.authorized : !link?.enabled)) notice = "saved"
      setView((previous) => ({ ...previous, review: null, notice, writeBlocked: canonical === null }))
    } finally { if (stillCurrent()) { mutation = null; setView((previous) => ({ ...previous, submitting: false })) } }
  }
  const canManage = createMemo(() => {
    const view = readView()
    return !view.loading && !view.submitting && !view.writeBlocked && canWriteManagedSessions(view.observation)
  })
  return {
    view: readView, rows, refresh, loadMore, navigationGuard, reviewTarget, confirm, canManage,
    currentUser: () => readView().observation?.management_access?.kind === "current_user",
    cancelReview: () => setView((previous) => ({ ...previous, review: null })),
  }
}
