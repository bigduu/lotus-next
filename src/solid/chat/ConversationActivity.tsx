import { Gauge, MessageSquare, CirclePlay } from "@lucide/solid"
import { createEffect, createMemo, createSignal, Show } from "solid-js"
import { isApiError } from "@services/api/errors"
import type { SideChatTurn } from "@services/chat/sideChat"
import { isWorkflowRunTerminal, workflowRuns, type WorkflowRunSnapshot } from "@services/workflow/workflowRuns"
import { createUiLocale, createUiText } from "../shell/uiText"

export type ConversationActivityProps = {
  sideChat: SideChatTurn["status"] | null
  pressure: number | null
  workflow: WorkflowRunSnapshot | null
  watchWorkflow: boolean
  onWorkflowUpdate: (id: string, run: WorkflowRunSnapshot | null) => void
  onActivity: (kind: "side-chat" | "workflow" | "usage", event: MouseEvent) => void
}

const sideLabels = {
  running: "side_chat_answering",
  completed: "side_chat_answer_ready",
  stopped: "side_chat_stopped",
  interrupted: "side_chat_interrupted",
  failed: "workflow_run_status_failed",
} as const

// Follow one run already seen in the dialog. There is no list discovery in chat.
function WorkflowActivity(props: Pick<ConversationActivityProps, "watchWorkflow" | "onWorkflowUpdate"> & { run: WorkflowRunSnapshot }) {
  const text = createUiText()
  const [unconfirmed, setUnconfirmed] = createSignal(false)
  const progress = createMemo(() => {
    const steps = props.run.steps.filter(step => step.status !== "skipped")
    return steps.length ? steps.filter(step => step.status === "succeeded").length + " / " + steps.length : ""
  })
  createEffect(() => props.watchWorkflow && props.run, run => {
    if (!run || isWorkflowRunTerminal(run)) {
      setUnconfirmed(false)
      return
    }
    let timer: number | undefined
    let request: AbortController | undefined
    const schedule = () => { timer = window.setTimeout(refresh, 5_000) }
    const refresh = async () => {
      request = new AbortController()
      const { signal } = request
      try {
        const next = await workflowRuns.detail(run.session_id, run.run_id, signal)
        if (signal.aborted) return
        setUnconfirmed(next.last_sequence < run.last_sequence)
        if (next.last_sequence > run.last_sequence) {
          props.onWorkflowUpdate(run.run_id, next)
          return
        }
      } catch (error) {
        if (signal.aborted) return
        if (isApiError(error) && [401, 403, 404].includes(error.status)) {
          props.onWorkflowUpdate(run.run_id, null)
          return
        }
        setUnconfirmed(true)
      }
      schedule()
    }
    const stop = () => {
      window.clearTimeout(timer)
      request?.abort()
    }
    const visibility = () => {
      stop()
      if (!document.hidden) void refresh()
    }
    document.addEventListener("visibilitychange", visibility)
    if (!document.hidden) schedule()
    return () => {
      document.removeEventListener("visibilitychange", visibility)
      stop()
    }
  })
  return <>
    <CirclePlay aria-hidden="true" />
    <span class="truncate text-foreground">{text("workflow_c71d0bca")}</span>
    <Show when={!unconfirmed()} fallback={<span>{text("plugin_connection_unknown")}</span>}>
      <Show when={props.run.status === "running"}><span class="activity-pulse" aria-hidden="true" /></Show>
      <span class="truncate">{text(`workflow_run_status_${props.run.status}`)}</span>
      <Show when={progress()}><span>{progress()}</span></Show>
    </Show>
  </>
}

export function ConversationActivity(props: ConversationActivityProps) {
  const text = createUiText()
  const locale = createUiLocale()
  return (
    <div class="conversation-activity">
      <Show when={props.workflow}>{run =>
        <button type="button" data-result="workflow" aria-haspopup="dialog"
          title={text("workflow_run_title") + " · " + run().workflow_id} onClick={event => props.onActivity("workflow", event)}>
          <WorkflowActivity run={run()} watchWorkflow={props.watchWorkflow} onWorkflowUpdate={props.onWorkflowUpdate} />
        </button>}
      </Show>
      <Show when={props.sideChat}>{status =>
        <button type="button" data-result="side-chat" onClick={event => props.onActivity("side-chat", event)}>
          <MessageSquare aria-hidden="true" />
          <span class="truncate text-foreground">{text("side_chat_title")}</span>
          <Show when={status() === "running"}><span class="activity-pulse" aria-hidden="true" /></Show>
          <span class="truncate">{text(sideLabels[status()])}</span>
        </button>}
      </Show>
      <Show when={props.pressure}>{percent =>
        <button type="button" data-result="capacity" onClick={event => props.onActivity("usage", event)}>
          <Gauge aria-hidden="true" class="text-amber-500" />
          <span class="truncate text-foreground">{text("usage_window")}</span>
          <span>{text("usage_estimate", { percent: percent().toLocaleString(locale(), { maximumFractionDigits: 1 }) + "%" })}</span>
        </button>}
      </Show>
    </div>
  )
}
