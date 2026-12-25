import "./process-activity.css"
import { Brain, ChevronRight, Info, Terminal } from "@lucide/solid"
import type { ComponentProps, JSX } from "@solidjs/web"
import { createEffect, createMemo, createSignal, createUniqueId, For, lazy, Loading, Match, omit, onSettled, Show, Switch } from "solid-js"

import { motionTiming } from "@shared/theme/motion"
import { cn } from "@/lib/utils"
import { agentClient } from "@services/chat/AgentService"
import { validBackgroundCommandIdentity } from "@services/chat/backgroundCommand"
import type { RuntimeNoticeInfo } from "@/lib/chat/runtimeNotices"
import { isDeliveredMessage } from "@shared/types/chatMessages"

import { createUiText } from "../../shell/uiText"
import { ReplySource } from "../../markdown/library/bindings"
import { MessageBody, userMessageLayout } from "../MessageBody"
import type { SideChatSources } from "./SideChatSourceActions"
import type { createMessageActions } from "../message-actions/createMessageActions"
import { MessageActions, MessageEdit } from "../message-actions/MessageActions"
import {
  formatElapsedDuration, messageRuntimeNotice, messageText, renderItemKey, toolCallCount,
  type DisplayItem, type ProcessItem, type ProcessPart, type RenderItem, type TurnCollapseItem,
} from "./historyProjection"
import { extractProcessBrief } from "./processBrief"
import { ToolActivity, type HistoryDisclosure } from "./ToolActivity"

const TurnResults = lazy(() => import("./TurnResults"), { export: "TurnResults" })

type RowActions = {
  resultWorkspace?: string | null
  disclosure: HistoryDisclosure
  theme: "light" | "dark"
  onOpenLink: (url: string) => void
  onPreviewImage: (url: string) => void
  sideChat?: SideChatSources
  messageActions?: ReturnType<typeof createMessageActions>
  afterProcess?: (key: string) => JSX.Element
  onInspectBackgroundCommand?: (notice: RuntimeNoticeInfo, trigger: HTMLButtonElement) => void
  revealTurnKey?: string
  turnExpanded?: boolean
}

type ReasoningPart = Extract<ProcessPart, { kind: "reasoning" }>
type ToolPart = Extract<ProcessPart, { kind: "tools" }>

function DisclosurePanel(props: ComponentProps<"div"> & { expanded: boolean; trigger: () => HTMLButtonElement }) {
  let panel!: HTMLDivElement
  createEffect(() => props.expanded, (expanded, previous) => {
    // The owner may also close the disclosure directly. Return its internal
    // focus before the browser makes the focused descendant inert.
    if (previous && !expanded && panel.contains(panel.ownerDocument.activeElement)) props.trigger()?.focus({ preventScroll: true })
    panel.toggleAttribute("inert", !expanded)
    panel.setAttribute("aria-hidden", String(!expanded))
  })
  return (
    <div ref={(element) => { panel = element }} data-disclosure-panel="" data-state={props.expanded ? "open" : "closed"}
      class={cn("disclosure-panel", props.class)} {...omit(props, "children", "class", "expanded", "trigger")}>
      <div class="disclosure-panel-clip">{props.children}</div>
    </div>
  )
}

// Mount only while every enclosing disclosure is open. A new occurrence
// gets a fresh request even if the UI reuses the same process row.
function SavedReasoning(props: { sessionId: string; reference: string }) {
  const text = createUiText()
  const [attempt, retry] = createSignal(0)
  const [content, setContent] = createSignal<string | null>()
  createEffect(attempt, () => {
    const controller = new AbortController()
    const { signal } = controller
    setContent(undefined)
    void agentClient.getHistoryReasoning(props.sessionId, props.reference, signal).then(
      (value) => { if (!signal.aborted) setContent(value) },
      () => { if (!signal.aborted) setContent(null) },
    )
    return () => controller.abort()
  })
  return (
    <Show when={content() !== null} fallback={
      <button type="button" class="underline" onClick={() => retry((n) => n + 1)}>{text("retry_b8784c8d")}</button>
    }>
      {content() ?? text("loading_4927a53b")}
    </Show>
  )
}

