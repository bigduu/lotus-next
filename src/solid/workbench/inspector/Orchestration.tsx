import { createEffect, createMemo, createSignal, For, onCleanup, Show } from "solid-js"
import { Dynamic } from "@solidjs/web"
import { CircleCheck, Clock3, TriangleAlert } from "@lucide/solid"
import { orchestrationClient, sameDelivery, type Until, type Receipt, type Observation, type Orchestration as Snapshot, type WaitRoute } from "@services/chat/orchestration"
import { liveNavigation, type ScopedAction } from "@services/scopedActions"
import type { ChatItem } from "@shared/types/chatMessages"
import { Process } from "./Process"
import { createUiLocale, createUiText } from "../../shell/uiText"

const deliveryStates = {
  completed_with_open_loops: { label: "org_open", icon: TriangleAlert, tone: "bg-amber-500/10 text-amber-800 dark:text-amber-300" },
  awaiting_evidence: { label: "org_missing", icon: Clock3, tone: "bg-muted text-muted-foreground" },
  verified: { label: "org_verified", icon: CircleCheck, tone: "bg-emerald-500/10 text-emerald-800 dark:text-emerald-300" },
  untracked: undefined,
} as const

interface Navigation {
  projectId?: string | null
  onProjectSession?: (id: string, projectId: string) => void
  onProjectBoard?: (opener: HTMLElement, ticketId?: string) => void
}

const conditions = {
  worker_changed: "org_worker_changed", ticket_changed: "org_ticket_changed", question_answered: "org_question_answered",
  task_ready: "org_task_ready", task_completed: "org_task_completed", child_completed: "org_child_completed",
  process_exited: "org_process_exited", process_succeeded: "org_process_succeeded", ticket_accepted: "org_ticket_accepted",
  approval_resolved: "org_approval_resolved", pr_created: "org_pr_created", ci_passed: "org_ci_passed",
  artifact_verified: "org_artifact_verified", report_passed: "org_report_passed", deployment_succeeded: "org_deployment_succeeded",
  change_created: "org_pr_created", change_merged: "org_pr_merged", checks_passed: "org_ci_passed",
  review_passed: "org_review_passed", pr_merged: "org_pr_merged", issue_closed: "org_issue_closed",
} as const
const details = {
  artifact_digest_unproven: "org_deployment_digest_unproven",
  pipeline_missing: "org_pipeline_missing", pipeline_revision_unproven: "org_pipeline_unproven",
  approval_revision_unproven: "org_review_unproven", access_unavailable: "org_no_access",
  rate_limited: "org_rate_limited", merge_unproven: "org_merge_unproven", environment_mismatch: "org_environment_mismatch",
} as const

function deploymentEnvironment(request: Until) {
  const source = request.delivery_v3?.source
  return source?.provider === "gitlab" ? source.environment_id : undefined
}

function eventTimestamp(value: unknown): value is string {
  return typeof value === "string" && /^\d{4}-\d{2}-\d{2}T/.test(value) && Number.isFinite(Date.parse(value))
}

function requirementTitle(request: Until) {
  const spec = request.delivery_v3
  const source = spec?.source
  const first = request.conditions[0]
  if (source?.provider === "host") return [request.delivery_task, spec?.id].join(" · ")
  const number = first?.target === "unbound" ? "" : first?.target
  const prefix = source?.provider === "gitlab" ? "GitLab · " + source.instance :
    source?.provider === "ticket" ? "Ticket" : "GitHub"
  const object = first?.kind === "issue_closed" ? "Issue #" : first?.kind === "deployment_succeeded" ? "" :
    source?.provider === "gitlab" ? "MR !" : source?.provider === "ticket" ? "" : "PR #"
  return [request.delivery_task, prefix, request.repository, spec && number ? object + number : "", request.base,
    request.head?.slice(0, 8), source?.provider === "ticket" && source.submission.slice(0, 10)].filter(Boolean).join(" · ")
}
const steps = { advance_ready: "org_advance", change_strategy: "org_strategy", await_event: "org_resume", verify_evidence: "org_verify", resolve_blocker: "org_unblock" } as const
const blockers = { dependency: "org_dependency", user_input: "org_wait_user", external: "org_external", tool_failure: "org_tool_failed" } as const
const reasons = { failed: "org_failed", unavailable: "org_unavailable", revision_changed: "org_new_revision", pending: "org_pending" } as const

