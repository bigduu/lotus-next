import { createMemo, createSignal, onSettled, type Accessor } from "solid-js"
import { createLessonCorrections } from "./createLessonCorrections"
import { getBackendStorageScope } from "@services/api"
import { previewCheckpoint, type CheckpointPreview } from "@services/chat/checkpointRestore"
import { historyMessageId } from "@shared/store/appStore/slices/chatSessionSlice/historyWindow"
import { appStore } from "@shared/store/appStore/state"
import { isDeliveredMessage, type Message } from "@shared/types/chatMessages"
import { getApiErrorCode, getErrorMessage, isApiError, isRequestError } from "@services/api/errors"
import { isSessionExecutionBlocked } from "@services/chat/sessionExecutionCompatibility"
import { getRootModeFenceState } from "@/lib/rootModeTransitionState"
import { createUiText } from "../../shell/uiText"
import type { NoticeAction } from "../../shell/Toasts"
import { createStoreSelector } from "../../state/createStoreSelector"
import type { createChat } from "../createChat"
import { collectMessageActions, findRegenerationKey, messageText, type MessageHistoryEntry } from "../history/historyProjection"
import type { createRootModeAuthority } from "../model/createRootModeAuthority"

export type MessageTarget = { key: string; message: Message; text: string }
type EditDraft = { target: MessageTarget; text: string }
type Action = "correction" | "restore" | "edit" | "fork" | "delete" | "regenerate" | "retryAnswer"
type Activity = Action | "openFork"
export type AnswerRating = "helpful" | "needsImprovement"
type AnswerRetryDraft = {
  target: MessageTarget
  sourceId: string
  excerpt: string
  rating: AnswerRating | null
  note: string
  failure?: "unconfirmed" | "blocked" | "changed"
  submittedPrompt?: string
  unconfirmedOperationId?: number
}
export type MessageNotice = { text: string; error: boolean; details?: string; ifVacant?: true; action?: NoticeAction }

function sameTarget(current: MessageTarget | undefined, expected: MessageTarget): boolean {
  return Boolean(current && current.key === expected.key && current.message.id === expected.message.id
    && current.message.createdAt === expected.message.createdAt && current.message.role === expected.message.role
    && current.text === expected.text)
}

