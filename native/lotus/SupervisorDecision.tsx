import { cleanup, computed, effect, signal, Text, untracked } from "nsh"
import { WORK_SESSION_BINDING_FEATURE } from "../../src/services/tickets/types"
import { nativeProfileScope } from "./ProfileIdentity"
import { sameAuthorization } from "./Transport"
import { text } from "./preferences"
import { projectText } from "./locales/project"
import { reviewable } from "./ProjectReview"
import { ensure, projectClient, supervisorId, type ProjectClient } from "./ProjectService"
import { matching, valid } from "./ProjectTickets"
import { checkAdvance } from "./SupervisorTimeline"
import { supervisorLabels as labels } from "./SupervisorLabels"
import { supervisorTickets, writable, type Inspection, type WorkScope } from "./SupervisorTickets"
import { behindReply, pendingReply } from "./TicketReplies"
import { WorkLink } from "./WorkLink"

export interface DecisionHost {
  base(): string
  info(): { created?: string; birth?: string } | null
  owner(): boolean
  online(): boolean
  selected(): string
  connecting(): boolean
  busy(): boolean
  features(): string[]
  openWork(id: string): void
  inspectorTab?(): string
  panel?(): string | null
  running?(): boolean
}

// The binding feature is a compatibility hint only. The scope, request
// capabilities and owner grants below establish whether a decision exists.
function available(c: DecisionHost) {
  return c.owner() && c.online() && !c.connecting() && c.selected() === supervisorId &&
    !!c.info()?.created && c.features().includes(WORK_SESSION_BINDING_FEATURE) &&
    !(c.panel?.() === "session" && c.inspectorTab?.() === "work")
}

function reason(api: ProjectClient, origin: string, scope: WorkScope, item: Inspection) {
  const { ticket, requests } = item.view
  if (!writable(scope) || ticket.kind !== "work" || ticket.archived ||
      behindReply(origin, scope, scope.overview.snapshot)) return
  const data = scope.overview.data
  const request = requests.find(r => reviewable(scope, ticket, r) &&
    (r.kind.kind === "question" ? data.open_questions : data.open_approvals) > 0 &&
    valid(r.updated_seq) && r.updated_seq <= scope.overview.snapshot.seq &&
    !pendingReply(api, origin, scope, r))
  if (request) return request.kind.kind
  if (data.needs_acceptance > 0 && (item.grants.includes("accept") || item.grants.includes("reject"))) return "submitted"
}

type Props = { chat: DecisionHost; paused: boolean }
export function SupervisorDecision(props: Props) {
  const c = props.chat
  return (
    <If when={available(c)}>
      <Shortcut chat={c} paused={props.paused} />
    </If>
  )
}

