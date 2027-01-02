import { ArrowRightLeft, ArrowUp, BookText, ChevronDown, Ellipsis, FolderOpen, History, LayoutGrid, Lightbulb, LoaderCircle, Paperclip, Play, Plus, Repeat2, Square, Target, X } from "@lucide/solid"
import { createEffect, createMemo, createSignal, createUniqueId, Errored, For, lazy, Loading, onSettled, Show, untrack } from "solid-js"
import type { ImageRequestStatus } from "@services/chat/AgentService"
import { importWithLocalPreloadRecovery } from "@/runtime/preloadErrorPolicy"
import { canAnimateFeedback, motionTiming } from "@shared/theme/motion"
import type { Attachment, InputState } from "@shared/store/appStore/slices/inputStateSlice"
import { checkAnalysisWorkspace, type AnalysisWorkspace } from "./files/analysisWorkspace"
import { containsFilePath, recentReferences, type Reference } from "./files/references"
import { readLocalImage, watchFileDrops } from "@shared/services/FileOperationsService"
import { appStore } from "@shared/store/appStore/state"
import { newSessionPermissionStore } from "@shared/store/newSessionPermissionState"
import { createDraftCompletions } from "@services/chat/draftCompletion"
import { getBackendStorageScope } from "@services/api"
import { isSessionLoopCommand, supportsAutomaticSessionLoopStatus } from "@services/chat/sessionLoop"
import { getDraftCompletionEnabled, subscribeDraftCompletionEnabled } from "@shared/store/draftCompletionPreferenceState"
import type { SideChatIntent } from "@/lib/sideChatIntent"
import { createImageReview } from "./createImageReview"
import { fileToAttachment, imageFailureKey, localImageAttachment, splitImageDrop, type ChatImageAttachment } from "@/lib/chatImageAttachments"
import { peekPendingTemplatePrompt } from "@/lib/pendingTemplatePrompt"
import { isDefaultSupervisor, sessionDisplayTitle } from "@/lib/supervisor"
import { getRootModeFenceState } from "@/lib/rootModeTransitionState"
import { cn } from "@/lib/utils"
import { Button } from "../ui/button"
import { DropHint } from "../ui/DropHint"
import { Popover, PopoverContent, PopoverTrigger } from "../ui/popover"
import { DialogLayerMount } from "../ui/layer-scope"
import { composerControlClassName, composerIconButtonClassName } from "@/lib/composer/composerStyles"
import { createStoreSelector } from "../state/createStoreSelector"
import type { ComposerFocusSnapshot, ComposerInputHandle } from "../composer/ComposerEditor"
import { isSessionExecutionBlocked } from "@services/chat/sessionExecutionCompatibility"
import type { createGuidanceQueue } from "./guidance/createGuidanceQueue"
import { GuidanceQueueControls, GuidanceTimingControl } from "./guidance/GuidanceQueueControls"
import type { createRootModeAuthority } from "./model/createRootModeAuthority"
import type { createTicketIngress } from "./createTicketIngress"
import { createComposerModelControls } from "./model/createComposerModelControls"
import { RunInteractions } from "./RunInteractions"
import { ComposerModelControls } from "./model/ComposerModelControls"
import { createUiLocale, createUiText } from "../shell/uiText"
import type { createChat } from "./createChat"
import type { SkillDraft } from "./skillDraft"
import { createComposerCommands } from "./commands/createComposerCommands"
import { ComposerCommandMenus } from "./commands/ComposerCommandMenus"
import { LazyQuickTask } from "./LazyQuickTask"
import { classification, type QuickEntry } from "./quickTaskChoice"
import type { HomeActions } from "./home/HomeDashboard"
import { createDraftPrompt, NewChatProjectControl, NewChatPromptControl } from "./ComposerDraftControls"
import { ComposerInputHistory } from "./ComposerInputHistory"
import { NewSessionPermissionControl, PermissionModeControl } from "./permissions/PermissionModeControl"
import { createNewChatWorktree } from "../workspace/createNewChatWorktree"
import { LazyNewChatWorktreeControl } from "../workspace/LazyNewChatWorktreeControl"
import { WorktreePreparationNotice } from "../workspace/WorktreePreparationNotice"
import { ContextCompressionNotice } from "./compact/ContextCompressionNotice"
import { ContextUsageRing } from "./compact/ContextUsageRing"
import { ChatRunStatus } from "./status/ChatRunStatus"
import { createSessionLoopStatus } from "./status/createSessionLoopStatus"
import type { SessionFeaturePage, SessionFeatureTools } from "./status/sessionFeatures"
import { transcriptWorkWait } from "./status/transcriptWorkWait"
import { createLiveBootstrapRetry } from "./status/live-retry/createLiveBootstrapRetry"
import { DesktopDraftNotice } from "./DesktopDraftNotice"
import type { ExchangeTarget } from "./DraftExchangeDialog"
import type { createDesktopDrafts } from "./createDesktopDrafts"
import { useComposerDraftOrigin } from "../bootstrap/composerDraftOrigin"
import { useBambooVersion } from "../bootstrap/Root"
import { createComposerDraftRecovery, protectTransientDrafts, type ComposerDraftMode } from "./createComposerDraftRecovery"
import { LiveBootstrapRetryNotice } from "./status/live-retry/LiveBootstrapRetryNotice"

const composerLabels = {
  direct: { placeholder: "composer_follow_up_hint", action: "send_message_00881483" },
  after_round: { placeholder: "composer_interject_placeholder", action: "after_tool_call_252b019e" },
  after_run: { placeholder: "type_a_message_to_add_to_the_queue_38c6f67b", action: "add_to_queue_bc3b684c" },
} as const

type Chat = ReturnType<typeof createChat>
export type ImageDraftHandoff = { source: string; key: string; birth?: string; workspace?: AnalysisWorkspace }
type DraftIdentity = { key: string; lifetime: number }
type RecalledDraft = { text: string; revision: number; protectedDraft?: boolean }
// Share the attachment height with the privacy summary in short windows.
const thumbnailLimit = "clamp(2.25rem, 25dvh - 2.75rem, 4rem)"
const ImagePrivacy = lazy(() => importWithLocalPreloadRecovery(() => import("./ImagePrivacy")), { export: "ImagePrivacy" })
const AnalysisDialog = lazy(() => importWithLocalPreloadRecovery(() => import("./files/AnalysisDialog")), { export: "AnalysisDialog" })
const DraftExchangeDialog = lazy(() => importWithLocalPreloadRecovery(() => import("./DraftExchangeDialog")), { export: "DraftExchangeDialog" })
const ReferencePicker = lazy(() => importWithLocalPreloadRecovery(() => import("./files/ReferencePicker")), { export: "ReferencePicker" })
const ComposerEditor = lazy(() => import("../composer/ComposerEditor"), { export: "ComposerEditor" })

const legLabels = {
  held: "image_leg_held", not_attempted: "image_leg_none", failed: "image_leg_failed",
  attempted: "image_leg_attempted", unknown: "image_leg_unknown",
} as const

function ImageRouteStatus(props: { status: ImageRequestStatus }) {
  const text = createUiText()
  return <p role="status" class="mx-2 mb-1 text-xs text-muted-foreground" data-image-route="">
    {text("image_recent_route", { chat: text(legLabels[props.status.chat]), vision: text(legLabels[props.status.vision]) })}
  </p>
}

export type ComposerMounts = { activity: HTMLDivElement; progress: HTMLDivElement }
export type ComposerDraftEditor = {
  readonly hasDraft: boolean
  canQuoteToMain: (sessionId: string) => boolean
  skillDraft: SkillDraft
  insertIfEmpty: (sessionId: string, content: string) => boolean
}

