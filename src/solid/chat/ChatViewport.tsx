import "./transcript.css"
import "./status/stream-status.css"
import { createEffect, createMemo, createSignal, For, onSettled, Show, untrack } from "solid-js"
import { Portal, type JSX } from "@solidjs/web"
import { ArrowDown, CircleHelp, LoaderCircle } from "@lucide/solid"
import type { SideChatQuote } from "@services/chat/sideChat"
import { validBackgroundCommandIdentity, type BackgroundCommandRef } from "@services/chat/backgroundCommand"
import type { RuntimeNoticeInfo } from "@/lib/chat/runtimeNotices"
import { appStore } from "@shared/store/appStore/state"
import { isTerminalRunStatus } from "@shared/store/appStore/slices/executionStateSlice/reducer"
import type { UserMessage } from "@shared/types/chatMessages"
import { cn } from "@/lib/utils"
import { renderProbe } from "@/lib/renderProbe"
import { LiveSource } from "../markdown/library/bindings"
import { BrandMark } from "../ui/brand-mark"
import { Button } from "../ui/button"
import { HISTORY_ROW_GAP, VirtualHistory, type HistoryReadingAnchor, type ScrollToHistoryEntry } from "../history/VirtualHistory"
import { createUiText } from "../shell/uiText"
import { NoticeActionButton } from "../shell/Toasts"
import { ComparisonHandoff, createComparisonHandoff } from "../markdown/comparisonState"
import { MessageBody } from "./MessageBody"
import { InlineActorGroup, InlineActorNotice, InlineActorPrefix } from "./actor-status/InlineActorStatus"
import { createInlineActorStatus } from "./actor-status/createInlineActorStatus"
import { RenderHistoryRow } from "./history/HistoryRow"
import { createHistoryDisclosure } from "./history/ToolActivity"
import { StreamStatus } from "./status/StreamStatus"
import { HistoryTimestamp, historyTimestamps } from "./history/HistoryTimestamp"
import { createSideChatSources } from "./history/SideChatSourceActions"
import { createHistoryReveal, type HistoryRevealRequest } from "./history/createHistoryReveal"
import { createStickyHistoryFollow } from "./history/createStickyHistoryFollow"
import { buildDisplayItems, buildHistoryEntries, buildLiveItems, buildRenderItems, collectSideChatSourceKeys, liveInterjectionMessage, renderItemKey } from "./history/historyProjection"
import type { createTicketOutbox } from "./createTicketOutbox"
import type { createChat } from "./createChat"
import type { createGuidanceQueue } from "./guidance/createGuidanceQueue"
import { createMessageActions, type MessageNotice } from "./message-actions/createMessageActions"
import { LessonCorrectionDialog } from "./message-actions/LessonCorrectionDialog"
import { AnswerRetryDialog } from "./message-actions/AnswerRetryDialog"
import { CheckpointDialog } from "./message-actions/CheckpointDialog"
import { MessageDeleteDialog } from "./message-actions/MessageDeleteDialog"
import type { createRootModeAuthority } from "./model/createRootModeAuthority"
import { placeTimelineAttachments, type TimelineAttachment, type TimelineHistoryEntry } from "./interactions/timelineAttachments"
import { transcriptWorkWait } from "./status/transcriptWorkWait"
import { BackgroundCommandDialog } from "./status/BackgroundCommandDialog"
import { ProviderConnectionStatus } from "./status/ProviderConnectionStatus"

type Chat = ReturnType<typeof createChat>

const savedHistoryContentReady = (viewport: HTMLDivElement) =>
  !viewport.querySelector("[data-virtual-history] :is([data-assistant-markdown-fallback],[data-results-fallback])")

