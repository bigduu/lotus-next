import { createEffect, createMemo, createSignal, For, Show } from "solid-js"
import { orchestrationClient, type Orchestration as Snapshot } from "@services/chat/orchestration"
import type { ChatItem } from "@shared/types/chatMessages"
import { createUiLocale, createUiText } from "../../shell/uiText"

const conditions = {
  task_ready: "org_task_ready", task_completed: "org_task_completed", child_completed: "org_child_completed",
  process_exited: "org_process_exited", process_succeeded: "org_process_succeeded", ticket_accepted: "org_ticket_accepted",
  approval_resolved: "org_approval_resolved", pr_created: "org_pr_created", ci_passed: "org_ci_passed",
  review_passed: "org_review_passed", pr_merged: "org_pr_merged", issue_closed: "org_issue_closed",
} as const
const steps = { advance_ready: "org_advance", change_strategy: "org_strategy", await_event: "org_resume", verify_evidence: "org_verify", resolve_blocker: "org_unblock" } as const
const blockers = { dependency: "org_dependency", user_input: "org_wait_user", external: "org_external", tool_failure: "org_tool_failed" } as const
const reasons = { failed: "org_failed", unavailable: "org_unavailable", revision_changed: "org_new_revision", pending: "org_pending" } as const

function Details(props: { data: Snapshot, resumed: string, refresh: () => void }) {
  const text = createUiText()
  const locale = createUiLocale()
  const data = () => props.data
  const wait = () => data().wait
  const plan = () => wait()?.until ?? data().delivery?.request ?? data().last_wait?.request
  const status = () => data().delivery_status
  const next = () => {
    const key = data().next_action
    return Object.hasOwn(steps, key) ? steps[key as keyof typeof steps] : undefined
  }
  const deadline = createMemo(() => {
    const date = Date.parse(wait()?.next_deadline ?? "")
    return Number.isFinite(date) ? new Date(date).toLocaleString(locale(), { dateStyle: "short", timeStyle: "short" }) : null
  })
  const visible = () => props.resumed || wait() || data().last_wait || next() || data().ready.length > 0 || data().blocked.length > 0 || status() !== "untracked"
  return <Show when={visible()}>
    <div class="min-w-0 space-y-1.5 border-l-2 border-border pl-2 text-xs [overflow-wrap:anywhere]" data-orchestration>
      <div class="flex flex-wrap items-center justify-between gap-1">
        <h4 class="font-semibold">{text("org_delivery")}</h4>
        <button type="button" class="rounded px-1 py-1 text-primary hover:underline focus-visible:ring-2" onClick={() => props.refresh()}>{text("refresh_aee88743")}</button>
      </div>
      <p class="text-muted-foreground">{text("org_responsible", { id: data().session_id })}</p>
      <Show when={status() !== "untracked"}>
        <p class="font-medium">{text(status() === "verified" ? "org_verified" : status() === "completed_with_open_loops" ? "org_open" : "org_missing")}</p>
      </Show>
      <div role="status">
      <Show when={props.resumed && !wait()}><p>{text("org_resumed", { ids: props.resumed })}</p></Show>
      <Show when={wait()}>{(pending) => <>
        <Show when={pending().reason === "children" || pending().reason === "process"}>
          <p>{text(pending().reason === "children" ? "org_children" : "org_process")}</p>
        </Show>
        <p>{text("org_elapsed", { count: Math.floor(pending().elapsed_seconds) })}</p>
        <Show when={!pending().until}><p class="font-mono">{pending().waited_on.join(", ")}</p></Show>
        <Show when={deadline()}>{(time) => <p class="text-muted-foreground">{text("org_deadline", { time: time() })}</p>}</Show>
      </>}</Show>
      </div>
      <Show when={!wait() && data().last_wait?.timed_out}><p>{text("org_expired")}</p></Show>
      <Show when={plan()}>{(request) => <>
        <Show when={request().repository}><p class="font-mono text-muted-foreground">{[request().repository, request().base, request().head?.slice(0, 8)].filter(Boolean).join(" · ")}</p></Show>
        <ul class="space-y-1"><For each={request().conditions} keyed={(item) => item.kind + "/" + item.target}>{(item, index) => {
          const kind = () => item().kind
          const observed = () => wait()?.until ? "pending" : (data().delivery ?? data().last_wait)?.observations[index()] ?? "unavailable"
          return <li class="flex flex-wrap justify-between gap-x-2 gap-y-0.5">
            <span>{text(Object.hasOwn(conditions, kind()) ? conditions[kind() as keyof typeof conditions] : "org_condition")} · {item().target}</span>
            <span class="text-muted-foreground">{text(observed() === "satisfied" ? "org_met" :
              Object.hasOwn(reasons, observed()) ? reasons[observed() as keyof typeof reasons] : "org_unavailable")}</span>
          </li>
        }}</For></ul>
      </>}</Show>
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

export function Orchestration(props: { session: ChatItem }) {
  const [snapshot, setSnapshot] = createSignal<Snapshot | undefined>()
  const text = createUiText()
  const [resumed, setResumed] = createSignal("")
  let recent: { id: string, birth: string, targets: string } | undefined
  const [retry, setRetry] = createSignal(false)
  const [revision, refresh] = createSignal(0)
  const binding = createMemo(() => JSON.stringify([props.session.id, props.session.createdAtExact ?? props.session.createdAt,
    props.session.activity, props.session.isRunning, props.session.lastRunStatus, props.session.runningChildCount, revision()]))
  createEffect(binding, () => {
    const controller = new AbortController()
    const id = props.session.id, birth = props.session.createdAtExact
    let timer: ReturnType<typeof setTimeout> | undefined
    setSnapshot(undefined)
    setRetry(false)
    setResumed("")
    if (recent?.id !== id) recent = undefined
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
      if (!data || data.session_id !== id || (birth && Date.parse(birth) !== Date.parse(data.created_at))) {
        setSnapshot(undefined)
        return
      }
      if (data.wait) {
        recent = { id, birth: data.created_at, targets: data.wait.waited_on.join(", ") }
        setResumed("")
      } else if (recent?.id === id && recent.birth === data.created_at) {
        setResumed(recent.targets)
        recent = undefined
      }
      setSnapshot(data)
      if (data.wait || props.session.isRunning) timer = setTimeout(read, 15000)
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
      <Details data={data()} resumed={resumed()} refresh={() => refresh(value => value + 1)} />
    }</Show>
  </>
}