export function ComposerPanel(props: {
  chat: Chat
  home?: HomeActions
  running: boolean
  guidanceQueue: ReturnType<typeof createGuidanceQueue>
  workspacePath: string | null
  setupNeedsModel?: boolean
  quick?: QuickEntry
  registerQuick?: (submit?: () => void) => void
  onQuickBusy?: (busy: boolean) => void
  inputId?: string
  projectId: string | null
  onSelectProject: (id: string | null) => void
  selectedWorktreePath: string | null
  worktreeRootRevision?: number
  draftEpoch: number
  imageHandoff?: ImageDraftHandoff
  desktopDrafts?: ReturnType<typeof createDesktopDrafts>
  onRecoveredMessage?: (session: string, message: string) => void
  onMoveImages?: (source: string, draft: InputState, restoredKey?: string, workspace?: AnalysisWorkspace) => void
  onReturnImages?: (handoff: ImageDraftHandoff, navigate: boolean) => void
  navigationVersion: () => number
  onOpenWorkspacePicker: () => void
  onOpenGoal: (sessionId: string) => void
  onOpenFeature?: (sessionId: string, page: SessionFeaturePage) => void
  registerFeatures?: (tools: SessionFeatureTools | undefined) => void
  registerProgress?: (mounts: ComposerMounts | undefined) => void
  onOpenUsage: (sessionId: string) => void
  onOpenWorkflowRuns: (sessionId: string) => void
  onOpenSideChat?: (intent?: SideChatIntent) => void
  rootAuthority: ReturnType<typeof createRootModeAuthority>
  ingress: ReturnType<typeof createTicketIngress>
  semantic: boolean
  draftRecoveryMode: ComposerDraftMode
  reference: { work_id: string; id: string; title: string } | null
  onClearReference: () => void
  canSendIngress: boolean
  captureSessionCreated: () => (sessionId: string, keepDraft?: boolean, preparedPath?: string) => void
  onPreviewImage: (url: string) => void
  onAttachmentsChange?: (attachments: readonly ChatImageAttachment[]) => void
  previewSupported?: boolean
  registerImageDrop?: (handler: ((files: FileList) => void) | null) => void
  onEditorChange?: (editor: ComposerDraftEditor | null) => void
  onSubmitMessage?: () => void
  onModelFailureChange?: (active: boolean) => void
  pageVisible?: boolean
}) {
  const text = createUiText()
  const locale = createUiLocale()
  let column!: HTMLDivElement
  let progressMount!: HTMLDivElement
  let activityMount!: HTMLDivElement
  let surface!: HTMLDivElement
  const [columnWidth, setColumnWidth] = createSignal(0)
  // A running turn also needs room for timing and Stop. Fold the delivery
  // labels together before the expanded tools push Send onto a second row.
  const compactDelivery = () => columnWidth() < 768
  const compactToolbar = () => columnWidth() > 0 && columnWidth() < 600
  const [moreOpen, setMoreOpen] = createSignal(false)
  const [moreLayer, setMoreLayer] = createSignal<HTMLDivElement | undefined>(undefined, { ownedWrite: true })
  const handoff = () => props.chat.currentSessionId ? undefined : props.imageHandoff
  const draftKey = () => props.chat.currentSessionId ?? handoff()?.key ?? ""
  const useToolsMenu = () => !draftKey() || compactToolbar()
  const prompt = createDraftPrompt()
  const projects = createStoreSelector(appStore, state => state.projects)
  const projectsAvailable = createStoreSelector(appStore, state => state.projectsAvailable)
  let toolsButton!: HTMLButtonElement
  let browsing = false
  const browse = (view: Parameters<HomeActions["open"]>[0]) => {
    if (!props.home) return
    browsing = true
    setMoreOpen(false)
    props.home.open(view, toolsButton)
  }
  const [recalledDrafts, setRecalledDrafts] = createSignal<ReadonlyMap<string, RecalledDraft>>(new Map())
  const ownedRecall = (key: string, revision: number) => {
    const saved = recalledDrafts().get(key)
    return saved?.revision === revision ? saved : undefined
  }
  const draftOrigin = useComposerDraftOrigin()
  const desktop = props.desktopDrafts
  const draftRecovery = createComposerDraftRecovery(
    draftOrigin,
    () => props.chat.currentSessionId,
    () => props.rootAuthority.isRoot && !props.rootAuthority.unsafe ? props.rootAuthority.authority?.birthToken : undefined,
    () => props.reference ? "work" : props.draftRecoveryMode,
    (id, revision) => {
      const saved = ownedRecall(id, revision)
      return saved?.protectedDraft ? "" : saved?.text
    },
    id => desktop?.owns(id) ?? false,
  )
  const focusEditor = () => {
    if (props.pageVisible !== false) surface.querySelector<HTMLElement>('[data-composer-editor][contenteditable="true"]')?.focus({ preventScroll: true })
  }
  const focusMovedDraft = (from: string) => {
    requestAnimationFrame(() => {
      if (surface.isConnected && draftKey() !== from && document.activeElement === document.body) focusEditor()
    })
  }
  createEffect(draftKey, () => { setMoreOpen(false) })
  onSettled(() => {
    let resizeFrame: number | undefined
    let focusFrame: number | undefined
    const measure = () => {
      const width = column.clientWidth
      if (!width) return
      const compact = width < 600
      if (!compact && draftKey() && moreOpen()) {
        const key = draftKey()
        setMoreOpen(false)
        if (focusFrame !== undefined) cancelAnimationFrame(focusFrame)
        focusFrame = requestAnimationFrame(() => {
          if (draftKey() === key && !compactToolbar()) focusEditor()
        })
      }
      setColumnWidth(width)
    }
    // Switching toolbars can resize the observed column during delivery.
    const observer = new ResizeObserver(() => {
      if (resizeFrame !== undefined) return
      resizeFrame = requestAnimationFrame(() => {
        resizeFrame = undefined
        measure()
      })
    })
    observer.observe(column)
    measure()
    return () => {
      observer.disconnect()
      if (resizeFrame !== undefined) cancelAnimationFrame(resizeFrame)
      if (focusFrame !== undefined) cancelAnimationFrame(focusFrame)
    }
  })
  const inputs = createStoreSelector(appStore, (state) => state.inputStates)
  const usage = createStoreSelector(appStore, (state) => {
    const id = props.chat.currentSessionId
    return id ? state.tokenUsages[id] ?? props.chat.currentChat?.config?.tokenUsage : undefined
  })
  const value = () => inputs()[draftKey()]?.content ?? ""
  const monitoredCommand = () => transcriptWorkWait(props.chat).monitoredCommand
  const running = () => props.running
  const liveRetry = createLiveBootstrapRetry({
    sessionId: () => props.chat.currentSessionId,
    running,
    root: () => props.rootAuthority.isRoot,
    stopRun: (sessionId, runId) => props.chat.stopRetryRun(sessionId, runId),
  })
  const rootControlsBlocked = () => {
    const id = props.chat.currentSessionId
    return props.rootAuthority.unsafe || Boolean(id && getRootModeFenceState(id) !== "clear")
  }
  const worktree = createNewChatWorktree({
    sessionId: () => props.chat.currentSessionId,
    projectId: () => props.projectId,
    workspacePath: () => props.workspacePath,
    existingPath: () => props.selectedWorktreePath,
    draftEpoch: () => props.draftEpoch,
    navigationVersion: props.navigationVersion,
  })
  const [focusWorktreeRoot, setFocusWorktreeRoot] = createSignal(false)
  const [worktreeNotice, setWorktreeNotice] = createSignal<{ message: string; isCurrent: () => boolean } | null>(null)
  const queue = props.guidanceQueue
  const localText = () => props.chat.currentChat?.localTextChat === true || props.rootAuthority.localText
  const [refused, setRefused] = createSignal<{ id: string; birth?: string }>()
  const textOnly = () => {
    const last = refused()
    return Boolean(props.chat.currentSessionId && (localText() ||
      last && props.chat.currentSessionId === last.id && props.chat.currentChat?.createdAtExact === last.birth))
  }
  const queuedSend = () => !props.semantic && Boolean(queue.sessionId && (running() || queue.hasUnconfirmed))
  const awaitingInteraction = () => Boolean(props.chat.pendingQuestion || props.chat.pendingApproval)
  const incompatible = () => props.chat.executionCompatibility.blocked || isSessionExecutionBlocked(props.chat.currentSessionId)
  const interactionBlocked = () => awaitingInteraction() || incompatible()
  const [predict, setPredict] = createSignal(getDraftCompletionEnabled())
  const [submitting, setSubmitting] = createSignal(false)
  createEffect(() => props.chat.currentSessionId && !submitting() && props.imageHandoff, entry => {
    if (entry) props.onReturnImages?.(entry, false)
  })
  let active = false
  // Match the text owner even when the sidebar opens a fresh task over a chat with images.
  const imageDraft = createMemo(() => inputs()[draftKey()]?.attachments)
  // Reuse the preview and its DOM node across edits. Identical files can share an id.
  const previews = new WeakMap<Attachment, ChatImageAttachment>()
  const arriving = new WeakSet<ChatImageAttachment>()
  const attachments = createMemo(() => (imageDraft() ?? []).map(item => {
    let preview = previews.get(item)
    if (!preview) {
      preview = { ...item, url: `data:${item.type};base64,${item.base64}` }
      previews.set(item, preview)
    }
    return preview
  }))
  const revealPreview = (image: HTMLImageElement, attachment: ChatImageAttachment) => {
    if (!arriving.delete(attachment)) return
    onSettled(() => {
      if (props.pageVisible === false || !canAnimateFeedback(image)) return
      const animation = image.animate([
        { opacity: .55, transform: "scale(.9)" },
        { opacity: 1, transform: "scale(1)" },
      ], motionTiming(image))
      return () => animation.cancel()
    })
  }
  const imageBlocked = () => textOnly() && Boolean(imageDraft()?.length)
  const hasDraft = () => Boolean(value().trim() || attachments().length)
  const desktopScope = () => {
    if (props.draftRecoveryMode !== "ordinary" || props.semantic || props.reference || props.quick) return
    const session = props.chat.currentSessionId
    const birth = props.rootAuthority.authority?.birthToken ?? (localText() ? props.chat.currentChat?.createdAtExact : undefined)
    return desktop?.scopeFor(handoff()?.source ?? session ?? "", handoff()?.birth ?? birth)
  }
  const desktopEntry = () => desktop?.get(desktopScope() ?? "")
  // Retained copies still require review on return, just as on reload.
  createEffect(createMemo(desktopScope), scope => {
    if (scope) untrack(() => desktop?.revisit(scope))
  })
  const desktopBlocked = () => {
    const entry = desktopEntry()
    return pendingEdit(draftKey()) || desktop?.needsReview(desktopScope() ?? "") ||
      entry && (entry.row.attempt || (!entry.input && !props.chat.currentSessionId && attachments().length))
  }
  createEffect(() => props.reference || props.draftRecoveryMode === "work" ? draftKey() : null,
    key => { if (key !== null) desktop?.detach(key) })
  const temporary = () => !props.chat.currentSessionId || textOnly() || attachments().length || inputs()[draftKey()]?.protectedDraft
    || ownedRecall(draftKey(), inputs()[draftKey()]?.contentRevision ?? 0)?.protectedDraft
  const canSave = () => Boolean(hasDraft() && temporary()
    && !ownedRecall(draftKey(), inputs()[draftKey()]?.contentRevision ?? 0))
  createEffect(() => {
    const key = draftKey()
    const input = inputs()[key]
    const original = input && ownedRecall(key, input.contentRevision)
    return { scope: desktopScope(), key, input: input && original ? { ...input, content: original.text } : input }
  }, ({ scope, key, input }) => {
    if (!scope || !input) return
    const failure = props.chat.sendFailure
    if (!input.content && !input.attachments.length && failure?.kind === "submission-unconfirmed" &&
      desktop?.get(scope)?.row.unconfirmed) {
      desktop.acknowledge(failure)
    }
    desktop?.track(scope, key, input)
  })
  const draftIdentity = createMemo<DraftIdentity>(() => ({
    key: draftKey(), lifetime: props.chat.currentSessionId ? draftRecovery.lifetime() : props.draftEpoch,
  }), {
    equals: (previous, next) => previous?.key === next.key && previous.lifetime === next.lifetime,
  })
  const [pendingInput, setPendingInput] = createSignal<DraftIdentity>()
  const pendingEdit = (key: string) => pendingInput()?.key === key && pendingInput() === draftIdentity()
  const unsaved = (key: string) => {
    if (pendingEdit(key)) return true
    const draft = inputs()[key]
    return Boolean(draft && !desktop?.saved(key, draft) && (draft.content.trim() || draft.attachments.length
      || ownedRecall(key, draft.contentRevision)?.text.trim() || (desktopEntry()?.input && desktopEntry()?.row.key === key)))
  }
  const transientDraft = createMemo(() => temporary() && unsaved(draftKey()) ? draftKey() : null)
  protectTransientDrafts(transientDraft, unsaved)
  const showResume = () => !hasDraft() && !props.semantic && !queuedSend() && props.chat.canResumeInterrupted
  createEffect(attachments, (current) => { props.onAttachmentsChange?.(current) })
  const [commandNotice, setCommandNotice] = createSignal<{ key: string; message: string } | null>(null)
  const restoreDesktop = (target: string) => {
    const scope = desktopScope()
    const key = draftKey()
    if (!scope || !desktop?.restore(scope, key)) return
    if (key && target.match(/^__image_draft__[a-f0-9-]{36}$/i)) {
      props.onMoveImages?.(key, appStore.getState().getInputState(key), target)
    }
    focusEditor()
  }
  const checkDesktop = async () => {
    const scope = desktopScope()
    const key = draftKey()
    const visit = props.navigationVersion()
    const result = scope && await desktop?.check(scope)
    if (!result) return
    const { receipt, id } = result
    if (receipt.status !== "unknown") props.chat.resolveFirstImage(id)
    if (desktopScope() !== scope || visit !== props.navigationVersion()) return
    if (receipt.status === "committed") props.onRecoveredMessage?.(receipt.sessionId, receipt.messageId)
    else setCommandNotice({ key, message: receipt.status === "unknown" ? text("desktop_still_unknown")
      : receipt.status === "not_admitted" ? text("desktop_not_admitted") : receipt.message })
  }
  const models = createComposerModelControls({
    chat: props.chat,
    draftKey,
    root: props.rootAuthority,
    independentTeam: () => !props.semantic,
    running: () => running() || awaitingInteraction(),
    disabled: () => incompatible() || submitting() || props.chat.submissionPending || props.chat.questionSubmitting || props.chat.approvalSubmitting ||
      queue.busy || queue.hasUnconfirmed || props.ingress.busy || props.ingress.pending || commands.busy,
  })
  createEffect(() => models.pendingSessionId,
    (id) => { props.chat.setModelSelectionSession?.(id) })
  createEffect(() => [draftKey(), props.pageVisible !== false && models.modelError !== null] as const,
    ([, active]) => { props.onModelFailureChange?.(active) })
  const imageReview = createImageReview(draftKey, imageDraft, () => inputs()[draftKey()]?.contentRevision)
  const imageRoute = createMemo(() => imageDraft()?.length && !textOnly() && !props.semantic && !queuedSend()
    ? models.imageRoute : undefined)
  const fallbackModel = () => { const route = imageRoute(); return typeof route === "object" ? route : undefined }
  const imageUnavailable = () => imageReview.busy() || imageReview.large() || imageRoute() === "unsupported"
  const submissionUnavailable = () => props.setupNeedsModel || interactionBlocked() || models.busy ||
    (!props.semantic && running() && !queue.sessionId) ||
    (props.semantic && (!props.canSendIngress || props.ingress.busy || props.ingress.activationPending || !!props.ingress.outbox.recovery()))
  const blocked = () => submissionUnavailable() || models.rootAdmissionBlocked
  const inputId = untrack(() => props.inputId) ?? createUniqueId()
  const mentionWorkspace = () => worktree.preparedPath ?? props.workspacePath
  const workspaceLabel = () => {
    const path = mentionWorkspace()
    return path ? path.split(/[\\/]/).filter(Boolean).at(-1) || path : text("select_working_directory_18240aa3")
  }
  const commands = createComposerCommands({
    chat: props.chat,
    draftKey,
    draftEpoch: () => props.draftEpoch,
    workspacePath: mentionWorkspace,
    inputId,
    running,
    blocked,
    hasAttachments: () => attachments().length > 0,
    queueBusy: () => queue.busy || queue.hasUnconfirmed,
    queuePending: () => queue.pending.length > 0,
    compactionWait: () => active || submitting() || models.busy || props.ingress.busy || props.ingress.pending,
    extraSessionRestricted: () => models.root.child || props.semantic,
    onLoopStatus: (status) => { loopStatus.accept(status) },
    openGoal: props.onOpenGoal,
    openLoop: props.onOpenFeature ? id => props.onOpenFeature?.(id, "loop") : undefined,
    openWorkflowRuns: props.onOpenWorkflowRuns,
    openSideChat: () => props.onOpenSideChat,
  })
  const recent = recentReferences()
  const referenceScope = () => JSON.stringify([draftOrigin() ?? getBackendStorageScope(), mentionWorkspace()])
  const [fileHover, setFileHover] = createSignal<"drop_to_reference_files" | "drop_to_add_images_6ccb05f2" | "drop_images_and_files">()
  let input: ComposerInputHandle | null = null
  onSettled(() => watchFileDrops((event) => {
    if (!event || !input || props.pageVisible === false
      || !surface.contains(document.elementFromPoint(event.left, event.top))) {
      setFileHover(undefined)
      return
    }
    const { images, references } = splitImageDrop(event.paths)
    if (!event.dropped) {
      setFileHover(!images.length ? "drop_to_reference_files" : references.length ? "drop_images_and_files" : "drop_to_add_images_6ccb05f2")
      return
    }
    setFileHover(undefined)
    setPicking(false)
    if (references.length) {
      input.insertFiles(references, event)
      recent.remember(referenceScope(), references.map(path => ({ path, local: true })))
    } else input.focus()
    if (images.length) void addFiles(images)
  }))
  const setInputRef = (handle: ComposerInputHandle | null) => {
    input = handle
    commands.setInputRef(handle)
    const currentSkill = () => {
      const chat = props.chat
      if (handle !== input || !chat.booted || appStore.getState().currentSessionId !== chat.currentSessionId
        || chat.selectionHistoryPending || props.quick || handoff() || props.semantic || textOnly()
        || (chat.currentSessionId && !commands.ordinarySessionId) || running() || chat.sending
        || queuedSend() || submissionPending() || blocked()) return undefined
      return commands.selectedSkill
    }
    props.onEditorChange?.(handle && {
      get hasDraft() { return Boolean(value() || imageDraft()?.length || commands.selectedSkill) },
      canQuoteToMain: key => handle === input && draftKey() === key &&
        !ownedRecall(key, appStore.getState().getInputState(key).contentRevision) &&
        !surface.querySelector('[data-composer-editor][data-composing="true"]'),
      insertIfEmpty,
      skillDraft: {
        current: currentSkill,
        apply(skill) {
          if (currentSkill() === undefined) return false
          commands.attachSkill(skill)
          return true
        },
        clear(id) {
          const selected = commands.selectedSkill
          if (input === handle && selected?.id === id) commands.clearSkill(selected)
        },
      },
    })
  }
  const featureSessionId = () => props.pageVisible !== false ? commands.ordinarySessionId : null
  const loopStatus = createSessionLoopStatus(featureSessionId, running,
    supportsAutomaticSessionLoopStatus(useBambooVersion()), getBackendStorageScope())
  onSettled(() => {
    const register = props.registerFeatures
    const registerProgress = props.registerProgress
    register?.({ get sessionId() { return featureSessionId() }, loop: loopStatus, commands })
    registerProgress?.({ activity: activityMount, progress: progressMount })
    return () => {
      register?.(undefined)
      registerProgress?.(undefined)
    }
  })
  const sideChatCommand = () => commands.isSideChatCommand(value())
  const loopDraft = () => isSessionLoopCommand(value())
  const sendLabels = createMemo(() => queuedSend() && !sideChatCommand() && !loopDraft()
    ? composerLabels[queue.mode] : composerLabels.direct)
  const submissionPending = () => imageReview.busy() || readingImages() || submitting() || props.chat.submissionPending || queue.busy || commands.busy
    || models.busy || (props.semantic && props.ingress.busy)
  let filePicker!: HTMLInputElement
  const focusSnapshots = new Map<string, { current: ComposerFocusSnapshot; lifetime: number }>()
  const [picking, setPicking] = createSignal(false)
  const pickerScope = createMemo(() => ({
    draft: draftIdentity(), scope: referenceScope(), epoch: props.draftEpoch,
    visible: props.pageVisible !== false, birth: props.chat.currentChat?.createdAtExact,
  }))
  const [exchange, setExchange] = createSignal<ExchangeTarget>()
  async function startFresh(scope: string) {
    const failure = props.chat.sendFailure
    if (desktop && await desktop.startFresh(scope) && failure) {
      desktop.acknowledge(failure)
      // Releasing the review can immediately restore the Quick composer,
      // which no longer supplies desktopScope(). Check the owner directly.
      if (scope === desktop.scopeFor("")) props.chat.discardFirstAttempt?.(failure)
    }
  }
  // The web and secondary windows have no local receipt controls. Only
  // offer the in-memory decision for the original input, never a saved copy.
  const firstDecision = () => {
    const entry = desktopEntry()
    if (draftKey() || props.quick || handoff() || desktopBlocked() || entry?.input && entry.row.unconfirmed) return
    return props.chat.unconfirmedFirstDraft?.(value().trim(), imageDraft())
  }
  function forgetDesktop(scope: string) {
    const failure = props.chat.sendFailure
    const entry = desktop?.get(scope)
    if (entry?.input && entry.row.unconfirmed && failure?.kind === "submission-unconfirmed") desktop?.acknowledge(failure)
    void desktop?.forget(scope)
  }
  const uncertain = () => {
    const entry = desktopEntry()
    const failure = props.chat.sendFailure
    return Boolean(entry?.row.attempt || entry?.input && entry.row.unconfirmed || desktop?.needsReview(desktopScope() ?? "") || queue.hasUnconfirmed ||
      (failure?.kind === "submission-unconfirmed" && !failure.rejectionCode && !failure.workspaceConflict && !desktop?.reviewed(failure)))
  }
  const exchangeScope = () => {
    const scope = desktopScope()
    const key = draftKey()
    if (!scope || handoff() || desktop?.unavailable() || desktop?.checking() || props.pageVisible === false ||
      props.chat.selectionHistoryPending || submissionPending() || props.ingress.pending || props.ingress.busy ||
      commands.selectedSkill || awaitingInteraction() || ownedRecall(key, inputs()[key]?.contentRevision ?? 0)) return
    return JSON.stringify([scope, key, props.navigationVersion(), props.draftEpoch, props.projectId, mentionWorkspace(),
      models.modelProvider, models.model, uncertain(), Boolean(desktopEntry())])
  }
  const openExchange = () => {
    const scope = exchangeScope()
    const owner = pickerScope()
    const key = draftKey()
    const draft = appStore.getState().getInputState(key)
    if (!scope || draft.referenceText || surface.querySelector('[data-composer-editor][data-composing="true"]')) return
    if (moreOpen()) { browsing = true; setMoreOpen(false) }
    setExchange({
      key, input: draft, uncertain: uncertain(), retained: Boolean(desktopEntry()),
      current() {
        const live = appStore.getState().getInputState(key)
        return owner === pickerScope() && exchangeScope() === scope && !live.referenceText &&
          draft.contentRevision === live.contentRevision && draft.attachments === live.attachments
      },
    })
  }
  createEffect(pickerScope, () => { setExchange(undefined) })
  const closeExchange = () => { setExchange(undefined); queueMicrotask(focusEditor) }
  const [analyzing, setAnalyzing] = createSignal(false)
  const [keepAsText, setKeepAsText] = createSignal(false)
  const hasPath = createMemo(() => containsFilePath(value()))
  const allowAnalysis = () => !handoff() && !props.semantic && !props.quick && !props.reference && !!props.onMoveImages
  createEffect(() => hasPath() && pickerScope(), () => { setKeepAsText(false) })
  createEffect(pickerScope, () => { setPicking(false); setAnalyzing(false) })
  const closeAnalysis = () => { setAnalyzing(false); queueMicrotask(focusEditor) }
  const closePicker = () => { setPicking(false); queueMicrotask(focusEditor) }
  const insertReferences = (scope: ReturnType<typeof pickerScope>, items: Reference[]) => {
    if (!input || !picking() || scope !== pickerScope()) return
    input.insertFiles(items.map(item => item.path))
    recent.remember(scope.scope, items)
    closePicker()
  }
  createEffect(inputs, (current) => {
    const saved = untrack(recalledDrafts)
    if (!saved.size) return
    // An acknowledgement or an edit in another pane invalidates the saved draft.
    const expired = Array.from(saved).filter(([key, draft]) => current[key]?.contentRevision !== draft.revision)
    if (!expired.length) return
    const next = new Map(saved)
    for (const [key] of expired) next.delete(key)
    setRecalledDrafts(next)
  })

  const rememberDraft = (key: string, draft?: RecalledDraft) => {
    const next = new Map(recalledDrafts())
    if (draft) next.set(key, draft)
    else next.delete(key)
    setRecalledDrafts(next)
  }
  // An empty editor may still own an original draft behind a recalled message.
  // Keep its revision in sync for both typing and starter insertions.
  const editDraft = (key: string, content: string, expectedRevision?: number, protect?: boolean) => {
    const store = appStore.getState()
    const current = store.getInputState(key)
    const saved = ownedRecall(key, current.contentRevision)
    draftRecovery.noteEditorInput(key, content)
    const privacy = protect || saved?.protectedDraft ? { protect: current }
      : protect === false ? { undoProtection: current } : undefined
    if (!store.setInputContentIfRevision(key, expectedRevision ?? current.contentRevision, content, privacy)) return false
    if (saved) rememberDraft(key, { ...saved, revision: appStore.getState().getInputState(key).contentRevision })
    return true
  }
  function insertIfEmpty(key: string, content: string) {
    const store = appStore.getState()
    if (!input || props.pageVisible === false || store.currentSessionId !== key || draftKey() !== key
      || commands.selectedSkill || awaitingInteraction() || submissionPending()
      || surface.querySelector('[data-composer-editor][data-composing="true"]')) return false
    const draft = store.getInputState(key)
    if (draft.content || draft.attachments.length || !editDraft(key, content, draft.contentRevision)) return false
    focusEditor()
    return true
  }
  const changeHistoryDraft = (identity: DraftIdentity, selection?: string): boolean => {
    if (draftIdentity() !== identity || surface.querySelector('[data-composer-editor][data-composing="true"]')) return false
    const store = appStore.getState()
    const key = identity.key
    const current = store.getInputState(key)
    const saved = ownedRecall(key, current.contentRevision)
    const content = selection ?? saved?.text
    if (content === undefined) return false
    if (content !== current.content) {
      draftRecovery.noteEditorInput(key, content)
      if (!store.setInputContentIfRevision(key, current.contentRevision, content,
        saved?.protectedDraft ? { protect: current } : undefined)) return false
      if (selection !== undefined) rememberDraft(key, {
        text: saved?.text ?? current.content,
        protectedDraft: saved ? saved.protectedDraft : current.protectedDraft,
        revision: appStore.getState().getInputState(key).contentRevision,
      })
    }
    if (selection === undefined) rememberDraft(key)
    return true
  }

  const predictions = createDraftCompletions()
  onSettled(() => {
    const unsubscribe = subscribeDraftCompletionEnabled(() => {
      const enabled = getDraftCompletionEnabled()
      if (!enabled) predictions.clear()
      setPredict(enabled)
    })
    return () => { unsubscribe(); predictions.clear() }
  })
  const completion = createMemo(() => {
    if (!predict() || inputs()[draftKey()]?.protectedDraft || hasPath() || value().includes("[File] ")) return undefined
    const session = props.chat.currentChat
    if (session?.historyWindow?.invalidated) {
      predictions.discard(session.id)
      return undefined
    }
    if (running() || props.chat.sending || props.chat.selectionHistoryPending
      || props.pageVisible === false) return undefined
    const lifetime = session ? session.createdAtExact ?? session.createdAt : props.draftEpoch
    const scope = JSON.stringify([draftOrigin() ?? getBackendStorageScope(), lifetime, props.projectId])
    return predictions.forSession(props.chat.currentSessionId, scope, props.chat.messages, session)
  })

  const imageSessionBirth = createMemo(() => props.chat.currentChat?.createdAtExact ?? props.chat.currentChat?.createdAt)
  const imageOwner = createMemo(() => ({
    draft: draftIdentity(), epoch: draftKey() ? undefined : props.draftEpoch, origin: draftOrigin(),
    birth: imageSessionBirth(),
  }))
  type ImageFailure = [ReturnType<typeof imageFailureKey>, string[]]
  const [imageFailure, setImageFailure] = createSignal<{ owner: ReturnType<typeof imageOwner>; groups: ImageFailure[] }>()
  const [imageRead, setImageRead] = createSignal<{ owner: ReturnType<typeof imageOwner>; done: Promise<void> }>()
  const readingImages = () => imageRead()?.owner === imageOwner()
  const addFiles = async (files: FileList | File[] | string[]) => {
    const owner = imageOwner()
    const key = owner.draft.key
    const images = Array.from<File | string>(files).filter(file => typeof file === "string" || file.type.startsWith("image/"))
    if (!images.length) return
    const previous = readingImages() ? imageRead()?.done : undefined
    let finish!: () => void
    const read = { owner, done: new Promise<void>(resolve => { finish = resolve }) }
    setImageRead(read)
    try {
      await previous
      const converted: ChatImageAttachment[] = []
      const failed = new Map<ReturnType<typeof imageFailureKey>, string[]>()
      for (const image of images) {
        if (!surface.isConnected || owner !== imageOwner()) return
        const name = typeof image === "string" ? image.split(/[\\/]/).pop()! : image.name
        try {
          converted.push(typeof image === "string"
            ? localImageAttachment(name, await readLocalImage(image)) : await fileToAttachment(image))
        } catch (error) {
          const reason = imageFailureKey(error)
          const names = failed.get(reason)
          if (names) names.push(name)
          else failed.set(reason, [name])
        }
      }
      if (!surface.isConnected || owner !== imageOwner()) return
      setImageFailure(failed.size ? { owner, groups: [...failed] } : undefined)
      if (!converted.length) return
      const additions = converted.map((preview, index) => {
        const { id, name, base64, size, type } = preview
        const item = { id, name, base64, size, type }
        previews.set(item, preview)
        if (index < 4) arriving.add(preview)
        return item
      })
      const store = appStore.getState()
      store.setAttachments(key, [...store.getInputState(key).attachments, ...additions])
    } finally {
      finish()
      if (read === imageRead()) setImageRead(undefined)
    }
  }
  onSettled(() => {
    const register = props.registerImageDrop
    if (!register) return
    register((files) => { void addFiles(files) })
    return () => register(null)
  })

  const canRetryIngress = () => props.semantic && props.canSendIngress && !props.setupNeedsModel &&
    !interactionBlocked() && !models.busy && !models.rootAdmissionBlocked &&
    !(props.ingress.outbox.recovery()?.request.images?.length && textOnly())
  const retryIngress = async () => {
    if (!canRetryIngress() || props.ingress.busy || active) return
    const origin = worktree.capture()
    const reference = props.ingress.outbox.recovery()?.request.in_reply_to
    const result = await props.ingress.outbox.retry(() => origin.isCurrent() && canRetryIngress())
    if (result?.kind === "accepted" && reference && origin.isCurrent() && props.reference?.id === reference)
      props.onClearReference()
  }
  const send = async () => {
    const key = draftKey()
    const draft = appStore.getState().getInputState(key)
    if (readingImages() || Boolean(desktopBlocked()) || imageUnavailable() || (draft.attachments.length && textOnly())) return
    const birth = props.chat.currentChat?.createdAtExact
    const newSession = !props.chat.currentSessionId
    const quick = !key && props.quick
    const intent = quick ? classification(quick.choice) : undefined
    if (quick && (!intent || !draft.content.trim() || !props.projectId || props.projectId !== quick.projectId ||
      quick.projects[props.projectId]?.status !== "active" || quick.projects[props.projectId]?.project_path_status !== "configured")) {
      setCommandNotice({ key, message: text(!intent ? "category_rules" : "quick_choose_project") })
      return
    }
    if (!key && props.projectId && (projectsAvailable() === false || projects()[props.projectId]?.status !== "active"
      || projects()[props.projectId]?.project_path_status !== "configured")) {
      setCommandNotice({ key, message: text("chat_project_unavailable") })
      return
    }
    const suppressDraftSubmission = draftRecovery.captureSubmission()
    if (commands.handleSideChat(draft) || commands.handleCompact(draft)) return
    const images = attachments()
    const submittedAttachments = draft.attachments
    const useQueue = queuedSend()
    const semantic = props.semantic
    const payload = images.length ? images.map(({ base64, name, size, type }) => ({ base64, name, size, type })) : undefined
    if ((!draft.content.trim() && !images.length) || (!semantic && !useQueue && props.chat.sending) ||
      props.chat.submissionPending || active || submissionUnavailable() || queue.busy || commands.busy) return
    if (models.rootAdmissionBlocked) {
      setCommandNotice({ key, message: text("the_root_permission_change_is_unconfirmed_sending_and_e_a75a6b4f") })
      return
    }
    active = true
    if (quick) props.onQuickBusy?.(true)
    setSubmitting(true)
    setCommandNotice(null)
    setImageFailure(undefined)
    const reference = props.reference
    const recalled = semantic ? ownedRecall(key, draft.contentRevision) : undefined
    const editor = recalled && draftIdentity()
    const sessionCreated = props.captureSessionCreated()
    const origin = worktree.capture()
    const team = semantic || useQueue ? undefined : models.thinking.teamRequest
    const submission = {
      team,
      projectId: props.projectId,
      workspacePath: props.workspacePath,
      images: payload,
      templatePrompt: key === "" ? peekPendingTemplatePrompt() : null,
      permissionMode: handoff() ? "default" as const : key === "" ? newSessionPermissionStore.getState().mode : undefined,
      rootOrchestrationOnly: newSession
        ? (draft.thinkingMode !== undefined ? draft.thinkingMode === "ultra" : models.requestValue)
        : undefined,
      thinkingMode: newSession ? team ? "standard" as const : draft.thinkingMode : undefined,
      reasoningSelection: newSession ? (handoff() ? models.thinking.ordinaryValue : draft.reasoningEffort) : undefined,
    }
    try {
      const workspace = handoff()?.workspace
      if (workspace) {
        const result = await checkAnalysisWorkspace(workspace)
        const latest = appStore.getState().getInputState(key)
        if (!origin.isCurrent() || workspace !== handoff()?.workspace || latest.contentRevision !== draft.contentRevision ||
            latest.attachments !== submittedAttachments || blocked()) return
        if (result.error || result.workspace?.path !== workspace.path || workspace.backend !== getBackendStorageScope()) {
          setCommandNotice({ key, message: text(result.error ?? "analysis_changed") })
          return
        }
      }
      const verdict = commands.handleSubmit(draft)
      if (verdict !== "pass") {
        if (await verdict !== "pass" || !origin.isCurrent() || blocked() ||
          semantic !== props.semantic || useQueue !== queuedSend() || draft.contentRevision !== appStore.getState().getInputState(key).contentRevision ||
          appStore.getState().getInputState(key).attachments !== submittedAttachments) return
      }
      const selectedSkill = commands.selectedSkill
      if (semantic && selectedSkill) {
        setCommandNotice({ key, message: text("ticket_enter_ticket_instructions_directly_in_the_mes_2bddd839") })
        return
      }
      if (origin.prepare) {
        try { submission.workspacePath = await origin.prepare() }
        catch {
          if (!origin.isCurrent()) return
          if (worktree.missingDraftRoot) {
            setWorktreeNotice(null)
            setMoreOpen(false)
            setFocusWorktreeRoot(true)
            return
          }
          setWorktreeNotice({
            message: worktree.error ?? text("chat_worktree_prepare_failed"),
            isCurrent: origin.isCurrent,
          })
          return
        }
        if (!origin.isCurrent()) return
      }
      let liveBootstrapResume = false
      if (!(semantic && key) && !useQueue) {
        const negotiated = liveRetry.prepareInitial()
        if (typeof negotiated === "boolean") liveBootstrapResume = negotiated
        else {
          liveBootstrapResume = await negotiated
          const draftChanged = draft.contentRevision !== appStore.getState().getInputState(key).contentRevision ||
            appStore.getState().getInputState(key).attachments !== submittedAttachments
          // Worktree preparation already committed to a frozen request. New
          // edits stay in the composer while that request proceeds.
          if (!origin.isCurrent() || blocked() || semantic !== props.semantic || useQueue !== queuedSend() ||
            (!origin.prepare && draftChanged)) return
        }
      }
      if (readingImages() || imageUnavailable() || (images.length && textOnly())) return
      // Only ordinary first images have a recoverable first-image request.
      // Quick creates its session separately and owns its retry key.
      const submissionScope = () => quick ? desktop?.scopeFor("") : desktopScope()
      if (quick !== (!key && props.quick)) return
      const scope = submissionScope()
      const saved = scope && desktop?.submission(scope, key, draft, Boolean(ownedRecall(key, draft.contentRevision)), Boolean(quick))
      const firstImage = newSession && !quick && images.length && saved ? saved.prepare : undefined
      const marking = saved && !firstImage && saved.markSaved()
      if (marking) {
        const visit = pickerScope()
        if (!await marking) {
          if (quick && origin.isCurrent() && scope && desktop?.get(scope)?.state === "failed")
            setCommandNotice({ key, message: text("desktop_save_failed") })
          saved.finish("rejected")
          return
        }
        const latest = appStore.getState().getInputState(key)
        if (!origin.isCurrent() || pickerScope() !== visit || submissionScope() !== scope || draftKey() !== key ||
          quick !== (!key && props.quick) || blocked() || semantic !== props.semantic || useQueue !== queuedSend() ||
          readingImages() || imageUnavailable() ||
          imageBlocked() || latest.contentRevision !== draft.contentRevision || latest.attachments !== submittedAttachments) {
          saved.finish("rejected")
          return
        }
      }
      if (origin.isCurrent()) props.onSubmitMessage?.()
      const finishDraftSubmission = suppressDraftSubmission(draft.contentRevision)
      const result = semantic && key
        ? await props.ingress.outbox.submit({
            session_id: key,
            message: draft.content.trim(),
            model: props.chat.currentChat?.config?.model ?? "",
            model_ref: props.chat.currentChat?.config?.model_ref ?? undefined,
            images: payload,
            ...(reference ? { thread_id: reference.work_id, in_reply_to: reference.id } : {}),
          }, draft, () => origin.isCurrent() && props.semantic && props.canSendIngress &&
            !interactionBlocked() && !models.busy && !models.rootAdmissionBlocked, revision => {
            // Reattach the hidden original only when this editor got the recalled text back.
            if (recalled && origin.isCurrent() && draftIdentity() === editor)
              rememberDraft(key, { ...recalled, revision })
          })
        : useQueue ? await queue.send(draft.content, payload) : await props.chat.send(draft.content, {
        ...submission,
        prepareFirstImage: firstImage,
        skillIds: selectedSkill ? [selectedSkill.id] : undefined,
        isOriginCurrent: origin.prepare || quick ? origin.isCurrent : undefined,
        ...(intent ? { quickTask: intent } : {}),
        ...(liveBootstrapResume ? { liveBootstrapResume: true } : {}),
      })
      if (team?.sessionId && draft.team) {
        const conflict = result.kind === "unconfirmed" && "rejectionCode" in result && result.rejectionCode === "root_chat_mode_conflict"
        if (conflict) appStore.getState().clearInputTeamIfCurrent(key, draft.team)
        if ((conflict || result.kind === "accepted") && props.chat.currentSessionId === team.sessionId)
          void props.rootAuthority.refresh(team.sessionId)
      }
      if (saved) {
        const failure = props.chat.sendFailure
        const ambiguous = result.kind === "unconfirmed" && !("rejectionCode" in result && result.rejectionCode) &&
          !(failure?.kind === "submission-unconfirmed" && failure.operationId === result.operationId && failure.workspaceConflict)
        if (ambiguous && !saved.ownsFailure() && failure?.kind === "submission-unconfirmed" && failure.operationId === result.operationId)
          desktop?.acknowledge(failure)
        saved.finish(result.kind === "accepted" ? "accepted" : ambiguous ? "unknown" : "rejected")
        if (scope && result.kind === "blocked" && "reason" in result && result.reason === "unconfirmed-request-changed")
          desktop?.revisit(scope)
      }
      finishDraftSubmission(result.kind !== "accepted" && result.kind !== "unconfirmed")
      if (result.kind === "blocked" && "reason" in result && result.reason === "local_chat_unsupported_input") {
        setRefused({ id: key, birth })
        if (origin.isCurrent()) focusEditor()
      }
      if (result.kind === "blocked" && "reason" in result && result.reason === "image_request_too_large")
        imageReview.setOversized({ images: submittedAttachments, revision: draft.contentRevision })
      if (result.kind === "unconfirmed" && origin.isCurrent()) focusEditor()
      if (result.kind !== "accepted") return
      const preparedPath = origin.prepare ? submission.workspacePath ?? undefined : undefined
      if (!key && !quick) sessionCreated(result.sessionId, undefined, preparedPath)
      // Quick drafts stay in the sidebar after navigation. Clear acknowledged revisions
      // even if the originating prepared worktree is no longer the active view.
      if (!quick && origin.prepare && (!origin.viewerIsCurrent() || (!result.navigated && !origin.isCurrent()))) return
      if (reference && origin.isCurrent() && props.reference?.id === reference.id) props.onClearReference()
      if (selectedSkill) commands.clearSkill(selectedSkill)
      if (semantic && key) return
      const latest = appStore.getState()
      const current = latest.getInputState(key)
      if (saved && images.length && (current.contentRevision !== draft.contentRevision || current.attachments !== submittedAttachments)) return
      if (images.length && latest.getInputState(key).attachments === submittedAttachments) latest.setAttachments(key, [])
      const cleared = latest.setInputContentIfRevision(key, draft.contentRevision, "")
      const afterAck = latest.getInputState(key)
      if (result.navigated && key !== result.sessionId && (!cleared || afterAck.attachments.length)) {
        latest.moveInputContentIfRevision(key, afterAck, result.sessionId)
      }
      if (quick) {
        const remaining = latest.getInputState(key)
        sessionCreated(result.sessionId, !!remaining.content || remaining.attachments.length > 0, preparedPath)
      }
      if (result.navigated && key !== result.sessionId) {
        if (draft.team) latest.clearInputTeamIfCurrent(key, draft.team)
        if (draft.thinkingModeRevision !== undefined) latest.clearInputThinkingModeIfRevision(key, draft.thinkingModeRevision)
        if (latest.inputStates[key]?.reasoningEffort === draft.reasoningEffort) latest.clearInputReasoningEffort(key)
      }
    } catch (error) {
      console.error("[solid-composer] Submission failed:", error)
      if (origin.isCurrent()) focusEditor()
    } finally {
      active = false
      if (quick) props.onQuickBusy?.(false)
      setSubmitting(false)
    }
  }

  onSettled(() => {
    props.registerQuick?.(() => { if (!draftKey() && props.quick) void send() })
    return () => props.registerQuick?.()
  })
  const inlineLocation = () => Boolean(props.projectId && !props.selectedWorktreePath)
  const locationControl = () => <LazyNewChatWorktreeControl focusEditor={focusEditor} projectId={props.projectId} workspacePath={props.workspacePath}
    inline={inlineLocation()} rootRevision={props.worktreeRootRevision}
    value={worktree.selection} onChange={worktree.select} automatic={worktree.automatic}
    disabled={worktree.locked || submitting() || props.chat.submissionPending}
    missingRoot={worktree.missingDraftRoot} focusRoot={focusWorktreeRoot() && worktree.missingDraftRoot}
    onRootFocused={() => setFocusWorktreeRoot(false)}
    preparedPath={worktree.preparedPath} error={worktree.error} />

  const secondaryControls = () => (
    <div class="flex min-w-0 max-w-full flex-wrap items-center gap-1" data-composer-secondary-controls="">
      <Button type="button" variant="ghost" size="icon" class={composerIconButtonClassName}
        aria-label={text("picker_add_files")} title={text("picker_add_files")}
        aria-haspopup="dialog" aria-expanded={picking() ? "true" : "false"}
        onClick={() => {
          if (moreOpen()) { browsing = true; setMoreOpen(false) }
          setPicking(open => !open)
        }}>
        <Paperclip class="size-4" />
        <Show when={useToolsMenu()}><span>{text("picker_add_files")}</span></Show>
      </Button>
      <Show when={desktopScope() && !handoff()}>
        <Button type="button" variant="ghost" size="icon" class={composerIconButtonClassName}
          aria-label={text("exchange_title")} title={text("exchange_title")} aria-haspopup="dialog"
          disabled={!exchangeScope()} onClick={openExchange}>
          <ArrowRightLeft class="size-4" aria-hidden="true" />
          <Show when={useToolsMenu()}><span>{text("exchange_title")}</span></Show>
        </Button>
      </Show>
      <Show when={props.onOpenFeature && featureSessionId()}>{id =>
        <Button type="button" variant="ghost" size="icon" class={composerIconButtonClassName}
          aria-label={text("plans_title")} title={text("plans_title")} data-session-plans=""
          onClick={() => {
            if (moreOpen()) { browsing = true; setMoreOpen(false) }
            props.onOpenFeature?.(id(), "guide")
          }}>
          <Target class="size-4" aria-hidden="true" />
          <Show when={useToolsMenu()}><span>{text("plans_title")}</span></Show>
        </Button>}
      </Show>
      <Show when={props.home}>{(home) => <>
        <button type="button" onClick={() => browse("templates")}><LayoutGrid />{text("home_templates")}</button>
        <Show when={home().showHistory()}>
          <button type="button" onClick={() => browse("history")}><History />{text("home_history")}</button>
        </Show>
        <Show when={home().showSuggestions()}>
          <button type="button" onClick={() => browse("suggestions")}><Lightbulb />{text("home_show_tips")}</button>
        </Show>
        <hr class="my-1" />
      </>}</Show>
      <Show when={draftKey() === ""}>
        <Show when={!props.quick}><NewChatProjectControl projectId={props.projectId} onSelect={props.onSelectProject} /></Show>
        <Show when={!inlineLocation()}>{locationControl()}</Show>
        <Show when={!props.projectId || props.selectedWorktreePath || worktree.preparedPath}>
          <button type="button" class={composerControlClassName}
            aria-label={workspaceLabel()} title={mentionWorkspace() || text("default_working_directory_3d80c40d")}
            onClick={() => { setMoreOpen(false); props.onOpenWorkspacePicker() }}>
            <FolderOpen class="size-4 shrink-0" />
            <span class="truncate">{workspaceLabel()}</span>
            <ChevronDown class="size-3 shrink-0 opacity-60" />
          </button>
        </Show>
        <NewChatPromptControl prompt={prompt} />
      </Show>
    </div>
  )

  const contextChip = "flex min-w-12 cursor-pointer items-center gap-1.5 rounded-lg bg-muted px-2.5 py-1.5 text-[13px] hover:bg-accent"
  const toolsMenu = () => (
    <Popover placement="top-start" open={moreOpen()} onOpenChange={setMoreOpen}>
      <PopoverTrigger ref={(element: HTMLButtonElement) => { toolsButton = element }}
        as={Button} type="button" variant="ghost" size="icon" class={cn(composerIconButtonClassName, "composer-touch", !draftKey() && "composer-add shrink-0 rounded-full bg-muted text-foreground hover:bg-accent")}
        aria-label={text("more_38844b13")} title={props.home ? [text("picker_add_files"), text("home_templates"), text("more_38844b13")].join(" · ") : text("more_38844b13")}>
        <Show when={!draftKey()} fallback={<Ellipsis class="size-4" />}><Plus class="size-4" /></Show>
      </PopoverTrigger>
      <PopoverContent ref={setMoreLayer} aria-label={text("more_38844b13")}
        onCloseAutoFocus={(event) => { if (browsing) { browsing = false; event.preventDefault() } }}
        class="composer-tools w-60 max-w-[calc(100vw-24px)] rounded-2xl p-1.5">
        <DialogLayerMount value={moreLayer}>{secondaryControls()}</DialogLayerMount>
      </PopoverContent>
    </Popover>
  )
  return (<>
    <RunInteractions chat={props.chat} />
    <div ref={(element) => { column = element }} data-composer-region="" data-composer-column=""
      data-composer-compact={String(compactToolbar())}
      class="chat-column relative min-w-0 shrink-0 pb-3 pt-1">
      <Show when={!draftKey() && props.quick}>{(entry) => (
        <div data-quick-path="" class="mb-1 flex min-w-0 flex-wrap items-center gap-1 px-2">
          <LazyQuickTask view="QuickPath" entry={entry()} />
        </div>
      )}</Show>
      <Show when={props.chat.quickFeedback && (props.chat.quickFeedback.sessionId ?? "") === draftKey() && props.chat.quickFeedback}>
        {(feedback) => <p role={feedback().error ? "alert" : "status"} class="mx-2 mb-2 break-words text-xs">{feedback().text}
          <Show when={feedback().created && props.quick}>
            <button class="ml-2 underline" type="button" disabled={props.quick?.disabled} onClick={() => {
              const target = props.chat.takeCreatedTask()
              if (target) props.quick?.onOpen(target.id, target.project)
            }}>{text("quick_open")}</button>
          </Show>
        </p>}
      </Show>
      <Show when={!localText() && Boolean(draftKey()) && !attachments().length && props.chat.imageRequestStatus}>
        {(status) => <ImageRouteStatus status={status()} />}
      </Show>
      <ContextCompressionNotice feedback={props.pageVisible === false ? null : props.chat.contextCompression}
        sessionId={props.pageVisible !== false && !localText() && props.chat.currentChat?.kind === "root" ? props.chat.currentSessionId : null}
        onActivity={commands.observeCompaction} onRestart={commands.restartCompaction} restartReady={!commands.compactUnavailable}
        manualPending={commands.compactPending} runActive={running()} />
      <Show when={props.pageVisible !== false}>
        <Show when={worktreeNotice()?.isCurrent() && worktreeNotice()} keyed>
          {(notice) => <WorktreePreparationNotice message={notice.message}
            onDismiss={() => setWorktreeNotice(null)} onRestoreFocus={focusEditor} />}
        </Show>
        <ChatRunStatus chat={props.chat} rootUnsafe={props.rootAuthority.unsafe}
          retryNoticeStatus={liveRetry.offer?.status}
          unassignedWorkspace={!draftKey() && !props.projectId ? props.workspacePath : null}
          retryDisabled={models.busy || submitting() || queue.busy || commands.busy || props.ingress.busy}
          localDraftBusy={Boolean(value() || imageDraft()?.length || interactionBlocked())}
          onEditLocal={(id, content) => {
            const identity = draftIdentity()
            const draft = appStore.getState().getInputState(id)
            if (identity.key !== id || draft.content || draft.attachments.length || interactionBlocked()) return
            if (changeHistoryDraft(identity, content)) focusEditor()
          }}
          onContinueEditing={() => document.getElementById(inputId)?.focus({ preventScroll: true })} />
        <LiveBootstrapRetryNotice offer={liveRetry.offer}
          disabled={props.chat.executionCompatibility.blocked || props.rootAuthority.unsafe || models.busy}
          onConfirm={() => {
            if (!rootControlsBlocked() && !models.busy && !isSessionExecutionBlocked(props.chat.currentSessionId)) void liveRetry.confirm()
          }}
          stopDisabled={props.chat.stopPending}
          onStop={() => { void liveRetry.stop() }}
          onRefresh={() => { if (!rootControlsBlocked()) void liveRetry.refresh() }} />
      </Show>
      <Show when={!props.semantic && queue.error}>
        <div role="alert" class="mx-auto mb-1 w-[calc(100%-1.5rem)] max-w-full rounded-lg border border-destructive/40 px-3 py-2 text-xs text-destructive">
          {queue.error}
        </div>
      </Show>
      <Show when={props.semantic && props.reference}>
        {(reference) => <div class="mx-2 mb-2 flex items-center gap-2 text-xs" data-testid="ticket-reference">
          <span>{text("ticket_reference", { title: reference().title })}</span>
          <button type="button" class="underline" disabled={props.ingress.pending} onClick={props.onClearReference}>
            {text("ticket_clear_reference_b2e538a2")}
          </button>
        </div>}
      </Show>
      <Show when={props.semantic && props.ingress.starting}>
        <p role="status" class="mx-2 mb-2 text-xs text-muted-foreground">{text("ticket_starting")}</p>
      </Show>
      <Show when={props.semantic && !props.ingress.starting &&
        (props.ingress.error || (props.ingress.pending || props.ingress.outbox.recovery()) && !props.ingress.busy)}>
        <div role="alert" class="mx-2 mb-2 text-xs text-destructive">
          {props.ingress.error ?? text(props.ingress.outbox.recovery()?.state === "rejected" ? "desktop_not_admitted"
            : "ticket_the_previous_message_is_not_confirmed_retry_w_7369504e")}
          <Show when={props.ingress.outbox.recovery()}>{row => <>
            <button type="button" class="ml-2 underline" disabled={!canRetryIngress() || props.ingress.busy}
              onClick={() => void retryIngress()}>{text("discussion_retry_send")}</button>
            <Show when={row().state === "rejected"}>
              <button type="button" class="ml-2 underline" onClick={props.ingress.outbox.dismissRejected}>
                {text("remove_6135d415")}
              </button>
            </Show>
          </>}</Show>
          <Show when={props.ingress.canRetryStart}>
            <button type="button" class="ml-2 underline" onClick={() => void props.ingress.retryExecute()}>
              {text("ticket_retry_start_47d5cd3e")}
            </button>
          </Show>
        </div>
      </Show>
      <Show when={commandNotice()?.key === draftKey()}><p role="alert" class="mx-2 mb-2 text-xs text-destructive">
        {commandNotice()?.message}
      </p></Show>
      <Show when={imageFailure()?.owner === imageOwner() && imageFailure()}>{failure =>
        <div role="alert" class="mx-2 mb-2 break-words text-xs text-destructive">
          <For each={failure().groups}>{([reason, names]) => {
            // Keep the recovery instruction visible. A batch or a single
            // lengthy basename gets a compact count and optional detail list.
            const showNames = names.length > 1 || names[0].length > 48
            const label = () => showNames ? text("count_files", { count: names.length }) : names[0]
            return (
              <div class="mb-1 last:mb-0">
                <p>{text(reason, { names: label() })}</p>
                <Show when={showNames}>
                  <details>
                    <summary class="cursor-pointer underline">{text("image_attach_affected_filenames")}</summary>
                    <ul class="max-h-24 list-disc overflow-y-auto break-all pl-5">
                      <For each={names}>{name => <li>{name}</li>}</For>
                    </ul>
                  </details>
                </Show>
              </div>
            )
          }}</For>
        </div>
      }</Show>
      <Show when={allowAnalysis() && hasPath() && !keepAsText()}>
        <div class="mx-2 mb-1 flex flex-wrap items-center gap-x-3 text-xs">
          <span class="text-muted-foreground">{text("analysis_hint")}</span>
          <button type="button" class="py-1 font-medium text-primary hover:underline" disabled={submissionPending()}
            onClick={() => setAnalyzing(true)}>{text("analysis_open")}</button>
          <button type="button" class="py-1 text-muted-foreground hover:underline"
            onClick={() => { setKeepAsText(true); focusEditor() }}>{text("analysis_keep")}</button>
        </div>
      </Show>
      <Show when={exchange()} keyed>{target =>
        <Loading fallback={<p role="status">{text("loading_4927a53b")}</p>}>
          <DraftExchangeDialog target={target} close={closeExchange} />
        </Loading>}
      </Show>
      <Show when={allowAnalysis() && analyzing() && pickerScope()} keyed>{scope =>
        <Loading fallback={<p role="status">{text("loading_4927a53b")}</p>}>
          <AnalysisDialog provider={models.modelProvider} close={closeAnalysis} onInsert={snapshot => {
            if (scope !== pickerScope() || submissionPending()) return
            const store = appStore.getState()
            const draft = store.getInputState(draftKey())
            store.setInputContent(draftKey(), draft.content ? draft.content + "\n\n" + snapshot : snapshot)
            closeAnalysis()
          }} onPrepare={workspace => {
            if (scope !== pickerScope() || submissionPending()) return
            const source = draftKey()
            props.onMoveImages?.(source, appStore.getState().getInputState(source), undefined, workspace)
            closeAnalysis()
          }} />
        </Loading>}
      </Show>
      <Show when={imageBlocked() || handoff()}>
        <div class="mx-2 mb-2 flex flex-wrap items-center justify-between gap-2 rounded-lg bg-muted p-2 text-sm">
          <Show when={handoff()} fallback={<>
            <span role="status" class="min-w-0 flex-1 basis-56">{text("local_image_limit")}</span>
            <Button type="button" size="sm" disabled={submissionPending()} onClick={event => {
              const source = draftKey()
              const draft = inputs()[source]
              if (draft && imageBlocked()) props.onMoveImages?.(source, draft)
              if (event.detail === 0) focusMovedDraft(source)
            }}>{text("local_image_move")}</Button>
          </>}>{entry => <>
            <span role="status" class="min-w-0 flex-1 basis-56 break-words">{entry().workspace
              ? text("analysis_review", { path: entry().workspace?.path, provider: models.modelProvider ?? text("not_set_2f5f1d6f") }) : text("local_image_review")}</span>
            <Button type="button" size="sm" variant="outline" disabled={submissionPending()}
              onClick={event => {
                const current = entry()
                props.onReturnImages?.(current, true)
                if (event.detail === 0) focusMovedDraft(current.key)
              }}>{text("local_image_return")}</Button>
          </>}</Show>
        </div>
      </Show>
      <Show when={transientDraft() !== null}>
        <p role="status" class="mx-2 mb-1 text-xs text-muted-foreground">{text("draft_lost_on_reload")}</p>
      </Show>
      <Show when={desktopScope()}>{scope => <DesktopDraftNotice drafts={desktop!} scope={scope()} draftKey={draftKey()}
        unsaved={unsaved(draftKey())}
        unconfirmed={uncertain()}
        onStartFresh={() => { void startFresh(scope()) }}
        onForget={() => forgetDesktop(scope())}
        busy={submissionPending() || pendingEdit(draftKey())} canSave={canSave() && !desktop?.unavailable()} occupied={hasDraft()} onRestore={restoreDesktop}
        onCheck={() => { void checkDesktop() }} />}</Show>
      <Show when={firstDecision()} keyed>{failure =>
        <div class="mx-2 mb-1 flex flex-wrap items-center gap-x-2 text-xs text-muted-foreground">
          <span role="status">{text("desktop_uncertain")}</span>
          <Button type="button" size="sm" variant="outline" disabled={submissionPending()} onClick={() => {
            if (!submissionPending() && firstDecision() === failure) props.chat.discardFirstAttempt(failure)
          }}>{text("desktop_new_draft")}</Button>
        </div>
      }</Show>
      <Show when={desktop?.unavailable() && canSave()}><p role="alert" class="mx-2 text-xs">{text("desktop_save_failed")}</p></Show>
      <Show when={props.onOpenFeature && featureSessionId() && /^\/loop\s+$/i.test(value())}>
        <Button type="button" size="sm" variant="ghost" class="mb-1 text-xs text-muted-foreground"
          onClick={commands.openLoopSetup}><Repeat2 aria-hidden="true" />{text("plans_loop_setup")}</Button>
      </Show>
      <Show when={!draftKey()}>
        <Show when={inlineLocation()}>{locationControl()}</Show>
        <Show when={worktree.busy}><span role="status" class="px-2 text-xs text-muted-foreground">
          {text("chat_worktree_preparing")}
        </span></Show>
        <div class="draft-context flex gap-1.5 overflow-x-auto">
          <Show when={!props.quick && projectsAvailable() !== false}>
            <button type="button" class={contextChip} data-new-chat-destination="" onClick={() => setMoreOpen(true)}>
              <span class="truncate">{text("project_79f326be")} · {props.projectId
                ? projects()[props.projectId]?.name ?? props.projectId : text("no_project_4fdaa950")}</span>
            </button>
          </Show>
          <Show when={mentionWorkspace() && !props.projectId}>
            <button type="button" class={contextChip} onClick={props.onOpenWorkspacePicker} title={mentionWorkspace() ?? undefined}
              aria-label={text("working_directory_3db7b06b") + " · " + workspaceLabel()}>
              <FolderOpen /><span class="truncate">{workspaceLabel()}</span>
            </button>
          </Show>
          <Show when={prompt.active() && !prompt.active()?.isDefault && prompt.active()}>{(choice) =>
            <button type="button" class={contextChip} onClick={() => setMoreOpen(true)} title={text("system_prompt_b9068145", { v0: choice().name })}>
              <BookText /><span class="truncate">{choice().name}</span>
            </button>
          }</Show>
        </div>
      </Show>
      <Show when={picking() && pickerScope()} keyed>{scope =>
        <Loading fallback={<p role="status">{text("loading_4927a53b")}</p>}>
          <ReferencePicker workspace={mentionWorkspace()} recents={recent.read(scope.scope)}
            session={{ session: props.chat.currentSessionId ?? "", birth: scope.birth, workspace: props.chat.currentChat?.config.workspacePath,
              project: props.chat.currentChat?.config.projectId, supported: Boolean(props.previewSupported) }}
            onInsert={items => insertReferences(scope, items)}
            onAnalyze={allowAnalysis() && !submissionPending() ? () => { setPicking(false); setAnalyzing(true) } : undefined}
            onImages={() => { closePicker(); filePicker.click() }}
            close={closePicker} />
        </Loading>}
      </Show>
      <div data-composer-status="">
        <div ref={element => { activityMount = element }} data-activity-mount="" />
        <div ref={element => { progressMount = element }} data-progress-mount="" />
      </div>
      <div ref={(element) => { surface = element }} data-composer-surface="" data-submitting={submitting() ? "" : undefined}
        class={cn("min-w-0 rounded-2xl border border-input bg-card p-1.5", draftKey() && "session-composer")}
        style={fileHover() ? { position: "relative", "box-shadow": "none", "border-color": "transparent" } : undefined}>
        <Show when={fileHover()}>{hint => <DropHint label={text(hint())} />}</Show>
        <Show when={attachments().length}>
          <div data-composer-attachments=""
            class="max-h-[clamp(5.25rem,calc(35dvh-2rem),16rem)] overflow-y-auto overscroll-contain scroll-py-1 px-2 py-1">
            <Show when={!textOnly()}>
              <div class="mb-1 text-xs text-muted-foreground" role="status">
                <Show when={imageRoute() === "unsupported"}><p class="text-destructive">{text("image_route_unsupported")}</p></Show>
                <Show when={imageRoute() === "unknown"}><p>{text("image_route_unknown")}</p></Show>
                <Show when={fallbackModel()}>{route =>
                  <p>{text("image_route_fallback", { model: route().provider + " / " + route().model })}</p>}
                </Show>
                <Show when={imageReview.large() || imageReview.refused() || imageReview.compressed()}>
                  <p>{text(imageReview.large() ? "image_request_limit" : imageReview.refused() ? "image_request_rejected" : "image_compressed")}</p>
                  <button type="button" disabled={submissionPending()} class="min-h-8 text-primary underline"
                    onClick={() => { void imageReview.update() }}>
                    {text(imageReview.compressed() ? "image_restore" : "image_compress")}
                  </button>
                  <Show when={imageReview.failed()}><p>{text("image_compression_failed")}</p></Show>
                </Show>
              </div>
            </Show>
            <Show when={!textOnly() && props.pageVisible !== false}>
              <Errored fallback={() => <p role="alert" class="mb-1 text-xs text-muted-foreground">
                {text("image_pixels_unchecked")} · {text("image_message_unchecked")}
              </p>}>
                <Loading fallback={<span class="text-xs text-muted-foreground">{text("image_pixels_unchecked")}</span>}>
                  <ImagePrivacy message={value()} session={draftKey()} revision={inputs()[draftKey()]?.contentRevision}
                    attachments={attachments()} />
                </Loading>
              </Errored>
            </Show>
            <div class="flex flex-wrap gap-2">
              <For each={attachments()}>{(attachment) => (
                <div class="relative">
                  <button type="button" onClick={() => props.onPreviewImage(attachment.url)}
                    class="block overflow-hidden rounded-lg border">
                    <img ref={element => revealPreview(element, attachment)}
                      class="size-16 bg-muted object-contain" style={{ "max-width": thumbnailLimit, "max-height": thumbnailLimit }}
                      src={attachment.url} alt={attachment.name} />
                  </button>
                  <button type="button" aria-label={text("remove_image_86d72aab")}
                    class="absolute -right-1 -top-1 rounded-full bg-background p-1"
                    onClick={() => appStore.getState().setAttachments(draftKey(),
                      (imageDraft() ?? []).filter(item => previews.get(item) !== attachment))}>
                    <X class="size-3.5" />
                  </button>
                </div>
              )}</For>
            </div>
          </div>
        </Show>
        <ComposerCommandMenus commands={commands} />
        <Loading fallback={<div data-composer-editor="" aria-hidden="true" class="min-h-11 w-full px-2 py-2 text-base" />}>
        <Show when={draftIdentity()} keyed>
          {(entry) => {
            const saved = focusSnapshots.get(entry.key)
            const previous = saved?.lifetime === entry.lifetime ? saved : { current: null, lifetime: entry.lifetime }
            focusSnapshots.set(entry.key, previous)
            return <ComposerEditor
              id={inputId}
              value={value()}
              busy={submissionPending()}
              label={text("messages_4da199fa")}
              title={text("enter_to_send_shift_enter_for_a_new_line_b6153e81")}
              placeholder={text(props.home ? "home_draft_hint" : !draftKey() || (props.chat.currentChat
                && isDefaultSupervisor(props.chat.currentChat) && !props.chat.messages.length && !running())
                ? "send_a_message_ae2f86f0" : sendLabels().placeholder)}
              inputRef={setInputRef}
              mentionsEnabled={Boolean(mentionWorkspace())}
              mentionScope={mentionWorkspace()}
              protectedDraft={inputs()[entry.key]?.protectedDraft}
              onPendingInput={desktopEntry()?.input ? pending => {
                if (pending && draftIdentity() === entry) setPendingInput(entry)
                else if (!pending) setPendingInput(current => current === entry ? undefined : current)
              } : undefined}
              onChange={(content, protect) => editDraft(entry.key, content, undefined, protect)}
              onSubmit={() => { void send() }}
              onAddFiles={(files) => { void addFiles(files) }}
              onSuggestionChange={commands.setFileSuggestion}
              focusSnapshot={previous}
              draftCompletion={completion()}
            />
          }}
        </Show>
        </Loading>
        <div data-composer-toolbar="" class="flex flex-wrap items-center gap-1">
          <input ref={(element) => { filePicker = element }} type="file" multiple accept="image/*" hidden onChange={(event) => {
            if (event.currentTarget.files) void addFiles(event.currentTarget.files)
            event.currentTarget.value = ""
          }} />
          <div class="flex min-w-0 max-w-full flex-wrap items-center gap-1"
            data-composer-new-actions={!draftKey() ? "" : undefined}
            style={{ flex: !draftKey() ? "0 0 auto" : compactToolbar() ? "1 0 auto" : "1 1 auto" }}>
            <Show when={!draftKey()}>{toolsMenu()}</Show>
            <Show when={props.chat.currentSessionId} keyed fallback={<Show when={!handoff()}><NewSessionPermissionControl /></Show>}>
              {(id) => <Show when={!localText()} fallback={
                <span class="px-2 text-xs text-muted-foreground" title={text("local_chat_permissions_help")}>
                  {text("local_chat_permissions_fixed")}
                </span>
              }>
                <PermissionModeControl sessionId={id} title={sessionDisplayTitle(props.chat.currentChat, text("personal_bot_title")) || id} />
              </Show>}
            </Show>
            <Show when={props.chat.currentSessionId ? draftIdentity() : null} keyed>
              {(entry) => {
                const session = createMemo(() => {
                  const current = props.chat.currentChat
                  return current?.id === entry.key ? current : null
                })
                return <ComposerInputHistory
                  session={session()}
                  canRestore={Boolean(ownedRecall(entry.key, inputs()[entry.key]?.contentRevision ?? 0))}
                  onSelect={(content) => changeHistoryDraft(entry, content)}
                  onRestore={() => changeHistoryDraft(entry)}
                  focusEditor={() => { if (draftIdentity() === entry) focusEditor() }}
                />
              }}
            </Show>
            <Show when={draftKey()}>
              <Show when={compactToolbar()} fallback={secondaryControls()}>{toolsMenu()}</Show>
            </Show>
            <Show when={!props.semantic}>
              <GuidanceQueueControls sessionId={queue.sessionId} queue={queue} onPreview={props.onPreviewImage} />
            </Show>
            <Show when={typeof props.chat.outputRate === "number"}>
              <span data-output-rate="" class="ml-auto max-w-full text-xs tabular-nums text-muted-foreground [overflow-wrap:anywhere]"
                title={text("estimated_from_streamed_text_not_used_for_billing_1de5fc8d")}>
                {text("output_rate", { rate: props.chat.outputRate?.toLocaleString(locale(), { minimumFractionDigits: 1, maximumFractionDigits: 1 }) })}
              </span>
            </Show>
          </div>
          <div class={cn("composer-delivery ml-auto flex min-w-0 max-w-full items-center justify-end gap-1",
            columnWidth() < 440 && queuedSend() && !loopDraft() && models.thinking.ordinaryTeam && "team-rows")}>
            <ContextUsageRing compact={queuedSend() ? compactDelivery() : columnWidth() < 460} usage={usage()} onClick={() => {
              const id = props.chat.currentSessionId
              if (id) props.onOpenUsage(id)
            }} />
            <ComposerModelControls controls={models} compact={compactToolbar()} onRestoreFocus={focusEditor} />
            <Show when={queuedSend() && !loopDraft()}><GuidanceTimingControl queue={queue} compact={compactDelivery()} disabled={blocked() || submitting()} /></Show>
            <Show when={running() || (props.chat.sending && !props.chat.submissionPending)}>
              <Button size="icon" class="composer-touch composer-primary size-8 rounded-full" type="button"
                aria-label={text(monitoredCommand() ? "stop_background_command" : "stop_generation_9ad0aac3")}
                disabled={monitoredCommand() ? props.chat.backgroundCommandStopStatus === "stopping" : props.chat.stopPending} onClick={() => {
                  if (!monitoredCommand()) liveRetry.cancelForStop()
                  void props.chat.stop()
                }}>
                <Square class="size-4" fill="currentColor" />
              </Button>
            </Show>
            <Show when={!submissionPending()} fallback={
              <Button size="icon" class="composer-touch composer-primary size-8 rounded-full" type="button" disabled
                aria-label={text(commands.compactBusy ? sendLabels().action : "sending_2d88d503")}>
                <Show when={!commands.compactBusy} fallback={<ArrowUp aria-hidden="true" />}>
                  <LoaderCircle class="size-4 motion-safe:animate-spin" aria-hidden="true" />
                </Show>
              </Button>
            }>
              <Show when={!props.chat.sending || queuedSend() || props.semantic || sideChatCommand() || loopDraft()}>
                <Button size="icon" class="composer-touch composer-primary size-8 rounded-full" type="button"
                  aria-label={text(showResume() ? "resume_interrupted_chat" : sendLabels().action)}
                  title={showResume() ? text("resume_interrupted_chat") : undefined}
                  disabled={!props.chat.booted || imageBlocked() || Boolean(desktopBlocked()) || imageUnavailable() || (showResume()
                    ? blocked()
                    : !hasDraft() || (!sideChatCommand() && submissionUnavailable()))}
                  onClick={() => {
                    if (showResume()) void props.chat.resumeInterrupted()
                    else void send()
                  }}>
                  <Show when={showResume()} fallback={<ArrowUp />}>
                    <Play class="size-4" fill="currentColor" aria-hidden="true" />
                  </Show>
                </Button>
              </Show>
            </Show>
          </div>
        </div>
      </div>
    </div>
  </>)
}
