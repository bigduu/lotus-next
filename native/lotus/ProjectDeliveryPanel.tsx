import { cleanup, computed, effect, lifecycle, signal, Text, untracked, View, type ViewRef } from "nsh"
import { Button, Card, focusRing, typography } from "../lotus-kit"
import { deliveryOrder, needsInspection, nextExpiry, projectChanges, repositoryFor } from "../../src/lib/project-work/delivery"
import { confirmChange, confirmReport, confirmWorker, deliveryBatch, needsOwner, readDelivery, sameChange,
  type Change, type DeliveryRead, type DeliverySource, type RecordRead } from "./ProjectDeliveryRead"
import { accessDenied, projectSnapshotAccess } from "./ProjectPatrol"
import { ProjectReviewLink } from "./ProjectReviewLink"
import { ProjectSubmissionReport } from "./ProjectSubmissionReport"
import type { Ticket } from "./ProjectTickets"
import { supervisorLabels, ticketState } from "./SupervisorLabels"
import { text } from "./preferences"

const checks = { satisfied: "delivery_pass", failed: "org_failed", pending: "org_pending", unknown: "org_unavailable" } as const

export type DeliveryPosition = { count: number; focus?: { control: string; ticket: string } }
export type DeliveryProps = {
  source: DeliverySource
  position: DeliveryPosition
  visible(): ReadonlySet<string>
  allowed(): boolean
  disabled(): boolean
  inspect(id: string): void
  select(id: string): void
  revoke(): void
}

export function ProjectDeliveryPanel(p: DeliveryProps) {
  return (
    <If when={p.allowed() && lifecycle() !== "background"}
      else={<Text class={typography.muted}>{text("delivery_unavailable")}</Text>}>
      <Overview {...p} />
    </If>
  )
}