function Reasoning(props: { part: ReasoningPart; rowKey: string; disclosure: HistoryDisclosure; visible: boolean }) {
  const text = createUiText()
  const id = createUniqueId()
  const open = () => props.disclosure.isOpen(props.rowKey)
  let trigger!: HTMLButtonElement
  return (
    <div class="px-3.5">
      <button ref={(element) => { trigger = element }} type="button" aria-expanded={open() ? "true" : "false"} aria-controls={id} data-reasoning-toggle=""
        onClick={() => props.disclosure.toggle(props.rowKey)}
        class="reasoning-toggle inline-flex items-center gap-1.5 rounded-sm text-xs text-muted-foreground transition-colors hover:text-foreground">
        <Brain class="reasoning-brain size-3.5 shrink-0" aria-hidden="true" />
        <span>{text("reasoning_a62acb18")}</span>
        <ChevronRight aria-hidden="true"
          class={cn("reasoning-chevron size-3.5 transition-transform duration-(--motion-normal) ease-(--motion-ease)", open() && "rotate-90")} />
      </button>
      <DisclosurePanel expanded={open()} trigger={() => trigger}>
        <div id={id} tabindex={open() ? 0 : -1} role="region" aria-label={text("reasoning_a62acb18")}
          class="mb-1.5 mt-1 max-h-32 overflow-y-auto overscroll-contain whitespace-pre-wrap border-l-2 border-border pl-2.5 text-xs leading-relaxed text-muted-foreground [overflow-wrap:anywhere]">
          <Show when={props.visible && open() && props.part.deferred?.reference} keyed fallback={props.part.text}>
            {(reference) => <SavedReasoning sessionId={props.part.deferred!.sessionId} reference={reference} />}
          </Show>
        </div>
      </DisclosurePanel>
    </div>
  )
}

type ToolPreview = { id: string; part: ToolPart }

function hasCall(part: ToolPart, id: string) {
  return part.items.some((message) => "type" in message && message.type === "tool_call"
    && message.toolCalls.some((call) => call.toolCallId === id))
}

function canAnimateProcess() {
  return !document.hidden && document.body.dataset.vdiSafe !== "true" && !window.matchMedia?.("(prefers-reduced-motion: reduce)").matches
}

function ToolHandoff(props: { onFinish: () => void; children: ComponentProps<"div">["children"] }) {
  let element!: HTMLDivElement
  onSettled(() => {
    if (!canAnimateProcess() || typeof element.animate !== "function") {
      props.onFinish()
      return
    }
    const height = `${element.getBoundingClientRect().height}px`
    const animation = element.animate([
      { height, opacity: 1, transform: "translateY(0) scale(1)", offset: 0 },
      { height, opacity: 1, transform: "translateY(0) scale(1)", offset: 0.35 },
      { height: "0px", opacity: 0, transform: "translateY(-12px) scale(0.98)" },
    ], { ...motionTiming(element, "--motion-normal"), fill: "forwards" })
    void animation.finished.then(props.onFinish, () => {})
    return () => animation.cancel()
  })
  return <div ref={(node) => { element = node }} data-process-handoff="" aria-hidden="true"
    style={{ overflow: "hidden", "transform-origin": "top left" }}>{props.children}</div>
}

