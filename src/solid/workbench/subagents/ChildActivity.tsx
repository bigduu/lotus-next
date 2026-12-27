import { Dynamic } from "@solidjs/web"
import { createMemo, createSignal, For, Show, untrack } from "solid-js"
import { ChevronRight } from "@lucide/solid"
import { cn } from "@/lib/utils"
import type { PublicActorSnapshotNode } from "@services/chat/actorSnapshot"
import type { ActorTreeNode } from "@services/chat/actorTreeView"
import type { ChildToolCall } from "@services/chat/childActivity"

import { presentTool } from "../../chat/history/toolPresentation"
import { createUiLocale, createUiText } from "../../shell/uiText"

import { actorLifecycleLabel } from "./actorLabels"
import { createChildActivity } from "./createChildActivity"

export interface ActivityProps {
  child: ActorTreeNode
  node: PublicActorSnapshotNode | undefined
  unconfirmed: boolean
  expandedChildren: Set<string>
}

function ToolRow(props: { call: ChildToolCall; running: boolean }) {
  const text = createUiText()
  const locale = createUiLocale()
  const tool = createMemo(() => {
    locale()
    return presentTool({ toolName: props.call.label })
  })
  const status = () => {
    if (props.call.status === "failed") return text("failed_28384d7a")
    if (props.call.status === "completed") return text("completed_f28461bb")
    return text(props.running ? "running_1f0eb99b" : "unconfirmed_c098e854")
  }
  return (
    <details class="relative" data-child-tool={props.call.status === "running" && !props.running ? "unconfirmed" : props.call.status}>
      <summary class="flex min-h-9 cursor-pointer list-none items-center gap-2 rounded-md px-1 hover:bg-accent" style={{ "scroll-margin": "0.5rem" }}>
        <span class="grid size-6 shrink-0 place-items-center rounded-full bg-muted text-muted-foreground">
          <Dynamic component={tool().icon} class="size-3.5" aria-hidden="true" />
        </span>
        <span class="min-w-0 flex-1 truncate">{props.call.label === "Tool" ? text("tool_5ca6730d") : tool().label}</span>
        <span class={cn("subagent-tool-state truncate", props.call.status === "failed" ? "text-destructive"
          : props.call.status === "running" && props.running ? "text-primary" : "text-muted-foreground")}>{status()}</span>
        <ChevronRight class="file-disclosure size-3 shrink-0" aria-hidden="true" />
      </summary>
      <div class="flex gap-2 px-6 py-2 text-muted-foreground">
        <code>{props.call.label}</code>
        <Show when={props.call.duration_ms !== null}>
          {text("child_tool_elapsed", { ms: props.call.duration_ms })}
        </Show>
      </div>
    </details>
  )
}

export function ChildActivityStrip(props: ActivityProps & { streaming: boolean; pendingApproval?: boolean }) {
  const text = createUiText()
  const locale = createUiLocale()
  const activity = createChildActivity(() => props.node)
  const [expanded, setExpanded] = createSignal(untrack(() => props.expandedChildren.has(props.child.actorId)))
  const running = () => !props.unconfirmed && !activity.disconnected() && props.child.lifecycle === "running"
  const calls = createMemo(() => activity.value()?.calls ?? [])
  const latest = createMemo(() => calls().findLast(call => call.status === "running")?.label)
  const summary = createMemo(() => {
    locale()
    if (activity.disconnected()) return text("connection_lost_reconnecting_7ea3f97f")
    if (props.unconfirmed) return text("unconfirmed_c098e854")
    if (props.pendingApproval) return text("subagent_pending_approval")
    const status = actorLifecycleLabel(props.child, text)
    if (!running()) return status
    const label = latest()
    const detail = label ? (label === "Tool" ? text("tool_5ca6730d") : presentTool({ toolName: label }).label)
      : props.streaming ? text("side_chat_answering") : text("child_waiting_output")
    return status + " · " + detail
  })
  const showActivity = (next: boolean) => {
    if (next) props.expandedChildren.add(props.child.actorId)
    else props.expandedChildren.delete(props.child.actorId)
    setExpanded(next)
  }
  const sectionClass = (selected: boolean) => cn(
    "subagent-section flex min-h-10 min-w-0 items-center gap-1.5 text-left font-medium focus-visible:ring-2 focus-visible:ring-ring",
    selected ? "subagent-current" : "text-muted-foreground hover:text-foreground",
  )
  return (
    <div class="subagent-activity mx-3 grid shrink-0 items-center gap-x-3 border-b text-xs">
      <div data-child-activity="" class="contents">
        <button type="button" aria-expanded={expanded() ? "true" : "false"} onClick={() => showActivity(!expanded())}
          class={sectionClass(expanded())}>
          <span class="wrap-anywhere">{text("activity_f98dfe0b")}</span>
          <Show when={calls().length > 0}><span class="rounded-md bg-muted px-1.5 tabular-nums">{calls().length}{activity.value()?.truncated ? "+" : ""}</span></Show>
        </button>
        <span role="status" data-child-summary="" class="min-w-0 truncate text-right text-muted-foreground" title={summary()}>
          <span class={cn("subagent-dot size-1.5 rounded-full", props.pendingApproval ? "bg-amber-500" : running() ? "subagent-live" : "bg-muted-foreground")} aria-hidden="true" />
          {summary()}
        </span>
        <Show when={expanded()}>
          <div data-child-tool-list="" class="overflow-auto overscroll-contain border-t p-2">
            <Show when={calls().length > 0} fallback={<p class="px-1 py-3 text-muted-foreground">{text("child_no_activity")}</p>}>
              <For each={calls()} keyed={call => call.id}>{call => <ToolRow call={call()} running={running()} />}</For>
            </Show>
          </div>
        </Show>
      </div>
      <button type="button" data-child-messages="" aria-pressed={expanded() ? "false" : "true"} onClick={() => showActivity(false)}
        class={cn("wrap-anywhere", sectionClass(!expanded()))}>{text("subagent_messages")}</button>
    </div>
  )
}
