import { createSignal, For, onCleanup, Show } from "solid-js"
import { Dialog, DialogContent, DialogTitle } from "../ui/dialog"
import { phases, priorities, taskPayload, type TaskChange } from "../chat/taskPlan"
import type { TaskDecision } from "@services/chat/taskApprovals"
import { ApprovalPresentation } from "../chat/interactions/ApprovalPresentation"
import type { TaskRequests, TaskTarget, TaskReview } from "../chat/taskRequests"
import type { MarkdownText } from "./text"

export type RequestIntent = { target: TaskTarget; kind: TaskChange["kind"] }

export function TaskRequestDialog(props: {
  intent: RequestIntent
  requests: TaskRequests
  text: MarkdownText
  close: () => void
}) {
  const { target, kind } = props.intent
  const item = target.item
  const [approach, setApproach] = createSignal(item.active_form ?? "")
  const [priority, setPriority] = createSignal<string>(item.priority ?? "medium")
  const [phase, setPhase] = createSignal<string>(item.phase ?? "execution")
  const [error, setError] = createSignal<"failed" | "stale" | "unconfirmed">()
  const [review, setReview] = createSignal<TaskReview>()
  const [sending, setSending] = createSignal(false)
  const change = (): TaskChange => kind === "retry" ? { kind } :
    { kind, approach: approach(), phase: phase(), priority: priority() }
  const valid = () => taskPayload(item, target.version, change()) !== null
  const tooLong = () => new TextEncoder().encode(approach().trim()).length > 512
  let submitting = false
  let mounted = true
  let panel: HTMLDivElement | undefined
  let expiry: ReturnType<typeof setTimeout> | undefined
  onCleanup(() => { mounted = false; clearTimeout(expiry) })
  function close() {
    mounted = false
    props.close()
  }
  async function submit() {
    if (!mounted || submitting || review() || error() || !valid()) return
    submitting = true
    setSending(true)
    const result = await props.requests.submit(target, change(), () => mounted)
    if (!mounted) return
    submitting = false
    setSending(false)
    if (typeof result === "string") setError(result)
    else {
      panel?.focus({ preventScroll: true })
      setReview(result)
      expiry = setTimeout(() => setError("stale"), Math.max(0, result.expires - Date.now()))
    }
  }
  async function decide(request: TaskReview, choice: TaskDecision) {
    if (!mounted || submitting || error() || review() !== request) return
    submitting = true
    clearTimeout(expiry)
    setSending(true)
    const result = await request.decide(choice)
    if (!mounted) return
    if (result === "unconfirmed" || result === "stale") {
      setSending(false)
      setError(result)
    } else close()
  }
  return <Dialog open onOpenChange={open => { if (!open && !sending()) close() }}>
    <DialogContent class="task-request" closeLabel={props.text("close_3fd47edc")} dismissable={!sending()}
      ref={(node: HTMLDivElement) => { panel = node }} tabIndex={-1}
      onOpenAutoFocus={(event: Event) => { event.preventDefault(); panel?.focus({ preventScroll: true }) }}>
      <DialogTitle>{props.text(kind === "retry" ? "task_retry" : "task_edit")}</DialogTitle>
      <div class="task-request-target"><strong>{item.description}</strong><br />
        <bdi>{item.id}</bdi> · {props.text("task_revision", { v0: String(target.version) })}</div>
      <Show when={review()} keyed fallback={<>
        <Show when={kind === "edit"} fallback={
          <>
            <Show when={item.active_form}><div>{props.text("task_approach")} · {item.active_form}</div></Show>
            <For each={Array.isArray(item.blockers) ? item.blockers : []}>{blocker =>
              <Show when={typeof blocker?.summary === "string"}><div>{props.text("task_view_blocker")} · {blocker.summary}</div></Show>
            }</For>
          </>
        }>
          <label>{props.text("task_approach")}
            <textarea value={approach()} rows={3} disabled={sending()} onInput={e => setApproach(e.currentTarget.value)} />
          </label>
          <Show when={tooLong()}><div role="alert">{props.text("task_approach_limit")}</div></Show>
          <div class="task-request-fields">
            <label>{props.text("task_priority")}
              <select data-task-priority="" disabled={sending()} value={priority()} onChange={e => setPriority(e.currentTarget.value)}>
                <For each={priorities}>{value => <option value={value}>{props.text(`task_priority_${value}`)}</option>}</For>
              </select>
            </label>
            <label>{props.text("task_phase")}
              <select disabled={sending()} value={phase()} onChange={e => setPhase(e.currentTarget.value)}>
                <For each={phases}>{value => <option value={value}>{props.text(`task_phase_${value}`)}</option>}</For>
              </select>
            </label>
          </div>
        </Show>
        <p>{props.text(kind === "edit" ? "task_edit_hint" : "task_retry_hint")}</p>
        <footer>
          <button type="button" disabled={sending()} onClick={close}>{props.text("cancel_2cd0f3be")}</button>
          <button type="button" data-task-submit="" disabled={!valid() || sending() || !!error()} onClick={() => void submit()}>
            {props.text(sending() ? "submitting_26ef00b7" : "task_send_request")}
          </button>
        </footer>
      </>}>{request =>
        <ApprovalPresentation title={props.text("task_review_title")} disabled={sending() || !!error()}
          actions={[
            { id: "deny_once", label: props.text("deny_once_29b8bbf3"), onSelect: () => void decide(request, "deny_once") },
            { id: "allow_once", label: props.text("allow_once_390dd1fc"), onSelect: () => void decide(request, "allow_once") },
          ]}>
          <div class="whitespace-pre-wrap" dir="auto">{request.summary}</div>
          <p>{props.text("task_review_expiry", { v0: new Date(request.expires).toLocaleTimeString() })}</p>
        </ApprovalPresentation>}
      </Show>
      <Show when={error()}>{code => <div role="alert">{props.text(`task_request_${code()}`)}</div>}</Show>
    </DialogContent>
  </Dialog>
}