const cursor = (kind: string) => kind === "worker_changed" || kind === "ticket_changed"
const displayId = (id: string) => id.replace(/:[a-f0-9-]{1,24}:[rqt][a-f0-9]{24}:[a-f0-9]{64}$|:[a-f0-9]{32}:[a-f0-9]{32}$/, "")
function label(data: Snapshot, project: Navigation["projectId"], item: Observation) {
  if (!cursor(item.kind)) return item.target
  const scope = data.scoped_actions_v2
  if (!scope) return item.target.split(":")[0].slice(0, 12)
  const link = route(data, project, item)
  if (!link || scope.project_id !== project) return "—"
  return scope.items.find(action => action.target_kind === (link.session_id ? "worker" : "ticket") &&
    action.target_id === (link.session_id ?? link.ticket_id))?.display ?? "—"
}

function waiting(data: Snapshot, project: Navigation["projectId"]) {
  const wait = data.wait
  if (!wait) return ""
  if (wait.until) return wait.until.conditions.map(item => label(data, project, item)).join(", ")
  return data.scoped_actions_v2 ? "" : wait.waited_on.map(displayId).join(", ")
}

function route(data: Snapshot, project: string | null | undefined, item: Observation): WaitRoute | undefined {
  const links = data.wait_routes
  if (!project || links?.project_id !== project || !Array.isArray(links.items)) return
  return links.items.find(link => link?.kind === item.kind && link.target === item.target &&
    (link.kind === "worker_changed" ? typeof link.session_id === "string" && !!link.session_id && !link.ticket_id
      : ["question_answered", "approval_resolved", "ticket_changed", "ticket_accepted"].includes(link.kind)
        && typeof link.ticket_id === "string" && !!link.ticket_id && !link.session_id))
}