function ProcessPreview(props: RowActions & { item: ProcessItem; open: boolean }) {
  const current = createMemo<ToolPreview | undefined>(() => {
    if (props.open || !props.item.active) return undefined
    const part = props.item.parts.findLast((entry): entry is ToolPart => entry.kind === "tools" && !!entry.runningCallIds?.size)
    const id = part && [...part.runningCallIds ?? []].at(-1)
    return part && id ? { id, part } : undefined
  })
  const [leaving, setLeaving] = createSignal<ToolPreview>()
  let previous: ToolPreview | undefined
  createEffect(() => [current(), props.open] as const, ([preview, open]) => {
    const old = previous
    previous = preview
    if (open || !canAnimateProcess()) setLeaving(undefined)
    else if (old && old.id !== preview?.id) {
      const part = props.item.parts.findLast((entry): entry is ToolPart => entry.kind === "tools" && hasCall(entry, old.id))
      setLeaving({ id: old.id, part: part ?? old.part })
    }
  })
  return (
    <div class="-mx-3.5">
      <Show when={leaving()} keyed>{(entry) => (
        <ToolHandoff onFinish={() => setLeaving((latest) => latest === entry ? undefined : latest)}>
          <ToolActivity part={entry.part} groupKey={props.item.key} preview previewCallId={entry.id}
            disclosure={props.disclosure} onPreviewImage={props.onPreviewImage} />
        </ToolHandoff>
      )}</Show>
      <Show when={current()}>{(entry) => {
        let element!: HTMLDivElement
        const currentId = createMemo(() => entry().id)
        createEffect(currentId, () => {
          if (!canAnimateProcess() || typeof element.animate !== "function") return
          const animation = element.animate([
            { opacity: 0, transform: "translateY(4px)" },
            { opacity: 1, transform: "translateY(0)" },
          ], motionTiming(element, "--motion-fast"))
          return () => animation.cancel()
        })
        return (
          <div ref={(node) => { element = node }} data-process-current="">
            <ToolActivity part={entry().part} groupKey={props.item.key} active preview previewCallId={entry().id}
              disclosure={props.disclosure} onPreviewImage={props.onPreviewImage} />
          </div>
        )
      }}</Show>
    </div>
  )
}

function Process(props: RowActions & { item: ProcessItem; live?: boolean; deferDetails?: boolean }) {
  const text = createUiText()
  const contentId = createUniqueId()
  const open = () => props.disclosure.isOpen(props.item.key)
  const showDetails = createMemo<boolean>((mounted) => mounted || !props.deferDetails || open())
  let trigger!: HTMLButtonElement
  const count = createMemo(() => toolCallCount([props.item]))
  const label = () => text(props.item.active && props.item.thinking ? "thinking_64088d8c" : "process_activity")
  const toolCountLabel = () => count() > 0 ? text("process_tool_count", { count: count() }) : ""
  const newestReasoning = () => props.item.parts.findLast((part) => part.kind === "reasoning") as ReasoningPart | undefined
  const newestTool = () => props.item.parts.findLast((part) => part.kind === "tools" && !!part.runningCallIds?.size) as ToolPart | undefined
  const brief = createMemo(() => {
    if (props.item.active) {
      const running = props.item.parts.reduce((total, part) =>
        total + (part.kind === "tools" ? part.runningCallIds?.size ?? 0 : 0), 0)
      if (running > 1) return text("concurrent_tools_running", { v0: running })
    }
    const reasoning = extractProcessBrief(newestReasoning()?.text)
    const status = newestTool() ? undefined : props.item.status ?? undefined
    if (props.item.active && props.item.thinking && !reasoning && !status?.trim()) return label()
    const progress = extractProcessBrief(status) || toolCountLabel()
    return props.item.active && !props.item.thinking ? progress || reasoning || label() : reasoning || progress || label()
  })
  const summary = () => (
    <>
      <Show when={props.item.parts.length}>
        <ChevronRight class="process-activity-icon size-3.5" aria-hidden="true" />
        <Show when={brief() !== label()}><span class="process-activity-label">{label()}</span></Show>
      </Show>
      <Show when={props.item.active && (props.item.thinking || newestTool())}>
        <span class={props.item.thinking ? "thinking-orbit" : "activity-pulse text-primary"} aria-hidden="true" />
      </Show>
      <span data-process-brief="" data-process-shimmer={props.item.active && props.item.thinking ? "" : undefined}
        class={cn("process-activity-brief", props.item.active && props.item.thinking && "process-activity-shimmer")}>{brief()}</span>
      <Show when={toolCountLabel() && brief() !== toolCountLabel()}>
        <span class="process-activity-count">{toolCountLabel()}</span>
      </Show>
    </>
  )
  return (
    <div data-process-activity="" data-expansion-key={props.item.key} class="process-activity"
      data-live-tools={props.live && count() ? "" : undefined}>
      <Show when={props.item.parts.length} fallback={
        <div data-process-status="" role="status" class="process-activity-toggle cursor-default rounded-sm text-xs">{summary()}</div>
      }>
        <button ref={(element) => { trigger = element }} type="button" data-process-toggle="" aria-label={label()} aria-expanded={open() ? "true" : "false"}
          aria-controls={contentId} class="process-activity-toggle rounded-sm text-xs"
          onClick={() => props.disclosure.toggle(props.item.key)}>
          {summary()}
        </button>
        <Show when={props.live}><ProcessPreview {...props} open={open()} /></Show>
        <DisclosurePanel id={contentId} data-process-content="" role="region" aria-label={label()} expanded={open()} trigger={() => trigger}
          class="process-activity-content">
          <Show when={showDetails()}>
            <div class="process-activity-content-body">
              <div class="-mx-3.5 flex flex-col gap-2">
                <For each={props.item.parts} keyed={false}>{(part, index) => {
                  const reasoning = () => {
                    const value = part()
                    return value.kind === "reasoning" ? value : undefined
                  }
                  const toolDetails = () => {
                    const value = part()
                    return value.kind === "tools" ? value : undefined
                  }
                  return (
                    <Switch>
                      <Match when={reasoning()}>{(thought) => (
                        <Reasoning part={thought()} visible={open() && props.turnExpanded !== false} rowKey={`${props.item.key}:reasoning:${index}`} disclosure={props.disclosure} />
                      )}</Match>
                      <Match when={toolDetails()}>{(tools) => (
                        <div data-expansion-key={`tools-${tools().items[0]?.id}`}>
                          <ToolActivity part={tools()} groupKey={`${props.item.key}:tools:${index}`}
                            expandedSingle={count() === 1} active={props.item.active}
                            disclosure={props.disclosure} onPreviewImage={props.onPreviewImage} />
                        </div>
                      )}</Match>
                    </Switch>
                  )
                }}</For>
              </div>
            </div>
          </Show>
        </DisclosurePanel>
      </Show>
    </div>
  )
}