function Overview(p: DeliveryProps) {
  const source = p.source, position = p.position
  const order = deliveryOrder(source.page.data.rows)
  const tickets = order.map(r => r.ticket)
  const byId = new Map(tickets.map(t => [t.id, t]))
  const limit = signal(Math.min(order.length, Math.max(position.count, deliveryBatch)))
  // Rank against the whole pinned page, then search it before slicing. Local
  // filtering must neither reorder dependencies nor start network activity.
  const matches = computed(() => order.filter(row => p.visible().has(row.ticket.id)))
  const shown = computed(() => matches().slice(0, limit()))
  const data = signal<DeliveryRead | undefined>(undefined), time = signal(0)
  const pending = signal(false), failed = signal(false)
  // ProjectBoard returns a new set for every local filter edit, including
  // clearing a search or keeping the same matching rows. Capture that intent,
  // not membership of the destination (a prerequisite may be filtered out).
  const intent = computed(() => ({ filter: p.visible(), disabled: p.disabled() }))
  const opening = signal<ReturnType<typeof intent> | undefined>(undefined)
  const missing = signal(new Set<string>())
  const refs = new Map<string, { ticket: string; ref: ViewRef }>()
  let alive = true, request: AbortController | undefined
  const current = () => alive && p.allowed() && lifecycle() !== "background"
  const available = () => current() && !!data() && !failed() && !intent().disabled && opening() !== intent()
  cleanup(() => { alive = false; request?.abort(); refs.clear() })
  const record = (t: Ticket) => data()?.records.get(t.id)
  const unchecked = computed(() => shown().map(row => row.ticket).filter(t => needsInspection(t) && !data()?.records.has(t.id)))
  const verified = (t: Ticket) => byId.get(t.id) === t && (!needsInspection(t) || !!record(t))
  const waiting = (t: Ticket) => needsOwner(source, t) || !!record(t)?.facts.waiting
  const decisions = computed(() => {
    const partial = !!source.page.next_cursor || tickets.some(t => needsInspection(t) && record(t)?.facts.waiting === undefined)
    return text(partial ? "delivery_owner_partial" : "delivery_owner").replace("{{count}}", String(tickets.filter(waiting).length))
  })
  const progress = () => data()?.progress
  function captureProgress() {
    const snapshot = progress()
    return () => current() && !!snapshot && progress() === snapshot
  }
  const changes = computed(() => {
    const view = progress()
    return view ? projectChanges(view.summary, tickets, time()) : []
  })
  effect(() => {
    const view = progress()
    if (!view) return
    let timer: ReturnType<typeof setTimeout>
    const age = () => {
      if (!current()) return
      const ms = Date.now() - view.started
      time.set(ms < 0 ? Number.POSITIVE_INFINITY : ms)
      const next = nextExpiry(view.summary, ms)
      if (Number.isFinite(next)) timer = setTimeout(age, next)
    }
    age()
    cleanup(() => clearTimeout(timer))
  })
  function stale() {
    request?.abort()
    failed.set(true)
    data.set(undefined)
  }
  function failure(error: unknown) {
    if (accessDenied(error)) p.revoke()
    else stale()
  }
  async function read(kind: "refresh" | "more" | "unchecked" = "refresh") {
    if (!current() || pending()) return
    const controller = new AbortController()
    request = controller
    const active = () => current() && !controller.signal.aborted
    const restore = position.focus, filter = p.visible()
    position.focus = undefined
    pending.set(true)
    failed.set(false)
    if (kind === "refresh") {
      data.set(undefined)
      missing.set(new Set())
    }
    try {
      // Preserve the expanded list without replaying every previous request.
      // On return, check the selected ticket first and offer the rest explicitly.
      const end = kind === "more" ? Math.min(limit() + deliveryBatch, matches().length) : limit()
      const rows = kind === "more" ? matches().slice(limit(), end).map(row => row.ticket)
        .filter(t => !data()?.records.has(t.id)) : [...unchecked()]
      const target = rows.findIndex(t => t.id === restore?.ticket)
      if (target > 0) rows.unshift(...rows.splice(target, 1))
      const result = await readDelivery(source, rows.slice(0, deliveryBatch), active, controller.signal, data())
      if (!active()) return
      position.count = end
      limit.set(end)
      data.set(result)
      if (restore) {
        requestAnimationFrame(() => {
          if (!current() || request !== controller || filter !== p.visible() || !available()) return
          const original = refs.get(restore.control)
          const target = original?.ticket === restore.ticket ? original : refs.get("delivery-ticket-" + restore.ticket)
          target?.ref.focus()
          target?.ref.reveal({ vertical: "nearest", animated: false })
        })
      }
    } catch (error) {
      if (active()) failure(error)
    } finally {
      controller.abort()
      if (alive) pending.set(false)
    }
  }
  untracked(() => void read())
  async function navigate(valid: () => boolean, follow: (active: () => boolean) => Promise<void>, worker?: string) {
    if (!available() || !valid()) return
    const visit = intent()
    const active = () => current() && !!data() && !failed() && intent() === visit && valid()
    opening.set(visit)
    try {
      await follow(active)
    } catch (error) {
      if (current() && accessDenied(error)) p.revoke()
      else if (active()) {
        if (worker && !(error instanceof Error && error.message === "conflict"))
          missing.set(new Set(missing()).add(worker))
        else stale()
      }
    } finally {
      if (alive && opening() === visit) opening.set(undefined)
    }
  }
  function jump(t: Ticket, row: RecordRead) {
    const valid = () => record(t) === row && !!row.worker && !missing().has(t.id) && shown().some(r => r.ticket === t)
    return navigate(valid, async active => {
      const worker = await confirmWorker(source, t, row, current, active)
      if (active()) p.select(worker.id)
    }, t.id)
  }
  function ticket(t: Ticket, id: string, label: string, change?: Change) {
    const enabled = () => available() && verified(t)
    let mounted = true
    cleanup(() => { mounted = false; refs.delete(id) })
    const valid = () => mounted && verified(t) && (!change || changes().some(c => c.ticket === t && sameChange(change, c)))
    const open = () => navigate(valid, async active => {
      await projectSnapshotAccess(source, current).verify(active)
      if (active()) {
        position.focus = { control: id, ticket: t.id }
        p.inspect(t.id)
      }
    })
    return (
      <View testID={id} accessible focusable role="button" accessibilityLabel={label + " · " + t.id}
        focusStyle={focusRing()} ref={ref => refs.set(id, { ticket: t.id, ref })}
        class="min-h-8 justify-center rounded-md px-1 hover:bg-accent disabled:opacity-60"
        disabled={!enabled()} onPress={() => void open()}>
        <Text class="text-sm font-medium text-primary">{label + " · " + t.id}</Text>
      </View>
    )
  }
  const title = (item: Change) => item.repository + (item.gitlab ? " !" : " #") + item.number
  function item(t: Ticket, step: number | "unknown" | "closed") {
    const facts = () => record(t)?.facts
    const checkout = () => facts()?.attempt?.workspace
    const path = () => {
      const work = checkout()
      if (!work || typeof work.worktree !== "string" || typeof work.branch !== "string") return ""
      const repo = repositoryFor(data()?.inventory ?? undefined, source.project.id, work.worktree, work.branch)
      return (repo ?? work.worktree) + " · " + work.branch
    }
    const session = () => record(t)?.worker
    const deps = Array.isArray(t.depends_on) ? Array.from(new Set(t.depends_on.filter(id => typeof id === "string"))) : []
    const report = () => {
      const read = record(t)
      if (!read?.facts.submission || !read.details.sections?.includes("requests")) return []
      return [read]
    }
    return (
      <Card>
        <View class="flex-row flex-wrap items-center gap-2">
          <Text class={typography.muted}>{typeof step === "number" ? text("delivery_step").replace("{{step}}", String(step))
            : text(step === "closed" ? "delivery_closed" : "delivery_unknown_order")}</Text>
          <Text class={typography.muted}>{t.paused ? text("project_work_paused") : ticketState(t.state)}</Text>
          <If when={waiting(t)}><Text class="text-xs font-semibold text-foreground">{text("delivery_decision")}</Text></If>
        </View>
        {ticket(t, "delivery-ticket-" + t.id, t.contract.title)}
        <If when={deps.length > 0}>
          <Text class={typography.muted}>{text("delivery_after")}</Text>
          <Each of={deps} key={id => id}>{(id, index) => {
            const dep = byId.get(id())
            return dep && dep.scope_id === t.scope_id && !dep.archived
              ? ticket(dep, "delivery-dep-" + t.id + "-" + index(), dep.contract.title + " · " + ticketState(dep.state))
              : <Text class={typography.muted}>{text("org_unavailable")}</Text>
          }}</Each>
        </If>
        <If when={needsInspection(t) && !record(t)}>
          <Text class={typography.muted}>{text(record(t) === null ? "delivery_unavailable" : "org_unavailable")}</Text>
        </If>
        <If when={!!path()}><Text class="font-mono text-xs text-muted-foreground">{path()}</Text></If>
        <If when={!!facts()?.attempt?.runtime?.session_id}>
          <If when={!!session() && !missing().has(t.id)}
            else={<Text class={typography.muted}>{text("work_execution_worker_session") + " · " + text("org_unavailable")}</Text>}>
            <Button compact id={"delivery-worker-" + t.id} disabled={!available()}
              label={text("work_execution_worker_session") + " · " + session()!.id.slice(0, 12)}
              onPress={() => void jump(t, record(t)!)} />
          </If>
        </If>
        <Each of={report()} key={r => r.facts.submission!.id}>
          {r => <ProjectSubmissionReport item={r().facts.submission!} access={{
            allowed: () => current() && record(t) === r(), revoke: p.revoke, stale, confirm: confirmReport,
            selection: () => ({ ...source, ticket: t, details: r().details }),
          }} />}
        </Each>
      </Card>
    )
  }
  return (
    <View class="gap-3 min-w-0">
      <If when={pending()}><Text role="status" class={typography.muted}>{text("delivery_loading")}</Text></If>
      <If when={failed()}>
        <Text role="status" class={typography.muted}>{text("delivery_unavailable")}</Text>
      </If>
      <If when={!!data()}>
        <Text testID="delivery-ready" class={typography.subtitle}>{text("delivery_changes")}</Text>
        <If when={!changes().length}>
          <Text class={typography.muted}>{text(progress() === null ? "delivery_unavailable" : "delivery_no_changes")}</Text>
        </If>
        <Each of={changes()} key={(row, i) => JSON.stringify([row.task, row.head, row.url, row.at, i])}>
          {(row, index) => (
            <Card>
              <If when={!!row().url} else={<Text class={typography.body}>{title(row())}</Text>}>
                <ProjectReviewLink id={"delivery-change-" + index()} label={title(row())} url={row().url!}
                  revoke={p.revoke} captureBoard={captureProgress} allowed={() => available() && !!row().url}
                  verify={(active, sameBoard) => confirmChange(source, progress()!, row(), sameBoard, active)} />
              </If>
              <Text class={typography.muted}>{row().head.slice(0, 8) + " → " + row().base}</Text>
              <If when={Number.isFinite(Date.parse(row().at ?? ""))}>
                <Text class={typography.muted}>{new Date(row().at!).toLocaleString()}</Text>
              </If>
              <View class="flex-row flex-wrap gap-3">
                <Text class={typography.body}>{"CI · " + text(checks[row().tests])}</Text>
                <Text class={typography.body}>{text("workbench_review") + " · " + text(checks[row().review])}</Text>
                <If when={row().merged}><Text class={typography.body}>{text("delivery_merged")}</Text></If>
              </View>
              <If when={!!row().ticket && !!record(row().ticket!)?.facts.submission}>
                {ticket(row().ticket!, "delivery-related-" + index(), row().ticket!.contract.title, row())}
              </If>
            </Card>
          )}
        </Each>
        <If when={!!order.length}>
          <Text class={typography.subtitle}>{text("delivery_order")}</Text>
          <Text role="status" class={typography.body}>{decisions()}</Text>
          <Text class={typography.muted}>{text("delivery_order_hint")}</Text>
          <If when={!!source.page.next_cursor}><Text class={typography.muted}>{text("delivery_partial")}</Text></If>
          <Each of={shown()} key={row => row.ticket.id}>
            {row => item(row().ticket, row().step)}
          </Each>
          <If when={!!unchecked().length}>
            <Button compact id="delivery-check" disabled={pending() || !available()}
              label={supervisorLabels.refresh + " · " + unchecked().length} onPress={() => void read("unchecked")} />
          </If>
          <If when={limit() < matches().length}>
            <Button compact id="delivery-more" disabled={pending() || !available()}
              label={text("delivery_more").replace("{{count}}", String(matches().length - limit()))}
              onPress={() => void read("more")} />
          </If>
        </If>
      </If>
      <If when={failed() || progress() === null || !!data() && [...data()!.records.values()].some(v => !v)}>
        <Button compact id="delivery-retry" label={supervisorLabels.refresh} disabled={pending() || p.disabled()}
          onPress={() => void read()} />
      </If>
    </View>
  )
}