function Details(props: Navigation & { data: Snapshot, resumed: string, refresh: () => void }) {
  const text = createUiText()
  const locale = createUiLocale()
  const data = () => props.data
  const lifetime = new AbortController()
  onCleanup(() => lifetime.abort())
  const [stale, setStale] = createSignal(false)
  const [refreshing, setRefreshing] = createSignal("")
  const [failed, setFailed] = createSignal(false)
  const tokenFor = (plan: Until) => data().delivery_refresh_v3?.find(r =>
    r.id === plan.delivery_v3?.id && r.delivery_task === plan.delivery_task)?.reference
  async function recheck(plan: Until) {
    const token = tokenFor(plan), before = data()
    if (!token || refreshing()) return
    setFailed(false)
    setRefreshing(token)
    try {
      await orchestrationClient.recheck(before.session_id, token, lifetime.signal)
      if (!lifetime.signal.aborted && data().session_id === before.session_id &&
        data().created_at === before.created_at) props.refresh()
    } catch {
      if (!lifetime.signal.aborted && data() === before) setFailed(true)
    } finally {
      setRefreshing("")
    }
  }
  const actions = () => {
    const scope = data().scoped_actions_v2
    return scope && props.projectId && scope.project_id === props.projectId ? scope.items : []
  }
  const actionText = (item: ScopedAction) => {
    switch (item.action) {
      case "review_result": return text("org_review_result")
      case "route_input": return text(item.responsible === "user" ? "org_owner_input" : "org_route_input")
      case "wait_for_change": return text("org_worker_running")
      default: return text("org_inspect_status")
    }
  }
  async function navigate(item: ScopedAction, button: HTMLElement) {
    const before = data(), project = props.projectId
    if (!project || !actions().includes(item) || !liveNavigation(item)) {
      setStale(true)
      return
    }
    const current = await orchestrationClient.read(before.session_id, lifetime.signal).catch(() => undefined)
    if (lifetime.signal.aborted || !button.isConnected || data() !== before || props.projectId !== project) return
    const scope = current?.scoped_actions_v2
    if (!current || current.session_id !== before.session_id || current.created_at !== before.created_at ||
        !liveNavigation(item) || scope?.project_id !== project || !scope.items.some(target =>
          target.reference === item.reference && target.target_kind === item.target_kind &&
          target.target_id === item.target_id && target.action === item.action &&
          target.responsible === item.responsible && target.allowed === item.allowed && liveNavigation(target))) {
      setStale(true)
      return
    }
    setStale(false)
    if (item.target_kind === "worker") props.onProjectSession?.(item.target_id, project)
    else props.onProjectBoard?.(button, item.target_id)
  }
  async function open(item: Observation, button: HTMLElement) {
    const before = data(), project = props.projectId
    const link = route(before, project, item)
    if (!project || !link) return
    const current = await orchestrationClient.read(before.session_id, lifetime.signal).catch(() => undefined)
    if (!button.isConnected || data() !== before || props.projectId !== project) return
    const refreshed = current && route(current, project, item)
    if (!current || current.session_id !== before.session_id || current.created_at !== before.created_at
      || current.scoped_actions_v2 || !refreshed || refreshed.session_id !== link.session_id || refreshed.ticket_id !== link.ticket_id) {
      setStale(true)
      return
    }
    setStale(false)
    if (link.session_id) props.onProjectSession?.(link.session_id, project)
    else if (link.ticket_id) props.onProjectBoard?.(button, link.ticket_id)
  }
  const wait = () => data().wait
  const plans = createMemo(() => {
    const active = wait()?.until
    const { last_wait: last, delivery, delivery_targets: targets } = data()
    const groups: { source: string, request: Until, observations: string[], receipt?: Receipt }[] = []
    const activeReceipt = active?.delivery_task ? targets?.find(row => sameDelivery(active, row.request)) : undefined
    if (active) groups.push({ source: "active", request: active, observations: [], receipt: activeReceipt })
    if (!active && last && (!delivery || last.request.delivery === false))
      groups.push({ source: "last", request: last.request, observations: last.observations, receipt: last })
    if (delivery && !delivery.request.delivery_task && (!active?.delivery || active.delivery_task))
      groups.push({ source: "delivery", request: delivery.request, observations: delivery.observations, receipt: delivery })
    for (const [index, target] of (targets ?? []).entries()) {
      if (target === activeReceipt) continue
      groups.push({ source: "target-" + index, request: target.request, observations: target.observations, receipt: target })
    }
    const order = new Map(groups.map(({ request }) => [request.delivery_task, 0]))
    let sequence = 0
    for (const id of order.keys()) order.set(id, sequence++)
    groups.sort((a, b) => order.get(a.request.delivery_task)! - order.get(b.request.delivery_task)!)
    return groups
  })
  const status = () => deliveryStates[data().delivery_status]
  const conditionLabel = (request: Until, kind: string) => {
    if (request.delivery_v3?.source.provider === "gitlab") {
      if (kind === "pr_created" || kind === "change_created") return text("org_mr_created")
      if (kind === "pr_merged" || kind === "change_merged") return text("org_mr_merged")
    }
    return text(Object.hasOwn(conditions, kind) ? conditions[kind as keyof typeof conditions] : "org_condition")
  }
  const resultLabel = (result: string) => text(result === "satisfied" ? "org_met" :
    Object.hasOwn(reasons, result) ? reasons[result as keyof typeof reasons] : "org_unavailable")
  const conditionTitle = (request: Until, item: Observation) =>
    conditionLabel(request, item.kind) + (request.delivery_v3 ? "" : " · " + label(data(), props.projectId, item))
  const dateText = (time?: string) => {
    const date = Date.parse(time ?? "")
    return Number.isFinite(date) ? new Date(date).toLocaleString(locale(), { dateStyle: "short", timeStyle: "short" }) : ""
  }
  const deliveryEvent = (kind: string, result: string, receipt: Receipt | undefined, index: number) => {
    if (result !== "satisfied" || receipt?.timed_out) return
    const closed = kind === "issue_closed"
    if (!closed && kind !== "pr_merged" && kind !== "change_merged") return
    const proof = receipt?.evidence?.[index]
    const at = closed ? proof?.closedAt : proof?.mergedAt
    if (!eventTimestamp(at)) return
    return { at, label: closed ? "org_closed_at" : "org_merged_at" } as const
  }
  const unfinishedTasks = createMemo(() => {
    const { delivery_status, pending_delivery_tasks, delivery_targets } = data()
    if (delivery_status !== "completed_with_open_loops" && delivery_status !== "awaiting_evidence") return []
    if (!Array.isArray(pending_delivery_tasks) || !pending_delivery_tasks.length) return []
    const ids = new Set<string>()
    for (const target of delivery_targets ?? []) {
      const id = target.request.delivery_task
      if (target.satisfied && !target.timed_out && id && pending_delivery_tasks.includes(id)) ids.add(id)
    }
    return [...ids].map(id => text("org_delivery_task_pending", { id }))
  })
  const handoff = createMemo(() => {
    const state = status()
    if (!state) return
    const lines = unfinishedTasks().map(label => "[ ] " + label)
    for (const { source, request, receipt, observations } of plans()) {
      if ((source === "last" || source === "active") && !request.delivery) continue
      if (request.repository || request.delivery_v3) lines.push(requirementTitle(request))
      const environment = deploymentEnvironment(request)
      if (environment) {
        const fields = [text("org_deployment_environment", { id: String(environment) })]
        const deployment = source !== "active" && receipt?.satisfied && !receipt.timed_out &&
          observations[0] === "satisfied" && request.conditions[0]?.target !== "unbound"
          ? receipt.evidence?.[0]?.deployment : undefined
        const job = deployment?.jobId
        if (job && Number.isSafeInteger(job) && job > 0) fields.push(text("org_deployment_job", { id: String(job) }))
        if (eventTimestamp(deployment?.finishedAt)) fields.push(text("org_deployment_finished", { time: deployment.finishedAt }))
        lines.push(fields.join(" · "))
      }
      if (request.conditions[0]?.target === "unbound") lines.push(text("org_awaiting_binding"))
      if (source !== "active" && receipt?.timed_out) lines.push(text("org_expired"))
      for (const [index, item] of request.conditions.entries()) {
        const result = source === "active" ? "pending" : observations[index] ?? "unavailable"
        const detail = receipt?.evidence?.[index]?.detail ?? ""
        const reason = source !== "active" && Object.hasOwn(details, detail) ? text(details[detail as keyof typeof details]) : ""
        const check = result === "satisfied" ? "[x]" : "[ ]"
        // Keep the original instant and offset when sharing across time zones.
        const event = deliveryEvent(item.kind, result, receipt, index)
        const time = event && text(event.label, { time: event.at })
        lines.push([check + " " + conditionTitle(request, item), resultLabel(result), reason, time].filter(Boolean).join(" · "))
      }
    }
    if (lines.length) return [text("org_responsible", { id: data().session_id }), text(state.label), ...lines].join("\n")
  })
  const next = () => {
    const key = data().next_action
    return Object.hasOwn(steps, key) ? steps[key as keyof typeof steps] : undefined
  }
  const deadline = createMemo(() => {
    const date = Date.parse(wait()?.next_deadline ?? "")
    return Number.isFinite(date) ? new Date(date).toLocaleString(locale(), { dateStyle: "short", timeStyle: "short" }) : null
  })
  const visible = () => !!data().process_v1 || actions().length > 0 || props.resumed || wait() || data().last_wait || next() || data().ready.length > 0 || data().blocked.length > 0 || !!status()
  return <Show when={visible()}>
    <div class="min-w-0 space-y-1.5 py-2 text-xs [overflow-wrap:anywhere]" data-orchestration>
      <div class="flex flex-wrap items-center justify-between gap-1">
        <h4 class="font-semibold">{text("org_delivery")}</h4>
        <button type="button" class="rounded px-1 py-1 text-primary hover:underline focus-visible:ring-2" onClick={() => props.refresh()}>{text("refresh_aee88743")}</button>
      </div>
      <p class="text-muted-foreground">{text("org_responsible", { id: data().session_id })}</p>
      <Show when={status()}>{state =>
        <p role="status" aria-label={text("org_delivery")} class={`flex items-start gap-2 rounded-md px-2 py-1.5 font-medium ${state().tone}`}>
          <Dynamic component={state().icon} class="mt-px size-3.5 shrink-0" aria-hidden="true" />
          <span class="min-w-0">
            {text(state().label)}
            <For each={unfinishedTasks()}>{label => <span class="block font-normal">{label}</span>}</For>
          </span>
        </p>
      }</Show>
      <Show when={handoff()}>{(summary) =>
        <details data-delivery-handoff>
          <summary class="cursor-pointer py-1 text-primary">{text("org_handoff")}</summary>
          <textarea class="mt-1 w-full rounded border border-border bg-transparent p-2 font-mono" rows={8}
            aria-label={text("org_handoff")} readonly value={summary()} onFocus={event => event.currentTarget.select()} />
        </details>
      }</Show>
      <Show when={data().process_v1}>{plan =>
        <Process plan={plan()} snapshot={data()} />
      }</Show>
      <Show when={actions().length}>
        <ul class="space-y-1.5">
          <For each={actions()} keyed={item => item.reference}>{item =>
            <li data-scoped-action={item().action} class="flex flex-wrap items-center justify-between gap-x-2">
              <span class="min-w-0"><strong>{item().display}</strong> · {actionText(item())}</span>
              <Show when={item().reference && (item().target_kind === "worker" ? props.onProjectSession : props.onProjectBoard)}>
                <button type="button" class="py-1 text-primary hover:underline focus-visible:ring-2"
                  onClick={event => void navigate(item(), event.currentTarget)}>
                  {text(item().target_kind === "worker" ? "org_open_worker" : "org_open_ticket")}
                </button>
              </Show>
            </li>
          }</For>
        </ul>
      </Show>
      <div role="status">
      <Show when={props.resumed && !wait()}><p>{text("org_resumed", { ids: props.resumed })}</p></Show>
      <Show when={wait()}>{(pending) => <>
        <Show when={pending().reason === "children" || pending().reason === "process"}>
          <p>{text(pending().reason === "children" ? "org_children" : "org_process")}</p>
        </Show>
        <p>{text("org_elapsed", { count: Math.floor(pending().elapsed_seconds) })}</p>
        <Show when={!pending().until}><p class="font-mono">{waiting(data(), props.projectId)}</p></Show>
        <Show when={deadline()}>{(time) => <p class="text-muted-foreground">{text("org_deadline", { time: time() })}</p>}</Show>
      </>}</Show>
      </div>
      <For each={plans()} keyed={group => group.source}>{group => {
        const request = () => group().request
        const checked = () => dateText(group().receipt?.observed_at)
        const expired = () => group().source !== "active" && group().receipt?.timed_out
          && (group().source !== "last" || !wait())
        const environment = () => deploymentEnvironment(request())
        const deployment = () => group().receipt?.evidence?.[0]?.deployment
        return <>
        <Show when={request().repository || request().delivery_v3}>
          <p class="pt-3 font-mono font-medium" data-delivery-target={request().delivery_v3?.id}>{requirementTitle(request())}</p>
        </Show>
        <Show when={environment()}>{env =>
          <p class="text-muted-foreground">
            {text("org_deployment_environment", { id: String(env()) })}
            <Show when={deployment()?.jobId}>{job => " · " + text("org_deployment_job", { id: String(job()) })}</Show>
            <Show when={dateText(deployment()?.finishedAt)}>{time => " · " + text("org_deployment_finished", { time: time() })}</Show>
          </p>
        }</Show>
        <Show when={tokenFor(request())}>{token =>
          <button type="button" disabled={!!refreshing()} class="py-1 text-primary hover:underline focus-visible:ring-2"
            onClick={() => void recheck(request())}>{text(refreshing() === token() ? "org_checking" : "org_recheck")}</button>
        }</Show>
        <Show when={request().delivery_v3 && request().conditions[0]?.target === "unbound"}>
          <p class="text-muted-foreground">{text("org_awaiting_binding")}</p>
        </Show>
        <Show when={request().delivery_v3 && request().conditions[0]?.target !== "unbound" && !expired() && checked()}>
          {time => <p class="text-muted-foreground">{text("org_observed", { time: time() })}</p>}
        </Show>
        <Show when={expired()}><p class="text-muted-foreground">{text("org_expired")}</p></Show>
        <ul class="space-y-1"><For each={request().conditions} keyed={(item) => item.kind + "/" + item.target}>{(item, index) => {
          const observed = () => group().source === "active" ? "pending" : group().observations[index()] ?? "unavailable"
          const proof = () => group().receipt?.evidence?.[index()]
          const detail = () => proof()?.detail ?? ""
          const eventTime = createMemo(() => deliveryEvent(item().kind, observed(), group().receipt, index()))
          return <li class="flex flex-wrap justify-between gap-x-2 gap-y-0.5">
            <span>{conditionTitle(request(), item())}</span>
            <Show when={!data().scoped_actions_v2 && route(data(), props.projectId, item())}>{(link) =>
              <Show when={link().session_id ? props.onProjectSession : props.onProjectBoard}>
                <button type="button" class="text-primary hover:underline focus-visible:ring-2"
                  onClick={event => void open(item(), event.currentTarget)}>
                  {text(link().session_id ? "org_open_worker" : "org_open_ticket")}
                </button>
              </Show>
            }</Show>
            <span class="text-muted-foreground">{resultLabel(observed())}</span>
            <Show when={eventTime()}>{event =>
              <time datetime={event().at} class="w-full text-muted-foreground">{text(event().label, { time: dateText(event().at) })}</time>
            }</Show>
            <Show when={Object.hasOwn(details, detail())}><span class="w-full text-muted-foreground">{text(details[detail() as keyof typeof details])}</span></Show>
          </li>
        }}</For></ul>
      </>}}</For>
      <Show when={failed()}><p role="alert">{text("org_recheck_failed")}</p></Show>
      <Show when={stale()}><p role="alert">{text("org_target_changed")}</p></Show>
      <Show when={data().progress?.stalled}><p class="text-destructive">{text("org_stalled", { count: data().progress!.no_progress_iterations })}</p></Show>
      <Show when={data().ready.length > 0}><p>{text("org_ready")} · {data().ready.join(", ")}</p></Show>
      <For each={data().blocked} keyed={(item) => item.id}>{(item) => <p>
        {item().id} · {text(Object.hasOwn(blockers, item().reason) ? blockers[item().reason as keyof typeof blockers] : "org_blocked")}
        {item().waiting_on.length ? " · " + item().waiting_on.join(", ") : ""}
      </p>}</For>
      <Show when={next()}>{(step) => <p class="text-muted-foreground">{text(step())}</p>}</Show>
    </div>
  </Show>
}