function turnTokenCount(totalTokens: number | undefined, text: ReturnType<typeof createUiText>) {
  return totalTokens === undefined ? null : text("turn_token_count", { count: totalTokens })
}

const FIRST_TURN_DETAIL_ROWS = 4
const TURN_DETAIL_ROWS_PER_FRAME = 8

function FoldedTurn(props: RowActions & { item: TurnCollapseItem }) {
  const text = createUiText()
  const contentId = createUniqueId()
  const open = () => props.disclosure.isOpen(props.item.key)
  // Keep the inspected subtree for closing motion, focus and nested disclosure state.
  const hasOpened = createMemo<boolean>((previous) => previous || open())
  const [mountedRows, setMountedRows] = createSignal(FIRST_TURN_DETAIL_ROWS)
  const revealRequested = () => props.revealTurnKey === props.item.key
  const detailRows = createMemo(() => {
    const rows = props.item.items
    return revealRequested() || rows.length <= TURN_DETAIL_ROWS_PER_FRAME ? rows : rows.slice(0, mountedRows())
  })
  createEffect(() => [open(), props.item.items.length, revealRequested()] as const, ([expanded, size, reveal]) => {
    if (reveal || size <= TURN_DETAIL_ROWS_PER_FRAME) {
      // A direct jump needs the target immediately. Keep those rows once mounted.
      setMountedRows((count) => Math.max(count, size))
      return
    }
    if (!expanded || mountedRows() >= size) return
    const append = () => {
      const count = Math.min(size, mountedRows() + TURN_DETAIL_ROWS_PER_FRAME)
      setMountedRows(count)
      if (count < size) frame = requestAnimationFrame(append)
    }
    // Give the initial content one paint before preparing the rest.
    let frame = requestAnimationFrame(() => { frame = requestAnimationFrame(append) })
    return () => cancelAnimationFrame(frame)
  })
  let trigger!: HTMLButtonElement
  const title = createMemo(() => {
    const row = props.item.items.findLast(item => item.kind === "msg" && item.m.role === "assistant"
      && item.m.type === "text" && item.m.phase === "commentary" && !messageRuntimeNotice(item.m))
    return row?.kind === "msg" ? extractProcessBrief(messageText(row.m)) : ""
  })
  const detail = createMemo(() => {
    const { durationMs, totalTokens, toolCalls } = props.item
    const elapsed = durationMs === undefined ? null : formatElapsedDuration(durationMs, text)
    const activity = elapsed
      ? (toolCalls > 0 ? text("turn_collapse_processed_with_tools", { v0: elapsed, count: toolCalls })
        : text("processed_db5f0926", { v0: elapsed }))
      : (toolCalls > 0 ? text("process_tool_count", { count: toolCalls }) : text("process_activity"))
    return [activity, turnTokenCount(totalTokens, text)].filter(Boolean).join(" · ")
  })
  return (
    <div data-turn-collapse={props.item.key} data-expansion-key={props.item.key}>
      <button ref={(element) => { trigger = element }} type="button" data-turn-toggle="" aria-expanded={open() ? "true" : "false"} aria-controls={contentId}
        aria-label={detail()} aria-description={title() || undefined}
        class="flex max-w-full cursor-pointer items-center gap-1.5 rounded-md px-3.5 py-1 text-xs text-muted-foreground hover:text-foreground"
        onClick={() => props.disclosure.toggle(props.item.key)}>
        <ChevronRight class={cn("process-activity-icon size-3.5", open() && "rotate-90")} aria-hidden="true" />
        <Show when={title()}>{(brief) => <span class="truncate font-medium" title={brief()}>{brief()}</span>}</Show>
        <span class="min-w-0 text-start tabular-nums" data-turn-brief="">{detail()}</span>
      </button>
      <DisclosurePanel id={contentId} expanded={open()} trigger={() => trigger} class="turn-collapse-content">
        <Show when={hasOpened()}>
          <div class="flex flex-col gap-2 pt-1">
            <For each={detailRows()} keyed={renderItemKey}>{(item) => <RenderHistoryRow {...props} item={item()} turnExpanded={open()} deferProcessDetails />}</For>
          </div>
        </Show>
      </DisclosurePanel>
    </div>
  )
}