export function ChatViewport(props: {
  chat: Chat
  outgoing?: ReturnType<ReturnType<typeof createTicketOutbox>["visible"]>
  emptyContent?: JSX.Element
  activityUnconfirmed?: boolean
  activityMount?: HTMLDivElement
  followMount?: HTMLDivElement
  theme: "light" | "dark"
  onOpenLink: (url: string) => void
  onPreviewImage: (url: string) => void
  initialReadingAnchor?: HistoryReadingAnchor | null
  onReadingAnchor?: (anchor: HistoryReadingAnchor | null) => void
  followRequest?: object | null
  onAskSideChat?: (quote: SideChatQuote) => void
  revealMessage?: HistoryRevealRequest
  onMissingRevealedMessage?: () => void
  rootAuthority?: ReturnType<typeof createRootModeAuthority>
  onMessageNotice?: (notice: MessageNotice) => void
  onForking?: (active: boolean) => void
  canRetryAnswer?: boolean
  onAnswerRetryFocus?: () => void
  workspace?: string | null
  workSummary?: (actors: ReturnType<typeof createInlineActorStatus>) => JSX.Element
  attachments?: readonly TimelineAttachment[]
  pageVisible?: boolean
  onOpenActor?: (id: string) => void
  guidanceQueue: ReturnType<typeof createGuidanceQueue>
  canWithdrawGuidance: boolean
}) {
  const text = createUiText()
  const queue = props.guidanceQueue
  const comparisons = createComparisonHandoff(() => props.chat)
  const [loadingEarlier, setLoadingEarlier] = createSignal(false)
  const [earlierError, setEarlierError] = createSignal(false)
  const [commandSelection, setCommandSelection] = createSignal<{ reference: BackgroundCommandRef; trigger: HTMLButtonElement }>()
  // This visit publishes new positions to the session map. Only its entry
  // position should restore the main transcript.
  const initialReadingAnchor = untrack(() => props.initialReadingAnchor)
  const sticky = createStickyHistoryFollow(!initialReadingAnchor)
  const [aligningSource, setAligningSource] = createSignal(false)
  const [revealTurnKey, setRevealTurnKey] = createSignal<string>()
  const disclosure = createHistoryDisclosure()
  let viewport: HTMLDivElement | null = null
  let scrollToEntry: ScrollToHistoryEntry | undefined
  let captureBeforePrepend: (() => void) | undefined
  let loadRequest: { controller: AbortController; sessionId: string; done: Promise<void> } | undefined

  const rendering = createMemo(() => {
    renderProbe.count("app.MessageList")
    renderProbe.count("app.MessageList.history")
    return buildRenderItems(props.chat.messages)
  })
  const queuedMessages = createMemo(() => new Map(queue.transcript.map(({ message }) => [message.id, message])))
  const pendingInterjections = createMemo(() => new Set(queue.pending
    .filter((item) => item.mode !== "after_run")
    .map(({ id }) => id)))
  const visibleQueue = createMemo(() => {
    const queued = queue.transcript
    if (!queued.length) return undefined
    const admittedIds = new Set(props.chat.liveSegments.flatMap((segment) =>
      segment.kind === "interjection" && liveInterjectionMessage(segment, queuedMessages().get(segment.messageId))
        ? [segment.messageId] : []))
    return queued.filter(({ message }) => !admittedIds.has(message.id))
  })
  const wait = createMemo(() => transcriptWorkWait(props.chat))
  const providerConnection = () => props.chat.providerConnection
  const showCommandWait = () => !props.chat.streaming && wait().command
  const inspectionScope = () => {
    const session = props.chat.currentChat
    return session?.id === props.chat.currentSessionId && session.createdAtExact ? session : null
  }
  const selectedCommand = () => {
    const selection = commandSelection()
    const session = inspectionScope()
    return selection && session?.id === selection.reference.sessionId
      && session.createdAtExact === selection.reference.createdAt ? selection : undefined
  }
  const openCommand = (notice: RuntimeNoticeInfo, trigger: HTMLButtonElement) => {
    const session = inspectionScope()
    const { execSessionId, runId } = notice
    if (!session?.createdAtExact || !execSessionId || !runId || !validBackgroundCommandIdentity(execSessionId, runId)) return
    setCommandSelection({ reference: {
      sessionId: session.id, createdAt: session.createdAtExact, runId, commandId: execSessionId,
    }, trigger })
  }
  const closeCommand = () => {
    const trigger = commandSelection()?.trigger
    setCommandSelection(undefined)
    if (trigger) queueMicrotask(() => { if (trigger.isConnected) trigger.focus({ preventScroll: true }) })
  }
  const observingRun = () => {
    if (props.chat.streamPhase !== "streaming") return false
    const session = props.chat.currentChat
    return session?.isRunning || !isTerminalRunStatus(session?.lastRunStatus)
  }
  const live = createMemo(() => {
    renderProbe.count("app.MessageList")
    const generating = !props.chat.liveAnswerCommitted && (props.chat.sending || observingRun())
    return buildLiveItems(
      props.chat.transcriptLiveSegments, props.chat.streaming, props.chat.streamingReasoning,
      !providerConnection() && !showCommandWait() && (generating || wait().yielded),
      wait().delegationHint ? text("process_waiting_for_subagents") : props.chat.streamStatus, text, queuedMessages(),
      props.chat.contextCompression?.status === "running",
    )
  })
  const activeProcess = createMemo(() => {
    const tail = live().at(-1)
    return tail?.kind === "process" && tail.active ? tail : undefined
  })
  // Keep the current process out of the scroll height, including the first
  // reasoning token. Once a reply follows it, it becomes a history disclosure.
  const transcript = createMemo(() => activeProcess() ? live().slice(0, -1) : live())
  const actorStatus = createInlineActorStatus({
    session: () => props.chat.currentChat, chats: () => props.chat.chats, active: () => props.pageVisible !== false,
    history: rendering, live, messages: () => props.chat.messages,
  })
  const afterProcess = (key: string) => <InlineActorGroup unconfirmed={!actorStatus.motionReady()} agents={actorStatus.groups().byOrigin.get(key)} onOpen={props.onOpenActor} />
  const renderCard = (card: () => TimelineAttachment) => (
    <Show when={card().attention} fallback={<>{card().render()}</>}>
      <div data-attention-key={card().key} tabindex={-1}>{card().render()}</div>
    </Show>
  )
  const tailCanFold = createMemo(() => props.chat.historyPrecedesNewTurn || (!props.chat.sending && !wait().yielded && live().length === 0))
  const entries = createMemo(() => buildHistoryEntries(buildDisplayItems(rendering(), tailCanFold())))
  const timestamps = createMemo(() => historyTimestamps(entries()))
  const [historyNow, setHistoryNow] = createSignal(Date.now())
  onSettled(() => {
    const timer = window.setInterval(() => setHistoryNow(Date.now()), 60_000)
    return () => window.clearInterval(timer)
  })
  const timeline = createMemo(() => placeTimelineAttachments(entries(), props.attachments))
  const sourceKeys = createMemo(() => props.onAskSideChat
    ? collectSideChatSourceKeys(entries(), props.chat.historyPrecedesNewTurn || (!props.chat.sending && !wait().yielded)) : new Set<string>())
  const sideChat = createSideChatSources(() => viewport, sourceKeys, () => props.onAskSideChat)
  const messageActions = createMessageActions({
    chat: props.chat, entries, viewport: () => viewport,
    rootAuthority: () => props.rootAuthority, onNotice: () => props.onMessageNotice, onForking: () => props.onForking,
    canRetryAnswer: () => props.canRetryAnswer === true,
    onAnswerRetryAccepted: () => {
      sticky.resume()
      props.onAnswerRetryFocus?.()
    },
  })
  const pending = createMemo(() => [
    ...props.chat.pendingUserMessages.map((entry) => ({
      status: undefined,
      operationId: entry.operationId,
      message: {
        id: `pending-${entry.operationId}`, role: "user", content: entry.text, createdAt: "", images: [...entry.images],
      } satisfies UserMessage,
    })),
    ...(props.outgoing ?? []).map(row => ({
      operationId: row.message.id, message: row.message,
      status: text(row.state === "sending" ? "sending_364970d8" : row.state === "saved" ? "saved_1bd91a7d"
        : row.state === "rejected" ? "desktop_not_admitted" : "sending_is_unconfirmed_your_content_is_preserved_4f66238c"),
    })),
  ])
  const emptyTranscript = () => Boolean(props.chat.currentChat?.config.syncCursor)
    && !props.chat.messages.some((message) => message.role !== "system")
    && !pending().length && !visibleQueue()?.length && !props.chat.streaming && !live().length && !providerConnection() && !wait().yielded
  const before = () => {
    const window = props.chat.currentChat?.historyWindow
    return window && !window.invalidated ? window.beforeMessageId : null
  }

  onSettled(() => () => loadRequest?.controller.abort())
  // Removing a pending bubble can clamp scrollTop before the virtual row is
  // measured. Restore the bottom after this DOM commit, before the next paint.
  createEffect(() => [timeline(), pending(), transcript().length, visibleQueue(), providerConnection()] as const, () => queueMicrotask(sticky.align))
  createEffect(() => props.followRequest, (request) => {
    if (request) sticky.resume()
  })

  const loadEarlierPage = (sessionId: string, preserveReading = false): Promise<void> => {
    if (props.chat.currentSessionId !== sessionId || !before()) return Promise.resolve()
    if (loadRequest?.sessionId === sessionId) return loadRequest.done
    loadRequest?.controller.abort()
    const controller = new AbortController()
    setLoadingEarlier(true)
    setEarlierError(false)
    const done = appStore.getState().loadEarlierChatHistory(sessionId, controller.signal, () => {
      sticky.pause()
      if (preserveReading && !aligningSource()) captureBeforePrepend?.()
    })
      .finally(() => {
        if (loadRequest?.controller !== controller) return
        loadRequest = undefined
        if (!controller.signal.aborted) setLoadingEarlier(false)
      })
    loadRequest = { controller, sessionId, done }
    return done
  }
  const loadEarlier = async () => {
    const sessionId = props.chat.currentSessionId
    if (!sessionId) return
    try {
      await loadEarlierPage(sessionId, true)
    } catch {
      if (props.chat.currentSessionId === sessionId) setEarlierError(true)
    }
  }
  const locatingMessage = createHistoryReveal({
    request: () => props.revealMessage,
    sessionId: () => props.chat.currentSessionId,
    entries, before,
    viewport: () => viewport,
    scrollTo: () => scrollToEntry,
    loadEarlier: loadEarlierPage,
    openTurn: (key) => {
      setRevealTurnKey(key)
      disclosure.open(key)
    },
    onAlign: (active) => {
      setAligningSource(active)
      if (active) sticky.pause()
    },
    onMissing: () => props.onMissingRevealedMessage?.(),
  })

  return (
    <div class="relative flex min-h-0 min-w-0 flex-1">
      <LiveSource value={() => {
        const current = live()
        const session = props.chat.currentChat
        const tools = current.flatMap(item => item.kind === "process"
          ? item.parts.filter(part => part.kind === "tools") : [])
        const canStop = () => session?.id && session.id === props.chat.currentSessionId &&
          session === props.chat.currentChat && current === live() && props.pageVisible !== false &&
          observingRun() && !props.chat.stopPending && !wait().monitoredCommand
        const stop = () => {
          if (canStop()) void props.chat.stop()
        }
        return {
          sources: tools.map(part => part.items),
          runningCallIds: tools.map(part => part.runningCallIds),
          onStop: tools.length && canStop() ? stop : undefined,
        }
      }}>
      <ComparisonHandoff value={comparisons}>
      <Show when={props.followMount} keyed>{mount =>
        <Portal mount={mount}>
          <button type="button" role="switch" aria-checked={sticky.following() ? "true" : "false"} data-follow-latest=""
            title={text("stream_follow_latest")} aria-label={text("stream_follow_latest")}
            onClick={() => sticky.following() ? sticky.pause() : sticky.resume()}>
            <span>{text("stream_follow_latest")}</span>
            <span aria-hidden="true" />
          </button>
        </Portal>}
      </Show>
      <Show when={props.activityMount} keyed>{mount =>
        <Portal mount={mount}>
          <StreamStatus tail={live().at(-1)} attention={props.attachments?.find(entry => entry.attention)}
            onPreviewImage={props.onPreviewImage} viewport={() => viewport}
            pauseFollow={sticky.pause} scrollToEntry={key => scrollToEntry?.(key, "center")} />
        </Portal>}
      </Show>
      <VirtualHistory
        class="chat-transcript w-full"
        tabIndex={-1}
        entries={timeline().entries}
        estimateSize={(entry) => {
          if ("attachment" in entry) return 132
          const { key, item } = entry
          if (item.kind === "collapsedTurn") return disclosure.isOpen(key) ? 96 + item.items.length * 40 : 24
          if (item.kind === "process") return disclosure.isOpen(key) ? 96 + item.parts.length * 40 : 36
          return item.m.role === "user" ? 112 : 160
        }}
        preserveOnPrepend keepVisibleRowPosition
        followingLatest={sticky.following()}
        initialContentReady={emptyTranscript() || props.chat.sending || props.pageVisible === false
          ? undefined : savedHistoryContentReady}
        initialReadingAnchor={initialReadingAnchor}
        onReadingAnchor={props.onReadingAnchor}
        onMissingReadingAnchor={sticky.resume}
        registerScrollToEntry={(scroll) => { scrollToEntry = scroll ?? undefined }}
        registerCaptureBeforePrepend={(capture) => { captureBeforePrepend = capture ?? undefined }}
        onScrollElement={(element) => {
          viewport = element
          sticky.bind(element)
        }}
        onScroll={() => sticky.onScroll(aligningSource())}
        before={<>
          <Show when={before()}>
            <div class="mx-auto flex w-full flex-col items-center pb-3">
              <Button variant="ghost" size="sm" disabled={loadingEarlier()} onClick={() => { void loadEarlier() }}>
                <Show when={loadingEarlier()}><LoaderCircle class="size-4 animate-spin" /></Show>
                {text("load_earlier_messages")}
              </Button>
              <Show when={earlierError()}><p role="alert" class="text-xs text-destructive">{text("load_earlier_messages_failed")}</p></Show>
            </div>
          </Show>
          <InlineActorPrefix status={actorStatus} onOpen={props.onOpenActor} />
          <Show when={emptyTranscript()}>
            {props.emptyContent ?? <div class="flex flex-col items-center gap-2 py-20 text-center">
              <BrandMark class="size-10" />
              <p class="text-sm text-muted-foreground">{text("start_a_new_conversation_bab6ab18")}</p>
            </div>}
          </Show>
        </>}
        renderEntry={(entry) => {
          const attachment = () => {
            const row = entry()
            return row && "attachment" in row ? row.attachment : null
          }
          const item = () => {
            const row: TimelineHistoryEntry = entry()
            return row && "item" in row ? row.item : undefined
          }
          return <Show when={attachment()} fallback={
            <Show when={item()}>{(message) => (
              <div class="w-full">
                <Show when={timestamps().get(entry().key)}>
                  {(time) => <HistoryTimestamp time={time()} now={historyNow()} />}
                </Show>
                <div data-history-reading-content="">
                  <RenderHistoryRow item={message()} resultWorkspace={props.workspace ?? null} disclosure={disclosure} theme={props.theme} revealTurnKey={revealTurnKey()}
                    onOpenLink={props.onOpenLink} onPreviewImage={props.onPreviewImage} sideChat={sideChat} messageActions={messageActions} afterProcess={afterProcess}
                    onInspectBackgroundCommand={inspectionScope() ? openCommand : undefined} />
                </div>
              </div>
            )}</Show>
          }>{renderCard}</Show>
        }}
        after={
          <div class="w-full">
            <For each={pending()} keyed={(entry) => entry.operationId}>{(entry, index) => (
              <div data-pending-user-message="" data-pending-operation={entry().operationId} class="user-row"
                style={{ "padding-top": index() || timeline().entries.length ? `${HISTORY_ROW_GAP}px` : undefined }}>
                <div class="min-w-0">
                  <MessageBody message={entry().message} theme={props.theme}
                    onOpenLink={props.onOpenLink} onPreviewImage={props.onPreviewImage} />
                  <Show when={entry().status}>
                    <p role="status" class="mt-1 text-right text-xs text-muted-foreground">{entry().status}</p>
                  </Show>
                </div>
              </div>
            )}</For>
            {/* Match the virtual row gap before the live reply becomes a saved row. */}
            <div style={{
              "padding-top": (transcript().length || providerConnection()) && (pending().length || timeline().entries.length) ? `${HISTORY_ROW_GAP}px` : undefined,
            }}>
              <For each={transcript()} keyed={renderItemKey}>{(item) => (
                <RenderHistoryRow item={item()} disclosure={disclosure} theme={props.theme} live afterProcess={afterProcess}
                  onOpenLink={props.onOpenLink} onPreviewImage={props.onPreviewImage} />
              )}</For>
            </div>
            <Show when={activeProcess()?.key} keyed>{afterProcess}</Show>
            <Show when={providerConnection()}>{(current) => (
              <ProviderConnectionStatus wait={current()} />
            )}</Show>
            <For each={visibleQueue()} keyed={(entry) => entry.message.id}>{(entry) => {
              const sessionId = untrack(() => props.chat.currentSessionId)
              return (
                <div data-queued-guidance={entry().message.id} class="user-row">
                  <div class="min-w-0">
                    <MessageBody message={entry().message} theme={props.theme}
                      onOpenLink={props.onOpenLink} onPreviewImage={props.onPreviewImage} />
                  </div>
                  <div class="flex flex-wrap items-center justify-end gap-x-2 text-right text-xs text-muted-foreground">
                    <span>{text(entry().mode === "after_run" ? "message_queue_after_run" : "message_queue_interject")}</span>
                    <Show when={props.canWithdrawGuidance && pendingInterjections().has(entry().message.id)}>
                      <Button type="button" size="sm" variant="ghost" disabled={queue.busy}
                        class="h-6 px-2 text-xs pointer-coarse:min-h-[44px] pointer-coarse:min-w-[44px]"
                        onClick={() => {
                          const { id } = entry().message
                          if (props.canWithdrawGuidance && sessionId === props.chat.currentSessionId &&
                            pendingInterjections().has(id)) void queue.cancel(id)
                        }}>
                        {text("withdraw_6b581989")}
                      </Button>
                    </Show>
                  </div>
                </div>
              )
            }}</For>
            <Show when={timeline().tail.length}>
              <div class="flex flex-col gap-2">
                <For each={timeline().tail} keyed={(attachment) => attachment.key}>{renderCard}</For>
              </div>
            </Show>
            <Show when={showCommandWait()}>
              <p role="status" class="flex items-center gap-2 px-1 py-1 text-sm text-muted-foreground">
                <Show when={props.activityUnconfirmed} fallback={<>
                  <LoaderCircle class="size-4 shrink-0 animate-spin" aria-hidden="true" />
                  {text("runtime_notice_background_exec_running_93d0e2c1")}
                </>}>
                  <CircleHelp class="size-4 shrink-0" aria-hidden="true" />
                  {text("background_command_status_unconfirmed")}
                </Show>
              </p>
            </Show>
            <Show when={!wait().yielded && !props.chat.sending && props.chat.streamPhase !== "streaming" && props.chat.streamStatus}>
              <p class="py-1 text-xs text-muted-foreground" role="status">{props.chat.streamStatus}</p>
            </Show>
            {props.workSummary?.(actorStatus)}
          </div>
        }
      />
      </ComparisonHandoff>
      </LiveSource>
      <InlineActorNotice status={actorStatus} />
      <AnswerRetryDialog controller={messageActions} />
      <LessonCorrectionDialog controller={messageActions.corrections} />
      <CheckpointDialog controller={messageActions} />
      <MessageDeleteDialog controller={messageActions} />
      <Show when={selectedCommand()} keyed>{(selection) => (
        <BackgroundCommandDialog reference={selection.reference} onClose={closeCommand} />
      )}</Show>
      <div role="status" aria-live="polite" aria-atomic="true"
        class="chat-column pointer-events-none absolute inset-x-0 top-3 z-10 flex justify-center">
        <Show when={props.chat.selectionHistoryPending && !props.chat.currentChat?.config.syncCursor
          && !props.chat.messages.length && !props.chat.sending && !locatingMessage()}>
          <div class="pointer-events-auto flex items-center gap-2 rounded-md border bg-popover px-3 py-2 text-sm text-popover-foreground shadow-sm">
            <Show when={props.chat.selectionHistoryFailed} fallback={<>
              <LoaderCircle aria-hidden="true" class="size-3.5 shrink-0 motion-safe:animate-spin" />
              {text("loading_messages_bade7d59")}
            </>}>
              <Button size="sm" variant="outline" onClick={() => {
                const id = props.chat.currentSessionId
                if (id) void props.chat.select(id)
              }}>{text("retry_b8784c8d")}</Button>
            </Show>
          </div>
        </Show>
        <Show when={locatingMessage()}>
          <div class="flex items-center gap-2 rounded-md border bg-popover px-3 py-2 text-sm text-popover-foreground shadow-sm">
            <LoaderCircle aria-hidden="true" class="size-3.5 shrink-0 motion-safe:animate-spin" />
            {text("locating_history_message")}
          </div>
        </Show>
      </div>
      <Show when={messageActions.notice}>
        {(notice) => <div class="chat-column pointer-events-none absolute inset-x-0 bottom-3 z-10">
          <div class="pointer-events-auto w-fit max-w-full break-words rounded-md border bg-popover px-3 py-2 text-sm">
            <p role={notice().error ? "alert" : "status"}>{notice().text}</p>
            <Show when={notice().action}>{(action) => <NoticeActionButton action={action()} />}</Show>
          </div>
        </div>}
      </Show>
      <Show when={sticky.showJump()}>
        <div data-scroll-to-bottom-anchor="" class={cn(
          "chat-column pointer-events-none absolute inset-x-0 z-20 flex justify-center",
          props.chat.pendingQuestion?.interaction_kind === "clarification" ? "bottom-1" : "bottom-0 translate-y-1/2",
        )}>
          <Button size="icon" variant="outline" class="pointer-events-auto rounded-full bg-card text-muted-foreground shadow-lg"
            aria-label={text("scroll_to_bottom_2b05ff67")} onClick={sticky.resume}>
            <ArrowDown class="chat-arrival" />
          </Button>
        </div>
      </Show>
    </div>
  )
}
