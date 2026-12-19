import { Dynamic } from "@solidjs/web"
import { createMemo, createSignal, For, Show, untrack } from "solid-js"
import { ChevronDown, ChevronRight } from "@lucide/solid"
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
    <details class="border-b border-border/60 last:border-0" data-child-tool={props.call.status === "running" && !props.running ? "unconfirmed" : props.call.status}>
      <summary class="flex cursor-pointer list-none items-center gap-2 rounded px-1 py-1.5 ring-inset focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
        <Dynamic component={tool().icon} class="size-3.5 shrink-0" aria-hidden="true" />
        <span class="min-w-0 flex-1 truncate">{props.call.label === "Tool" ? text("tool_5ca6730d") : tool().label}</span>
        <span class={cn("shrink-0", props.call.status === "failed" ? "text-destructive" : "text-muted-foreground")}>{status()}</span>
        <ChevronRight class="file-disclosure size-3 shrink-0" aria-hidden="true" />
      </summary>
      <div class="flex gap-2 px-6 pb-2 text-muted-foreground">
        <code>{props.call.label}</code>
        <Show when={props.call.duration_ms !== null}>
          {text("child_tool_elapsed", { ms: props.call.duration_ms })}
        </Show>
      </div>
    </details>
  )
}

export function ChildActivityStrip(props: ActivityProps & { streaming: boolean }) {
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
    const status = actorLifecycleLabel(props.child, text)
    if (!running()) return status
    const label = latest()
    const detail = label ? (label === "Tool" ? text("tool_5ca6730d") : presentTool({ toolName: label }).label)
      : props.streaming ? text("side_chat_answering") : text("child_waiting_output")
    return status + " · " + detail
  })
  const toggle = () => {
    const next = !expanded()
    if (next) props.expandedChildren.add(props.child.actorId)
    else props.expandedChildren.delete(props.child.actorId)
    setExpanded(next)
  }
  return (
    <div data-child-activity="" class="shrink-0 border-b px-3 text-xs">
      <div class="flex h-9 min-w-0 items-center gap-2">
        <span class={cn("size-1.5 shrink-0 rounded-full", running() ? "bg-primary" : "bg-muted-foreground")} aria-hidden="true" />
        <span role="status" data-child-summary="" class="min-w-0 flex-1 truncate" title={summary()}>{summary()}</span>
        <button type="button" aria-expanded={expanded() ? "true" : "false"} onClick={toggle}
          class="flex shrink-0 items-center gap-1 rounded px-1.5 py-1 text-muted-foreground hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring">
          {text("activity_f98dfe0b")}
          <Show when={calls().length > 0}><span class="tabular-nums">{calls().length}{activity.value()?.truncated ? "+" : ""}</span></Show>
          <ChevronDown class={cn("size-3", expanded() && "rotate-180")} aria-hidden="true" />
        </button>
      </div>
      <Show when={expanded()}>
        <div data-child-tool-list="" style={{ height: "min(8rem, 22dvh)" }} class="overflow-auto overscroll-contain pb-2">
          <Show when={calls().length > 0} fallback={<p class="px-1 py-3 text-muted-foreground">{text("child_no_activity")}</p>}>
            <For each={calls()} keyed={call => call.id}>{call => <ToolRow call={call()} running={running()} />}</For>
          </Show>
        </div>
      </Show>
    </div>
  )
}