function MessageRow(props: RowActions & { item: Extract<RenderItem, { kind: "msg" }>; live?: boolean }) {
  const text = createUiText()
  const key = () => renderItemKey(props.item)
  const source = () => props.sideChat?.allows(key()) ? props.sideChat : undefined
  const target = () => props.messageActions?.target(key())
  const user = () => props.item.m.role === "user" && !isDeliveredMessage(props.item.m)
  const rowLayout = () => {
    if (user() && target()) return userMessageLayout(Boolean(source()))
    if (props.item.m.role === "assistant" && (props.live || props.messageActions)) {
      return props.item.resultSources ? "reply-with-results min-w-0" : "reply-row min-w-0"
    }
    return "min-w-0"
  }
  const editing = () => {
    const draft = props.messageActions?.editing
    return user() && draft?.target.key === key() ? draft : null
  }
  const actions = () => <Show when={target()}>
    {(item) => <MessageActions controller={props.messageActions!} target={item()} sideChat={source()} />}
  </Show>
  const runtimeNotice = createMemo(() => messageRuntimeNotice(props.item.m))
  const outputTruncated = () => {
    const message = props.item.m
    return message.role === "assistant" && message.type === "text"
      && message.metadata?.output_truncated === true && !runtimeNotice()
  }
  const noticeTitle = () => {
    const summary = runtimeNotice()?.summary
    return summary?.name ?? text(summary?.kind === "test" ? "background_command_test_title"
      : summary?.kind === "script" ? "background_command_script_title" : "runtime_notice_background_exec_title_1b8a7ef0")
  }
  const noticeIcon = () => (
    <span class="grid size-9 shrink-0 place-items-center rounded-xl bg-muted text-muted-foreground" aria-hidden="true">
      <Terminal class="size-4" />
    </span>
  )
  return (
    <div data-message-row={props.item.m.id} data-message-occurrence={key()} tabindex={-1} class="group min-w-0 rounded-lg">
      <Show when={editing()} fallback={
        <div class={rowLayout()}>
          <Show when={user()}>{actions()}</Show>
          <div class="min-w-0 flex-1" data-side-chat-source={source() ? props.item.m.id : undefined}
            data-side-chat-occurrence={source() ? key() : undefined}>
            <Show when={runtimeNotice()} fallback={
              <ReplySource value={() => {
                const message = props.item.m
                const stats = message.role === "assistant" && message.type === "text" ? message.turnStats : undefined
                return { sources: props.item.resultSources ?? [], workspace: props.resultWorkspace ?? undefined,
                  durationMs: props.item.durationMs, totalTokens: stats?.totalTokens ?? props.item.totalTokens }
              }}>
              <MessageBody message={props.item.m} theme={props.theme} isStreaming={props.item.streaming}
                onOpenLink={props.onOpenLink} onPreviewImage={props.onPreviewImage} />
              </ReplySource>
            }>
              {(notice) => (
                <Show when={props.onInspectBackgroundCommand && validBackgroundCommandIdentity(notice().execSessionId, notice().runId)}
                  fallback={
                    <div data-runtime-notice={notice().runtimeKind}
                      class="flex items-start gap-3 rounded-lg px-3 py-2.5">
                      {noticeIcon()}
                      <div class="min-w-0 flex-1 text-sm">
                        <p class="font-medium">{noticeTitle()}</p>
                        <Show when={notice().execSessionId}>{(handle) => (
                          <p class="mt-0.5 font-mono text-xs text-muted-foreground [overflow-wrap:anywhere]">
                            {text("runtime_notice_background_exec_handle_0f9a6d34", { v0: handle() })}
                          </p>
                        )}</Show>
                      </div>
                    </div>
                  }>
                  <button type="button" data-runtime-notice={notice().runtimeKind}
                    aria-label={text("background_command_inspect_named", { name: noticeTitle() })} aria-haspopup="dialog"
                    class="flex w-full min-w-0 items-center gap-3 rounded-lg px-3 py-2.5 text-start transition-colors hover:bg-muted/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                    onClick={(event) => props.onInspectBackgroundCommand?.(notice(), event.currentTarget)}>
                    {noticeIcon()}
                    <span class="min-w-0 flex-1 [overflow-wrap:anywhere]">
                      <span data-background-command-name="" class="block text-sm font-medium">{noticeTitle()}</span>
                      <span class="mt-0.5 flex min-w-0 flex-wrap items-baseline gap-x-1.5 gap-y-0.5 text-xs text-muted-foreground">
                        <Show when={notice().summary?.name && notice().summary?.kind !== "command"}>
                          <span>{text(notice().summary?.kind === "test" ? "background_command_test_title" : "background_command_script_title")}</span>
                          <span aria-hidden="true">·</span>
                        </Show>
                        <span>{text("background_command_inspect")}</span>
                      </span>
                    </span>
                    <ChevronRight class="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
                  </button>
                </Show>
              )}
            </Show>
          </div>
          <Show when={turnTokenCount(props.item.totalTokens, text)}>
            {(detail) => <div data-turn-stats="" class="mt-1 px-3.5 text-xs text-muted-foreground tabular-nums">{detail()}</div>}
          </Show>
          <Show when={outputTruncated()}>
            <p role="note" class="col-span-2 mt-1 flex items-start gap-1.5 px-3.5 text-sm text-muted-foreground">
              <Info aria-hidden="true" class="mt-0.5 size-4 shrink-0" />
              {text("reply_output_limit")}
            </p>
          </Show>
          <Show when={props.resultWorkspace !== undefined && props.item.resultSources}>{(sources) =>
            <Loading fallback={<span data-results-fallback="" />}>
              <TurnResults sources={sources()} workspace={props.resultWorkspace ?? undefined}
                disclosure={props.disclosure} rowKey={key()} onPreviewImage={props.onPreviewImage} />
            </Loading>}
          </Show>
          <Show when={!user()}>{actions()}</Show>
        </div>
      }>
        {(draft) => <MessageEdit controller={props.messageActions!} target={draft().target} />}
      </Show>
    </div>
  )
}

export function RenderHistoryRow(props: RowActions & { item: DisplayItem; live?: boolean; deferProcessDetails?: boolean }) {
  return (
    <Switch>
      <Match when={props.item.kind === "collapsedTurn" ? props.item : undefined}>{(turn) => (
        <FoldedTurn {...props} item={turn()} />
      )}</Match>
      <Match when={props.item.kind === "process" ? props.item : undefined}>{(process) => (
        <>
          <Process {...props} item={process()} deferDetails={props.deferProcessDetails} />
          {props.afterProcess?.(process().key)}
        </>
      )}</Match>
      <Match when={props.item.kind === "msg" ? props.item : undefined}>{(message) => (
        <MessageRow {...props} item={message()} />
      )}</Match>
    </Switch>
  )
}
