import { createEffect, createMemo, createSignal, type Accessor } from "solid-js"
import { isApiError, isRetryableHttpStatus, NetworkRequestError, RequestTimeoutError } from "@services/api/errors"
import { appStore, selectSessionById, type AppState } from "@shared/store/appStore/state"
import type { HistoryPrefixSelection } from "@shared/store/appStore/slices/chatSessionSlice/types"
import type { Message } from "@shared/types/chatMessages"
import { createStoreSelector } from "../../state/createStoreSelector"

interface Options {
  sessionId: Accessor<string | null>
  connectionScope: Accessor<string | null>
  enabled: Accessor<boolean>
  selection?: Accessor<HistoryPrefixSelection>
}

interface Boundary {
  sessionId: string
  createdAt: number
  createdAtExact?: string
  beforeMessageId: string | null
  startIndex: number
  invalidated: boolean
  binding: AppState["managedHistoryBindings"][string] | undefined
  clear: AppState["conversationClears"][string] | undefined
}

interface Request {
  boundary: Boundary
  scope: string | null
  selection: HistoryPrefixSelection | undefined
  attempt: number
}

interface Result {
  request: Request
  messages: readonly Message[] | null
  retryable?: boolean
}

interface HistoryPrefix {
  messages: readonly Message[]
  status: "loading" | "unavailable" | null
  canRead: boolean
  hasUnreadEarlier: boolean
  retry?: () => void
}

const EMPTY_MESSAGES: readonly Message[] = []

function readBoundary(state: AppState, sessionId: string | null): Boundary | null {
  if (!sessionId || state.currentSessionId !== sessionId) return null
  const chat = selectSessionById(sessionId)(state)
  const window = chat?.historyWindow
  if (!chat || !window) return null
  return {
    sessionId,
    createdAt: chat.createdAt,
    createdAtExact: chat.createdAtExact,
    beforeMessageId: window.beforeMessageId,
    startIndex: window.startIndex,
    invalidated: window.invalidated === true,
    binding: state.managedHistoryBindings[sessionId],
    clear: state.conversationClears[sessionId],
  }
}

function sameBoundary(previous: Boundary | null, next: Boundary | null): boolean {
  return previous === next || Boolean(previous && next
    && previous.sessionId === next.sessionId
    && previous.createdAt === next.createdAt && previous.createdAtExact === next.createdAtExact
    && previous.beforeMessageId === next.beforeMessageId && previous.startIndex === next.startIndex
    && previous.invalidated === next.invalidated && previous.binding === next.binding && previous.clear === next.clear)
}

/** Read omitted history without prepending to the chat viewport. */
export function createHistoryPrefix(options: Options): Accessor<HistoryPrefix> {
  const boundary = createStoreSelector(appStore, (state) => readBoundary(state, options.sessionId()), sameBoundary)
  const [result, setResult] = createSignal<Result | null>(null)
  const [attempt, setAttempt] = createSignal(0)
  const canRead = () => {
    const current = boundary()
    return Boolean(current?.beforeMessageId && !current.invalidated)
  }
  const request = createMemo<Request | null>(() => {
    const current = boundary()
    return options.enabled() && current?.beforeMessageId && !current.invalidated
      ? { boundary: current, scope: options.connectionScope(), selection: options.selection?.(), attempt: attempt() }
      : null
  }, {
    equals: (previous, next) => previous === next || Boolean(previous && next
      && previous.scope === next.scope && previous.boundary === next.boundary
      && previous.selection === next.selection && previous.attempt === next.attempt),
  })
  const isCurrent = (reading: Request) => request() === reading
    && options.connectionScope() === reading.scope
    && sameBoundary(readBoundary(appStore.getState(), reading.boundary.sessionId), reading.boundary)

  createEffect(request, (reading) => {
    setResult(null)
    if (!reading) return
    const { sessionId } = reading.boundary
    const controller = new AbortController()
    const isReadCurrent = () => !controller.signal.aborted && isCurrent(reading)

    const state = appStore.getState()
    const window = selectSessionById(sessionId)(state)?.historyWindow
    if (!window || !isReadCurrent()) {
      setResult({ request: reading, messages: null })
      return
    }

    void state.readHistoryPrefix(sessionId, window, isReadCurrent, controller.signal, reading.selection).then(
      (messages) => { if (isReadCurrent()) setResult({ request: reading, messages }) },
      (error: unknown) => {
        if (!isReadCurrent()) return
        const retryable = error instanceof NetworkRequestError || error instanceof RequestTimeoutError
          || (isApiError(error) && isRetryableHttpStatus(error.status))
        setResult({ request: reading, messages: null, retryable })
      },
    )
    return () => controller.abort()
  })

  return createMemo(() => {
    const reading = request()
    const settled = result()
    const latest = settled?.request === reading ? settled : null
    let status: HistoryPrefix["status"] = null
    if (boundary()?.invalidated || (reading && latest?.messages === null)) status = "unavailable"
    else if (reading && !latest) status = "loading"
    const retry = latest?.retryable ? () => {
      if (result() !== latest || !isCurrent(latest.request)) return
      setAttempt((current) => current === latest.request.attempt ? current + 1 : current)
    } : undefined
    const canReadEarlier = canRead()
    return {
      messages: latest?.messages ?? EMPTY_MESSAGES,
      status,
      canRead: canReadEarlier,
      hasUnreadEarlier: canReadEarlier && !latest?.messages,
      retry,
    }
  })
}