export function Orchestration(props: Navigation & { session: ChatItem }) {
  const [snapshot, setSnapshot] = createSignal<Snapshot | undefined>()
  const text = createUiText()
  const [resumed, setResumed] = createSignal("")
  let recent: { id: string, birth: string, project?: string | null, targets: string } | undefined
  const [retry, setRetry] = createSignal(false)
  const [revision, refresh] = createSignal(0)
  const binding = createMemo(() => JSON.stringify([props.projectId, props.session.id, props.session.createdAtExact ?? props.session.createdAt,
    props.session.activity, props.session.isRunning, props.session.lastRunStatus, props.session.runningChildCount, revision()]))
  createEffect(binding, () => {
    const controller = new AbortController()
    const id = props.session.id, birth = props.session.createdAtExact
    let timer: ReturnType<typeof setTimeout> | undefined
    setSnapshot(undefined)
    setRetry(false)
    setResumed("")
    if (recent?.id !== id || recent.project !== props.projectId) recent = undefined
    let failures = 0
    const read = async () => {
      let data: Snapshot | undefined
      try {
        data = await orchestrationClient.read(id, controller.signal)
      } catch {
        if (controller.signal.aborted) return
        setSnapshot(undefined)
        setRetry(true)
        if (++failures <= 3) timer = setTimeout(read, 5000 * 2 ** (failures - 1))
        return
      }
      if (controller.signal.aborted) return
      failures = 0
      setRetry(false)
      if (!data || data.session_id !== id || (data.scoped_actions_v2 && data.scoped_actions_v2.project_id !== props.projectId) || (birth && Date.parse(birth) !== Date.parse(data.created_at))) {
        setSnapshot(undefined)
        return
      }
      if (data.wait) {
        recent = { id, birth: data.created_at, project: props.projectId, targets: waiting(data, props.projectId) }
        setResumed("")
      } else if (recent?.id === id && recent.birth === data.created_at) {
        setResumed(recent.targets)
        recent = undefined
      }
      setSnapshot(data)
      if (data.wait || props.session.isRunning ||
          data.delivery_targets?.some(row => row.request.delivery_v3?.background && !row.timed_out &&
            row.observations.includes("pending") && row.observations.every(v => v === "pending" || v === "satisfied")) ||
          data.scoped_actions_v2?.items.some(item => item.action === "wait_for_change" || item.action === "route_input")) timer = setTimeout(read, 15000)
    }
    void read()
    return () => { controller.abort(); clearTimeout(timer) }
  })
  return <>
    <Show when={retry()}>
      <button data-orchestration-retry type="button" class="text-xs text-primary hover:underline" onClick={() => refresh(value => value + 1)}>
        {text("org_delivery")} · {text("retry_b8784c8d")}
      </button>
    </Show>
    <Show when={snapshot()?.session_id === props.session.id && snapshot()}>{(data) =>
      <Details data={data()} resumed={resumed()} projectId={props.projectId} onProjectSession={props.onProjectSession} onProjectBoard={props.onProjectBoard} refresh={() => refresh(value => value + 1)} />
    }</Show>
  </>
}