function Shortcut(props: Props) {
  const c = props.chat, origin = c.base(), profile = nativeProfileScope(origin)
  const account = sameAuthorization(origin)
  const { created, birth } = c.info()!
  let live = true, reading = false, queued = false
  let settled: ReturnType<typeof setTimeout> | undefined
  cleanup(() => {
    live = false
    clearTimeout(settled)
  })
  const current = () => live && account() && available(c) && origin === c.base() && profile === nativeProfileScope(origin) &&
    created === c.info()?.created && birth === c.info()?.birth
  const api = projectClient(origin, current), service = supervisorTickets(api)
  const decision = signal<{ scope: WorkScope; item: Inspection } | null>(null)
  const opening = signal(false), changed = signal(false)
  const pending = computed(() => {
    const found = decision()
    if (!found || !current()) return
    const kind = reason(api, origin, found.scope, found.item)
    if (!kind) return
    const label = kind === "submitted" ? labels.submitted :
      kind === "approval" ? text("project_work_approval") : projectText("pendingAnswer")
    return { ...found, kind, label }
  })

  let examined: WorkScope | undefined, latest: WorkScope | undefined
  async function load() {
    const previous = decision(), cached = examined
    examined = undefined
    decision.set(null)
    const scope = await service.read()
    if (latest) checkAdvance(latest, scope, 0)
    latest = scope
    const { work_count, open_questions, open_approvals, needs_acceptance } = scope.overview.data
    if (!writable(scope) || behindReply(origin, scope, scope.overview.snapshot) ||
        ![work_count, open_questions, open_approvals, needs_acceptance].every(n => valid(n)) ||
        !work_count || !(open_questions || open_approvals || needs_acceptance)) return
    await api.pending(supervisorId, created!, birth)
    // A turn may finish without touching the work board. Recheck the owner,
    // session lifetime, binding, snapshot and capabilities before reusing the
    // one chosen record. Opening it always re-reads its current proof.
    const unchanged = cached && matching(cached.overview.snapshot, scope.overview.snapshot) &&
      JSON.stringify(cached.capabilities) === JSON.stringify(scope.capabilities) &&
      JSON.stringify(cached.overview.data) === JSON.stringify(scope.overview.data)
    if (unchanged) {
      if (previous) {
        // Submission grants are computed for the current user outside the
        // immutable snapshot. Never carry a positive grant across turns.
        const item = previous.item.grants.length
          ? await service.inspect(scope, previous.item.view.ticket, "decisions")
          : previous.item
        if (!reason(api, origin, scope, item)) return
        if (current()) decision.set({ scope, item })
      }
      examined = scope
      return
    }
    const { partial, rows } = await service.search(scope, "decisions")
    if (partial) {
      examined = scope
      return
    }
    const candidates = rows.filter(row => row.kind === "work" && row.state !== "cancelled" &&
      (open_questions || open_approvals || !row.state || row.state === "submitted"))
    const { records, incomplete } = await service.inspections(scope, candidates, current, "decisions")
    if (incomplete) return
    const item = records.sort((a, b) => (b.view.ticket.updated_seq ?? 0) - (a.view.ticket.updated_seq ?? 0))
      .find(item => reason(api, origin, scope, item))
    if (!item) {
      examined = scope
      return
    }
    const fresh = await service.authority(scope)
    examined = fresh
    if (current()) decision.set({ scope: fresh, item })
  }
  async function refresh() {
    if (!current()) return
    if (reading || opening()) {
      queued = true
      return
    }
    queued = false
    reading = true
    try {
      await load()
    } catch {
      // Keep manual board access on old engines, partial or oversized history.
      examined = undefined
    } finally {
      reading = false
      if (queued) void refresh()
    }
  }
  untracked(() => { void refresh() })
  let running = false
  effect(() => {
    const now = !!c.running?.()
    if (now) clearTimeout(settled)
    else if (running) settled = setTimeout(() => void refresh(), 200)
    running = now
  })

  async function open() {
    const before = pending()
    if (!before || props.paused || c.busy() || opening()) return
    opening.set(true)
    try {
      const scope = await service.authority(before.scope)
      await api.pending(supervisorId, created!, birth)
      const ticket = before.item.view.ticket
      const fresh = await service.inspect(scope, ticket, "decisions")
      const prior = before.item.view
      ensure(reason(api, origin, scope, fresh) === before.kind &&
        JSON.stringify(fresh.view.ticket) === JSON.stringify(ticket) &&
        (before.kind === "submitted"
          ? JSON.stringify(fresh.view.submissions) === JSON.stringify(prior.submissions) &&
            JSON.stringify(fresh.grants) === JSON.stringify(before.item.grants)
          : JSON.stringify(fresh.view.requests) === JSON.stringify(prior.requests)))
      ensure(current() && !props.paused && !c.busy() && pending()?.item === before.item)
      c.openWork(ticket.id)
    } catch {
      if (current()) {
        examined = undefined
        decision.set(null)
        changed.set(true)
      }
    } finally {
      if (live) opening.set(false)
      if (queued) void refresh()
    }
  }
  return (
    <If when={!props.paused && !!pending()} else={
      <If when={changed()}><Text testID="decision-changed" class="text-sm text-muted-foreground">{labels.decisionChanged}</Text></If>
    }>
      <WorkLink id={"decision-" + pending()!.item.view.ticket.id}
        label={labels.decision + " · " + pending()!.label + "\n" + pending()!.item.view.ticket.contract.title}
        disabled={opening() || c.busy()} onPress={() => void open()} />
    </If>
  )
}