export function createMessageActions(options: {
  chat: ReturnType<typeof createChat>
  entries: Accessor<readonly MessageHistoryEntry[]>
  viewport: () => HTMLElement | null
  rootAuthority: () => ReturnType<typeof createRootModeAuthority> | undefined
  onNotice: () => ((notice: MessageNotice) => void) | undefined
  onForking: () => ((active: boolean) => void) | undefined
  canRetryAnswer?: () => boolean
  onAnswerRetryAccepted?: () => void
}) {
  const text = createUiText()
  const { chat } = options
  const [editing, setEditing] = createSignal<EditDraft | null>(null)
  const [activity, setActivity] = createSignal<Activity | null>(null)
  const [notice, setNotice] = createSignal<MessageNotice | null>(null)
  let active: Activity | null = null
  let mounted = true
  let focusFrame: number | undefined
  onSettled(() => () => {
    mounted = false
    if (focusFrame !== undefined) cancelAnimationFrame(focusFrame)
  })

  const session = createMemo(() => ({ id: chat.currentSessionId, lifetime: chat.currentChat?.createdAtExact }), {
    equals: (previous, next) => previous?.id === next.id && previous?.lifetime === next.lifetime,
  })
  const owns = (origin: ReturnType<typeof session>) => mounted && session() === origin && appStore.getState().currentSessionId === origin.id
  const [deleteDraft, setDeleteDraft] = createSignal<{ target: MessageTarget; origin: ReturnType<typeof session>; failed?: boolean } | null>(null)
  const deleteConfirmation = () => {
    const draft = deleteDraft()
    return draft && owns(draft.origin) ? draft : null
  }
  const [retryDraft, setRetryDraft] = createSignal<(AnswerRetryDraft & { origin: ReturnType<typeof session> }) | null>(null)
  const answerRetry = () => {
    const draft = retryDraft()
    return draft && owns(draft.origin) ? draft : null
  }
  const managed = createStoreSelector(appStore, (state) => {
    const id = chat.currentSessionId
    return id !== null && Boolean(state.managedHistoryBindings?.[id])
  })
  const running = () => chat.sending || chat.submissionPending || chat.currentChat?.isRunning === true ||
    chat.currentChat?.activity === "waiting_bash" || chat.currentChat?.activity === "waiting_children" ||
    chat.currentChat?.lastRunStatus === "suspended"
  const targets = createMemo(() => {
    const result = new Map<string, MessageTarget>()
    for (const [key, message] of collectMessageActions(options.entries(), chat.historyPrecedesNewTurn || !chat.sending)) {
      result.set(key, { key, message, text: messageText(message) })
    }
    return result
  })
  const latestRegenerable = createMemo(() => findRegenerationKey(options.entries()))
  const uniqueIds = createMemo(() => {
    const count = new Map<string, number>()
    for (const message of chat.messages) count.set(message.id, (count.get(message.id) ?? 0) + 1)
    return count
  })
  const rootBlocked = () => {
    const root = options.rootAuthority()
    return Boolean(root && !root.child && (root.loading || root.unsafe || root.confirmed === null))
  }
  const supportsAnswerRetry = (target: MessageTarget) => options.canRetryAnswer?.() === true
    && target.message.role === "assistant" && Boolean(target.text.trim())
  const readyToGenerate = () => !running() && !chat.pendingQuestion && !chat.pendingApproval
  const permits = (action: Action, target: MessageTarget) => {
    const id = chat.currentSessionId
    if (!id || active !== null || managed() || !sameTarget(targets().get(target.key), target) ||
      uniqueIds().get(target.message.id) !== 1 || chat.executionCompatibility.blocked ||
      isSessionExecutionBlocked(id) || getRootModeFenceState(id) !== "clear" || rootBlocked()) return false
    const message = target.message
    if (action === "retryAnswer") return chat.currentChat?.id === id && supportsAnswerRetry(target)
      && !chat.modelSelectionPending && readyToGenerate()
    if (chat.currentChat?.localTextChat) return false
    if (action === "correction") return chat.currentChat?.id === id && readyToGenerate()
      && message.role === "assistant" && message.type === "text" && Boolean(target.text.trim())
      && !options.rootAuthority()?.child
    if (action === "restore") return readyToGenerate() && !chat.modelSelectionPending &&
      (message.role === "user" || (message.role === "assistant" && message.type === "text"))
    if (action === "fork" && message.role === "assistant" && message.type === "text" &&
      typeof message.metadata?.backendMessageId === "string" && message.metadata.backendMessageId !== message.id) return false
    if (action === "edit" || action === "regenerate") {
      if (!readyToGenerate()) return false
      return action === "edit"
        ? message.role === "user" && !isDeliveredMessage(message)
        : latestRegenerable() === target.key
    }
    return true
  }
  const publish = (value: MessageNotice) => {
    const external = options.onNotice()
    if (external) external(value)
    else if (mounted) setNotice((previous) => value.ifVacant ? previous ?? value : value)
  }
  const reportOpenedFork = (id: string) => {
    if (appStore.getState().currentSessionId === id) {
      publish({ text: text("forked_into_a_new_session_from_here_b0abc6b8"), error: false, ifVacant: true })
    }
  }
  const offerForkRetry = (id: string, open: () => Promise<boolean>, origin: ReturnType<typeof session>) => {
    const retry = async () => {
      if (active !== null || !owns(origin)) return
      active = "openFork"
      setActivity("openFork")
      try {
        if (await open().catch(() => false)) reportOpenedFork(id)
      } finally {
        active = null
        if (mounted) setActivity(null)
      }
    }
    publish({
      text: text("session_fork_created_not_opened"),
      error: false,
      action: {
        label: () => text(activity() === "openFork" ? "session_fork_opening" : "session_fork_retry_open"),
        disabled: () => activity() !== null,
        onClick: () => { void retry() },
      },
    })
  }
  const focusAfterRender = (focus: () => void) => {
    if (focusFrame !== undefined) cancelAnimationFrame(focusFrame)
    focusFrame = requestAnimationFrame(() => {
      focusFrame = undefined
      if (mounted) focus()
    })
  }
  const focusRow = (key: string, fallbackToViewport = false) => {
    const origin = session()
    focusAfterRender(() => {
      if (!owns(origin) || document.activeElement?.closest("[data-composer-editor]")) return
      const viewport = options.viewport()
      const row = Array.from(viewport?.querySelectorAll<HTMLElement>("[data-message-occurrence]") ?? [])
        .find((element) => element.dataset.messageOccurrence === key && element.isConnected)
      const target = row?.querySelector<HTMLElement>('[data-slot="dropdown-menu-trigger"]') ?? row
        ?? (fallbackToViewport ? viewport : null)
      target?.focus({ preventScroll: true })
    })
  }
  const cancelEdit = () => {
    const draft = editing()
    if (!draft) return
    setEditing(null)
    focusRow(draft.target.key)
  }
  type CheckpointDraft = {
    origin: ReturnType<typeof session>; target: MessageTarget; scope: string
    preview?: CheckpointPreview; error?: string
  }
  const [checkpointDraft, setCheckpointDraft] = createSignal<CheckpointDraft | null>(null)
  const checkpoint = () => {
    const draft = checkpointDraft()
    return draft && owns(draft.origin) ? draft : null
  }
  let previewSequence = 0
  const checkpointError = (cause: unknown, confirming: boolean) => {
    if (isApiError(cause)) {
      if (getApiErrorCode(cause) === "checkpoint_restore_blocked") {
        const message = JSON.parse(cause.body!).error?.message
        if (typeof message === "string" && message.trim()) return message
      }
      if (!confirming && [404, 405, 501].includes(cause.status)) return text("checkpoint_unsupported")
    }
    return text(confirming ? "checkpoint_unconfirmed" : "checkpoint_unavailable")
  }
  const beginCheckpoint = async (target: MessageTarget) => {
    const origin = session()
    if (!origin.id || !owns(origin) || active !== null) return
    const draft = { origin, target, scope: getBackendStorageScope() }
    const sequence = ++previewSequence
    const messageId = historyMessageId(target.message)
    if (!messageId || !permits("restore", target)) {
      setCheckpointDraft({ ...draft, error: text(readyToGenerate() ? "checkpoint_unavailable" : "checkpoint_busy") })
      return
    }
    setCheckpointDraft(draft)
    try {
      const preview = await previewCheckpoint(origin.id, messageId)
      if (sequence === previewSequence && owns(origin)) setCheckpointDraft({ ...draft, preview })
    } catch (cause) {
      if (sequence === previewSequence && owns(origin)) setCheckpointDraft({ ...draft, error: checkpointError(cause, false) })
    }
  }
  const cancelCheckpoint = () => {
    const draft = checkpoint()
    if (!draft || active === "restore") return
    previewSequence++
    setCheckpointDraft(null)
    focusRow(draft.target.key, true)
  }
  const checkpointAllowed = () => {
    activity()
    const draft = checkpoint()
    return Boolean(draft?.preview && draft.scope === getBackendStorageScope() && permits("restore", draft.target) &&
      historyMessageId(targets().get(draft.target.key)?.message) === draft.preview.target_message_id)
  }
  const confirmCheckpoint = async () => {
    const draft = checkpoint()
    if (!draft?.preview || !checkpointAllowed()) return
    active = "restore"
    setActivity("restore")
    try {
      const restored = await chat.restoreCheckpoint(draft.preview, draft.scope)
      if (!owns(draft.origin)) return
      if (!restored) {
        setCheckpointDraft({ ...draft, preview: undefined, error: text("checkpoint_unconfirmed") })
        return
      }
      setCheckpointDraft(null)
      publish({ text: text("checkpoint_done"), error: false })
      focusRow(draft.target.key, true)
    } catch (cause) {
      if (owns(draft.origin)) setCheckpointDraft({ ...draft, preview: undefined, error: checkpointError(cause, true) })
    } finally {
      active = null
      if (mounted) setActivity(null)
    }
  }
  const beginDelete = (target: MessageTarget) => {
    const origin = session()
    if (owns(origin) && permits("delete", target)) setDeleteDraft({ target, origin })
  }
  const cancelDelete = () => {
    const draft = deleteConfirmation()
    if (!draft || active === "delete") return
    setDeleteDraft(null)
    focusRow(draft.target.key, true)
  }
  const confirmDelete = async () => {
    const draft = deleteConfirmation()
    if (!draft || !permits("delete", draft.target)) return
    const { target, origin } = draft
    const keys = [...targets().keys()]
    const index = keys.indexOf(target.key)
    const survivor = keys[index - 1] ?? keys[index + 1] ?? target.key
    active = "delete"
    setActivity("delete")
    setNotice(null)
    try {
      const removed = await chat.deleteMessage(target.message.id).catch(() => false)
      if (!owns(origin)) return
      if (removed) {
        setDeleteDraft(null)
        focusRow(survivor, true)
      } else {
        setDeleteDraft({ ...draft, failed: true })
      }
    } finally {
      active = null
      if (mounted) setActivity(null)
    }
  }
  const failAnswerRetry = (failure: NonNullable<AnswerRetryDraft["failure"]>, operationId?: number) =>
    setRetryDraft((draft) => draft ? { ...draft, failure, unconfirmedOperationId: operationId ?? draft.unconfirmedOperationId } : null)
  const run = async (action: Exclude<Action, "delete" | "restore">, target: MessageTarget, input = "") => {
    const origin = session()
    if (!owns(origin) || !permits(action, target)) return
    active = action
    setActivity(action)
    setNotice(null)
    try {
      if (action === "retryAnswer") {
        const result = await chat.send(input, {
          isOriginCurrent: () => owns(origin),
          retryUnconfirmedOperationId: answerRetry()?.unconfirmedOperationId,
        })
        if (!owns(origin)) return
        if (result.kind === "accepted") {
          setRetryDraft(null)
          focusAfterRender(() => { if (owns(origin)) options.onAnswerRetryAccepted?.() })
        } else if (result.kind === "unconfirmed") {
          failAnswerRetry("unconfirmed", result.operationId)
        } else {
          failAnswerRetry(result.kind === "blocked" && result.reason === "unconfirmed-request-changed" ? "changed" : "blocked")
        }
        return
      }
      if (action === "fork") {
        options.onForking()?.(true)
        const receipt = await chat.fork(target.message.id, { isOriginCurrent: () => owns(origin) })
        if (receipt?.retryOpen) {
          if (owns(origin)) offerForkRetry(receipt.id, receipt.retryOpen, origin)
        } else if (receipt) {
          reportOpenedFork(receipt.id)
        }
        return
      }
      const result = action === "regenerate" ? await chat.regenerate() : await chat.editMessage(target.message.id, input)
      if (!result && owns(origin)) {
        if (action === "edit" && sameTarget(targets().get(target.key), target)) {
          setEditing({ target, text: input })
        }
        publish({ text: text("operation_failed_0c3b4cf7"), error: true })
      }
    } catch (error) {
      if (!owns(origin)) return
      if (action === "retryAnswer") {
        failAnswerRetry("changed")
        return
      }
      let details: string | undefined
      if (action === "fork") {
        const httpError = isApiError(error) ? error : undefined
        if (httpError?.status === 404 && !httpError.body?.trim()) {
          publish({ text: text("could_not_fork_this_backend_does_not_support_session_fo_006caf5c"), error: true })
          return
        }
        const code = httpError && getApiErrorCode(httpError)
        switch (code) {
          case "session_fork_source_not_found":
          case "session_fork_message_not_found":
          case "session_fork_invalid_message":
            details = text(code)
            break
          default:
            details = isRequestError(error) && error.kind !== "http"
              ? text("session_fork_response_missing_destination")
              : httpError?.status === 404 && code ? httpError.message : getErrorMessage(error)
        }
      }
      publish({ text: text("operation_failed_0c3b4cf7"), error: true, details })
    } finally {
      active = null
      if (action === "fork") options.onForking()?.(false)
      if (mounted) setActivity(null)
    }
  }
  const saveEdit = () => {
    const draft = editing()
    if (!draft || !draft.text.trim() || !permits("edit", draft.target)) return
    setEditing(null)
    void run("edit", draft.target, draft.text)
  }
  const beginAnswerRetry = (target: MessageTarget) => {
    const origin = session()
    if (!owns(origin) || !permits("retryAnswer", target)) return
    const message = target.message
    const storedId = message.role === "assistant" && message.type === "text" ? message.metadata?.backendMessageId : undefined
    const sourceId = typeof storedId === "string" && storedId ? storedId : target.message.id
    const excerptLength = 600
    const characters = Array.from(target.text.trim().slice(0, (excerptLength + 1) * 2))
    const excerpt = characters.length > excerptLength ? characters.slice(0, excerptLength).join("") + "…" : characters.join("")
    setRetryDraft({ target, origin, sourceId, excerpt, rating: null, note: "" })
  }
  const updateAnswerRetry = (change: Partial<Pick<AnswerRetryDraft, "rating" | "note">>) => {
    const draft = answerRetry()
    if (draft && active !== "retryAnswer" && draft.unconfirmedOperationId === undefined && draft.failure !== "changed")
      setRetryDraft({ ...draft, ...change, failure: undefined, submittedPrompt: undefined })
  }
  const cancelAnswerRetry = () => {
    const draft = answerRetry()
    if (!draft || active === "retryAnswer") return
    setRetryDraft(null)
    focusRow(draft.target.key)
  }
  const submitAnswerRetry = () => {
    const draft = answerRetry()
    if (!draft || draft.failure === "changed" || !permits("retryAnswer", draft.target)) return
    const quote = draft.excerpt.split("\n").map((line) => `> ${line}`).join("\n")
    const prompt = draft.submittedPrompt ?? [
      text("answer_retry_request"),
      text("answer_retry_source_id", { id: draft.sourceId }),
      quote,
      draft.rating && text(draft.rating === "helpful" ? "answer_retry_keep_useful" : "answer_retry_needs_revision"),
      draft.note.trim(),
    ].filter(Boolean).join("\n\n")
    setRetryDraft({ ...draft, submittedPrompt: prompt })
    void run("retryAnswer", draft.target, prompt)
  }
  const corrections = createLessonCorrections(session, () => chat.currentChat?.config?.projectId, target =>
    owns(session()) && permits("correction", target))
  return {
    corrections,
    target: (key: string) => targets().get(key),
    isRegenerable: (key: string) => latestRegenerable() === key,
    allows(action: Action, target: MessageTarget) {
      activity()
      return permits(action, target)
    },
    beginEdit(target: MessageTarget) {
      if (permits("edit", target)) setEditing({ target, text: target.text })
    },
    updateEdit(value: string) {
      setEditing((current) => current ? { ...current, text: value } : null)
    },
    cancelEdit,
    saveEdit,
    fork: (target: MessageTarget) => { void run("fork", target) },
    beginCheckpoint, cancelCheckpoint, confirmCheckpoint, checkpointAllowed,
    get checkpoint() { return checkpoint() },
    get restoringCheckpoint() { return activity() === "restore" },
    beginDelete,
    cancelDelete,
    confirmDelete,
    get deleteConfirmation() { return deleteConfirmation() },
    get deletingMessage() { return activity() === "delete" },
    regenerate: (target: MessageTarget) => { void run("regenerate", target) },
    supportsAnswerRetry,
    beginAnswerRetry,
    updateAnswerRetry,
    cancelAnswerRetry,
    submitAnswerRetry,
    get answerRetry() { return answerRetry() },
    get retryingAnswer() { return activity() === "retryAnswer" },
    get editing() { return editing() },
    get notice() { return notice() },
  }
}
