import { appendSideAnswer, SIDE_CHAT_FEATURE } from "../../src/services/chat/sideChatProtocol"
import type { SideIntent } from "./SideExchange"
import type { ProjectTicketLink } from "./ProjectService"
import { createGoalMemory } from "./ProjectGoalMemory"
import { separateDraft, type DetachedDraft } from "./DetachedDraft"
import { sideReference, matchesReference, type SideReference } from "./SideReference"
import { createEditorBinding } from "./EditorBinding"
import { IngressProblem, type WorkBinding, type WorkReference } from "./SupervisorIngress"
import { supervisorOutbox, type SuspendedWork } from "./SupervisorOutbox"
import { createExitReview } from "./DesktopExit"
import { DEFAULT_SUPERVISOR_SESSION_ID, PERSONAL_ASSISTANT_FEATURE } from "../../src/lib/supervisor"
import { drafts as recoveryRecords, forProfile, sameRecoveryScope, type RecoveryScope } from "./LocalRecovery"
import { discardDiscussionDrafts } from "./DiscussionRecovery"
import { composerRecovery, type Recalled, type TextCheckpoint } from "./ComposerRecovery"
import { draftScope, hasContent, type DraftContent } from "./DraftStorage"
import { createRetention } from "./RetainedDrafts"
import { withdrawnDrafts } from "./WithdrawnDrafts"
import type { Guidance } from "./SessionActions"
import { nativeProfileScope, profileVisit } from "./ProfileIdentity"
import { nativeText } from "./locales/native"
import { commandWait, canCancelCommand, cancelCommand } from "./CommandObservation"
import { createDock } from "./WorkbenchLayout"
import { pendingImports } from "./PendingImports"
import { isLocalTextChatId, loopback, observeLocalTurn } from "./LocalChat"
import { connectionAuthorization, hasSignIn, isBundledEngine, managedOrigin, sameAuthorization, signIn, signOut, watchAuthorization, type SignIn } from "./Transport"
import { exceedsChatLimit } from "../../src/lib/chatImagePolicy"
import { imageAdmission, reviewImages } from "./ImageAdmission"
import { imageDraft, type Attachment } from "./attachments"
import { recheckPermission } from "./ComposerPermission"
import { fileDraft, fileMessage, unverifiedFiles, type ReviewedFile } from "./fileDraft"
import { readConfirmedSession, changeRootMode } from "./RootMode"
import { readProtectedSession } from "./ProtectedIngress"
import { checkOwner } from "./settingsCatalog"
import { createPathReview } from "./FileReferences"
import { readPictures, splitDrop, type FileDrop } from "./DropImages"
import { photoDestination, photoSource, verifyPhotoSource, type PhotoOrigin } from "./PhotoSource"
import { loadSnapshot, type Snapshot as ProviderSnapshot } from "./ProviderAPI"
import { modelPending, readVerification } from "./ModelVerification"
import { importedProfile } from "./ProfileIdentity"
import { watchMagpie, type MagpieConnection } from "./Magpie"
import { localMagpieOrigin, type MagpieHandoff } from "../../src/services/config/magpieProtocol"
import { createPreferences, localize as l, text as tr } from "./preferences"
import { batch, cleanup, computed, effect, lifecycle, setColorScheme, signal, Storage, untracked, wakeCount } from "nsh"
import {
  applyMessageChannelControl,
  applyMessageChannelEvent,
  applyMessageHistory,
  prependHistory,
  readHistoryPrefix,
  type HistoryWindow,
  emptyMessageTranscript,
  messageTranscriptToUi,
  type MessageTranscriptState,
  type TranscriptRow,
} from "./messageProjection"
import type { ModelGroup, PickerModelRef, PickerSelection, OrdinaryEffort } from "./modelEffort"
import { editSidebar, SidebarChanged, sidebarTarget, verifySidebarVersion, type SidebarCheck, type SidebarEdit, type SidebarView } from "./SidebarReceipt"
import { createSidebarChecks } from "./SidebarRecheck"
import { sameTarget } from "./SessionBatch"
import {
  BambooResponseError,
  type PermissionMode,
  readGroups,
  readSession,
  saveSession,
  type Connection,
  matchesLifetime,
  type SessionEdit,
  type SessionLifetime,
  type SessionSnapshot,
} from "./BambooSession"
import * as api from "./BambooChat"

export type InspectorTab =
  "details" | "files" | "actors" | "side" | "browser" | "workflows" | "review" | "work" | "tasks"
type Appearance = "system" | "light" | "dark"
const backendKey = "lotus.backend"
const sessionKey = (base: string) => "lotus.session." + base
const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error))
type ManagedVisit = NonNullable<ReturnType<typeof profileVisit>> & {
  owner: boolean
  credential: boolean
  memory: string
  sameAccount(): boolean
}
type DraftPosition = {
  interruption?: symbol
  prefix: string; session: string; project: string; path: string; quick: boolean; unsaved: boolean; work?: SuspendedWork
}
type FirstDelivery = { id: string; current(): boolean }
type DraftMark = {
  token: symbol
  copy?: string
  automatic?: { scope: RecoveryScope; value: string }
}
type Draft = {
  quitMark?: DraftMark
  separateMark?: DraftMark
  firstDelivery?: FirstDelivery
  photo?: { from: PhotoOrigin; before: Draft }
  refusedPhotos?: boolean
  // Even a detail with neither field is an observation. Only a draft
  // created before a successful read has no lifetime witness at all.
  lifetime?: SessionLifetime
  detached?: DetachedDraft
  recall?: Recalled
  checkpoint?: TextCheckpoint
  reference?: WorkReference
  permission: PermissionMode
  pickedPermission?: boolean
  pickedModel?: boolean
  pickedEffort?: boolean
  text: string
  images?: Attachment[]
  files?: ReviewedFile[]
  withdrawn?: Guidance[]
  protectedScope?: string
  skillIds?: string[]
  sideQuestion?: string
  sideIntent?: SideIntent
  sideQuote?: SideReference
  prompt?: string
  signature?: string
  id?: string
  model?: PickerModelRef
  effort: OrdinaryEffort
  ultra: boolean
}

export interface AutomationActions {
  goal(): void
  loop(): void
  goalDisabled(): boolean
  loopDisabled(): boolean
  loopTitle(): string
}
interface Companion {
  sidebarView(sid: string): SidebarView
  base(): string
  busy(): boolean
  connecting(): boolean
  selected(): string
  historyLifetimes(id: string): SessionLifetime[]
  hasDetachedDraft(id: string): boolean
  reloadSession(id: string, cleared?: boolean): void
  forgetSession(id: string, deleted: SessionLifetime): void
  refreshCurrent(): void
  refreshList(): Promise<void>
  invalidateRouting(): void
  restoreRouting(): void
  applyPermissionDefault(mode: PermissionMode): void
  refreshDefaults(snapshot?: ProviderSnapshot): Promise<void>
  resumeProfile(origin: string): void
  forgetSuspended(id: string): void
  interruptions(): symbol[]
  temporaryDrafts(saved?: ReadonlySet<symbol>): symbol[]
  disconnect(): void
}
interface Primary {
  base(): string
  recoverableProfile(): string | undefined
  supervisorKey(origin: string): string | undefined
  supervisor: ReturnType<typeof supervisorOutbox>
}
interface CredentialReview {
  origin: string
  suspend: boolean
  current(): boolean
  cancel(): void
}
export function createConversation(primary: Primary | false = false, restoreBackend = true) {
  const auxiliary = !!primary
  let companion: Companion | undefined, sibling: Companion | undefined
  function shareList(other: Companion) {
    sibling = other
  }
  const automation = signal<AutomationActions | null>(null)
  const browserAttached = signal(false)
  const browserRequest = signal<{ base: string; session: string; url: string; id: string } | null>(null)
  const workFocus = signal<{ ticket: string; request: number; link?: ProjectTicketLink }>({ ticket: "", request: 0 })
  const workReference = signal<WorkReference | undefined>(undefined)
  function openWork(target: string | ProjectTicketLink = "") {
    workFocus.update((last) => typeof target === "string"
      ? { ticket: target, request: 0 }
      : { ticket: target.ticket, link: target, request: last.request + 1 })
    inspect("work")
  }
  function referenceWork(request: WorkReference) {
    if (!base() || !selected() || !owner() || localText() || busy() || connecting() || supervisor.blocked() ||
        (request.binding && request.binding.supervisor_session_id !== selected()) ||
        retention.editingBlocked() || !request.work_id || !request.id)
      return
    if (files.pending() || files.items().length) {
      notice.set(l("引用工单前请先移除文件。", "Remove the files before citing a work item."))
      return
    }
    workReference.set({ ...request })
    if (panel() === "session") dock.close()
    else panel.set(null)
  }
  const editor = createEditorBinding()
  const searchJump = signal<{
    session: string
    message: string
    fromSide?: { current(): boolean; matches(row: TranscriptRow): boolean; index?: number }
    scheduled?: { schedule: string; project?: string; created: string; birth?: string; index: number }
  } | null>(null)
  function mirror(other: Companion) {
    if (!auxiliary) companion = other
  }
  function peer() {
    return companion && base() && companion.base() === base() ? companion : undefined
  }
  const peerLocked = () => Boolean(companion?.connecting() || companion?.busy())
  const preferences = createPreferences()
  const base = signal(""),
    address = signal("http://127.0.0.1:9562"),
    selected = signal("")
  const projectId = signal(""),
    workspacePath = signal(""),
    features = signal<string[]>([])
  const routingInvalid = signal(false)
  const routingStale = () => routingInvalid() || pendingImports.has(base())
  const owner = signal(false),
    capabilities = signal<string[]>([])
  // Each successful connect publishes a fresh capability list, even for
  // read-only sessions. Mounting a panel alone cannot authorize a new login.
  const sessionAccount = connectionAuthorization(() => {
    capabilities()
    return base()
  })
  const sessionAccess = () => !!sessionAccount()?.()
  const magpieReview = signal<MagpieHandoff | null>(null)
  const magpieConnection = signal<MagpieConnection | null>(null)
  const sideQuestion = signal(""),
    sideQuote = signal<SideReference | undefined>(undefined),
    sideIntent = signal<SideIntent | undefined>(undefined),
    command = signal<{ id: number; text: string } | null>(null)
  const skillIds = signal<string[]>([]),
    prompt = signal("")
  const list = signal<api.SessionItem[]>([]),
    total = signal(0),
    supportsStateFirst = signal(false),
    groups = signal<ModelGroup[]>([])
  const info = signal<SessionSnapshot | null>(null),
    lines = signal<MessageTranscriptState>(emptyMessageTranscript())
  const rows = computed(() => messageTranscriptToUi(lines()))
  const detached = signal<DetachedDraft | undefined>(undefined)
  let activeLifetime: SessionLifetime | undefined
  // The last confirmed detail can identify an unfinished edit or receipt
  // during a temporary outage. It cannot authorize a read, display or write.
  const interruptedSession = signal<SessionSnapshot | undefined>(undefined)
  const draft = signal(""),
    draftModel = signal<PickerModelRef | undefined>(undefined),
    draftEffort = signal<OrdinaryEffort>("auto")
  const draftPermission = signal<PermissionMode>("default")
  const permission = () => (selected() ? (info()?.permission ?? null) : draftPermission())
  const contextOpen = signal(false)
  const projectTab = signal("sessions"),
    showAutomation = signal(false),
    palette = signal(false)
  let projectLink: ProjectTicketLink | undefined
  function openProjects(tab = "sessions", link?: ProjectTicketLink) {
    if (!base() || busy() || connecting()) return
    projectLink = link
    projectTab.set(tab)
    panel.set("projects")
  }
  function takeProjectLink() {
    const link = projectLink
    projectLink = undefined
    return link
  }
  const inspectorTab = signal<InspectorTab>("details")
  const draftUltra = signal(false),
    appearance = signal<Appearance>("system"),
    panel = signal<
      "settings" | "connection" | "providers" | "session" | "projects" | "ledger" | "followups" | "discussions" | "discussionGuest" | null
    >(null)
  const localRecovery = signal(false)
  const reviewRoom = signal<{ profile: string; resource: string; actor: string } | undefined>(undefined)
  const dock = createDock(base, selected, inspectorTab, panel, auxiliary, localRecovery, () => void refreshTasks())
  const connecting = signal(false),
    sessionBusy = signal(false),
    actionBusy = signal(false),
    loading = signal(false),
    online = signal(false)
  // Menu, batch and maintenance operations may intentionally reload a session.
  // Only the operation that owns their lock can end it, even after enter().
  const busy = Object.assign(() => sessionBusy() || actionBusy(), { set: actionBusy.set })
  const { current: goalMemory, forget: forgetGoals } = createGoalMemory({ base, selected, owner, connecting, capabilities, info })
  const running = signal(false),
    runId = signal<string | null>(null)
  const monitoredCommand = computed(() => (running() ? null : commandWait(info(), rows())))
  const canCancelWait = () => canCancelCommand(monitoredCommand()?.execSessionId) && !busy() && !connecting()
  const notice = signal(""),
    streamNotice = signal(""),
    truncated = signal(false)
  const todo = signal<api.TaskItem[]>([]),
    todoError = signal(""),
    taskLoading = signal(false)
  const drafts = new Map<string, Draft>()
  const firstDelivery = signal<FirstDelivery | undefined>(undefined)
  // A successful ordinary connection owns a login too. Only a managed
  // visit additionally supplies a verified profile for suspended drafts.
  const admission = signal<ManagedVisit | "ordinary" | undefined>(undefined)
  const connected = () => {
    const visit = admission()
    return visit === "ordinary" ? undefined : visit
  }
  const suspended = signal(new Map<string, DraftPosition>())
  // These tokens are independent of the presence of drafts or receipts.
  const interruptions = () => [...suspended().values()].flatMap(p => p.interruption ? [p.interruption] : [])
  function takeSuspended(id: string) {
    const position = suspended().get(id)
    if (position) {
      const next = new Map(suspended())
      next.delete(id)
      suspended.set(next)
    }
    return position
  }
  const admittedHere = () => {
    const visit = admission()
    // A profile can remain bound while a second client replaces its login.
    // Listen for the retired account in both modes, including a rollback.
    return !visit || (sessionAccess() &&
      (visit === "ordinary" || (visit.current() && visit.sameAccount() && visit.owner === owner())))
  }
  let serviceVersion = "",
    serviceGeneration = 0,
    generation = 0,
    historyRead = 0,
    infoRead = 0,
    taskRead = 0,
    listRead = 0
  let closeStream: ReturnType<typeof api.watchMessages> | undefined,
    settleTimer: ReturnType<typeof setTimeout> | undefined
  let defaultModel: PickerModelRef | undefined,
    defaultPermission: PermissionMode = "default",
    pickedModel = false,
    pickedPermission = false,
    pickedEffort = false,
    defaultUltra = false,
    defaultEffort: OrdinaryEffort = "auto",
    defaultsRead = 0,
    destroyed = false,
    themeRevision = 0
  const photoReview = signal<Draft["photo"]>(undefined)
  const photoMismatch = signal(false)
  const refusedPhotos = signal(false)
  const quickDraft = signal(false)
  const localText = () => quickDraft() || info()?.localText === true || (isLocalTextChatId(selected()) && !info())
  // Memory belongs to the connection that populated the editor. Revocation
  // must never change its destination to the next host on this port.
  const draftPrefix = () => JSON.stringify([base(), connected()?.memory, connected()?.owner ?? owner()]) + "\0"
  const draftKey = (sid = selected()) =>
    draftPrefix() + (sid || photoReview()?.from.session || "\0" + JSON.stringify([projectId(), workspacePath(), quickDraft()]))
  const detachedScope = () => admittedHere() && (!connected() || owner()) ? draftPrefix() : undefined
  const ownedDraft = (value?: DetachedDraft) => value && value.scope === detachedScope() ? value : undefined
  const detachedDraft = () => ownedDraft(detached())
  function discardDetached(expected: DetachedDraft) {
    if (detachedDraft() !== expected) return
    const saved = drafts.get(draftKey())
    if (saved?.detached === expected) saved.detached = undefined
    detached.set(undefined)
  }
  // Only the first detail read can bind an unobserved editor. A known
  // lifetime must also match missing fields if a later read supplies them.
  function observedLifetime(sid: string) {
    if (sid === selected() && activeLifetime) return activeLifetime
    return drafts.get(draftKey(sid))?.lifetime
  }
  // Menus and pending sidebar checks must react to a newly loaded detail.
  // Otherwise retain the last known lifetime, even while a read is pending.
  const visibleLifetime = (sid: string): SessionLifetime | undefined =>
    (sid === selected() ? info() : null) ?? observedLifetime(sid) ?? sidebarChecks.previous(sid, list())
  // Deleting a row also drops parked edits and the split pane's copy.
  // Only share their witnesses, never the drafts themselves.
  function historyLifetimes(sid: string): SessionLifetime[] {
    const known = peer()?.historyLifetimes(sid) ?? []
    const seen = visibleLifetime(sid)
    if (seen) known.push({ birth: seen.birth, created: seen.created })
    return known
  }
  // A detached side question or pending retry belongs to a replaced
  // lifetime. Deleting the new chat would also remove its review entry.
  function hasDetachedDraft(sid: string): boolean {
    const saved = sid === selected() ? detachedDraft() : ownedDraft(drafts.get(draftKey(sid))?.detached)
    return !!saved || !!peer()?.hasDetachedDraft(sid)
  }
  const attachmentsLocked = () => !base() || busy() || connecting() || destroyed
  const cannotAttach = (): boolean => attachmentsLocked() || retention.editingBlocked()
  const activePhotoSource = () => photoSource(base(), selected(), info(), refusedPhotos())
  const canStagePhotos = () => owner() && admittedHere() && localText() && !!activePhotoSource()
  const textOnlyPhotos = () => localText() || refusedPhotos()
  // A recovery read can start between paste and conversion. It blocks new
  // edits, but the accepted local read still belongs to this editor.
  const photoLocked = () => attachmentsLocked() || (localText() && !canStagePhotos())
  const images = imageDraft(draftKey, {
    start: () => photoLocked() || retention.editingBlocked(),
    complete: photoLocked,
    // A Quick chat can become read-only or disappear with a local photo still blocking handoff.
    remove: attachmentsLocked,
  }, notice.set)
  const vision = imageAdmission(() => textOnlyPhotos() ? [] : images.items(), owner, () => {
    if (!selected()) return draftModel()
    const current = info()
    return current?.provider && current.model ? { provider: current.provider, model: current.model } : null
  })
  const fileTarget = (seen = info(), key = draftKey()) =>
    JSON.stringify([
      key, seen?.birth, seen?.created, seen?.projectId, seen?.workspace,
      selected() ? seen?.provider : draftModel()?.provider, selected() ? seen?.model : draftModel()?.model,
      seen?.expectedRootMode, selected() ? seen?.mode : draftUltra(),
      selected() ? seen?.permission : draftPermission(), selected() ? seen?.dispatchInherits : undefined,
    ])
  async function checkImages(mode: "chat" | "guidance" | "protected") {
    const g = generation, destination = fileTarget()
    const review = vision.review(base(), () => valid(g) && !executionBlocked() && destination === fileTarget())
    if (!review) return
    try {
      // Protected sends check both ticket scope and the Root after the image route.
      const snapshot = mode !== "protected" && selected() ? readSession(target()) : undefined
      const [fresh] = await Promise.all([snapshot, review.verify()])
      if (!review.current() || (fresh && (destination !== fileTarget(fresh) ||
          (mode === "guidance" ? !fresh.running || fresh.waiting || !fresh.executionAllowed : !fresh.canSend)))) {
        if (valid(g) && selected()) void refreshInfo(g)
        throw Error()
      }
      return { current: review.current }
    } catch {
      if (valid(g)) notice.set(reviewImages())
    }
  }
  const inaccessible = signal(false)
  // Reviewing a changed destination replaces the wrapper but not the local
  // parts. Never renew their login witness on re-entry or after a submission.
  const unsentFiles = new WeakMap<ReviewedFile["parts"], () => boolean>()
  function attachedFile(file: ReviewedFile) {
    const sid = selected(), seen = info()
    if (!owner() || !admittedHere() || !sid || !seen?.birth || seen.localText) return
    const account = captureAccount(), lifetime = { birth: seen.birth, created: seen.created }
    unsentFiles.set(file.parts, () => {
      const current = observedLifetime(sid)
      return account() && sid === selected() && !!current && matchesLifetime(lifetime, current)
    })
  }
  function canDiscardFiles() {
    return inaccessible() && !info() && !retention.busy() && !!files.items().length &&
      files.items().every(file => unsentFiles.get(file.parts)?.())
  }
  const files = fileDraft(
    fileTarget,
    () => cannotAttach() || localText() || !!photoReview() || images.loading() || Boolean(selected() && !info()),
    notice.set,
    attachedFile,
  )
  function pickFile() {
    if (workReference() || photoReview()) return
    if (selected() && !info()?.expectedRootMode) return notice.set(unverifiedFiles())
    void files.pick()
  }
  const protectedScope = signal<string | undefined>(undefined)
  const authority = (sid = selected(), seen: SessionLifetime | null = info()) =>
    JSON.stringify([draftKey(sid), seen?.birth, seen?.created])
  const content = (): DraftContent => ({ text: draft(), images: images.items(), files: files.items() })
  // Native Undo can bring back the old text after a full deletion. Keep
  // edits private until this input's undo history is retired. An empty input
  // itself is neither a draft nor a reason to block a handoff.
  const protectedDraft = () => !!photoReview() || protectedScope() !== undefined && hasContent(content())
  const matchesContext = (expected?: Pick<api.SendOptions, "prompt" | "skillIds">) =>
    !workReference() && !localText() && prompt() === (expected?.prompt ?? "") &&
    skillIds().length === (expected?.skillIds?.length ?? 0) &&
    skillIds().every((skill, i) => skill === expected?.skillIds?.[i])
  const target = (): Connection => ({ base: base(), session: selected() })
  const storeAllowed = () => localRecovery() && owner() && !destroyed && admittedHere() &&
    (!isBundledEngine(base()) || !!nativeProfileScope(base()))
  const recoverableProfile = () => storeAllowed() ? connected()?.id : undefined
  const locked = () => attachmentsLocked() || files.pending() || images.loading()
  const applyDraft = (next: DraftContent) => batch(() => {
    recovery.recall.set(undefined)
    if (!hasContent(next)) {
      if (protectedScope() !== undefined) editor.reset()
      skillIds.set([])
      prompt.set("")
    }
    protectedScope.set(hasContent(next) ? authority() : undefined)
    draft.set(next.text)
    images.replace(next.images)
    next.files.forEach(attachedFile)
    files.replace(next.files)
  })
  const withdrawals: ReturnType<typeof withdrawnDrafts> = withdrawnDrafts({
    target,
    snapshot: info,
    inaccessible,
    captureAccount,
    free: () => info()?.executionAllowed === true && !locked() && matchesContext() && !hasContent(content()) && !retention.current() && !retention.busy(),
    apply: applyDraft,
    report: notice.set,
  })
  // A successful photo transfer retires the source slot. Its separate drafts
  // must stay visible there until the user explicitly handles them.
  function separateDraftKind() {
    if (detachedDraft()) return "detached"
    if (sideQuestion() || sideIntent() || sideQuote()) return "side"
    if (withdrawals.items().length) return "withdrawn"
  }
  // Handoff and the management sheet must describe exactly the same profile.
  // A draft at another origin can only be resolved by returning to its host.
  function waitingDrafts() {
    const prefix = draftPrefix(), active = draftKey()
    return Array.from(drafts.entries()).flatMap(([key, item]) => {
      if (!key.startsWith(prefix) || key === active ||
        !(item.firstDelivery || item.text || item.detached || item.images?.length || item.files?.length || item.withdrawn?.length ||
          item.skillIds?.length || item.sideQuestion || item.sideIntent || item.sideQuote || item.prompt || item.reference)) return []
      return [key.slice(prefix.length)]
    })
  }
  let supervisor: ReturnType<typeof supervisorOutbox>
  const retention: ReturnType<typeof createRetention> = createRetention({
    origin: base,
    session: selected,
    snapshot: info,
    project: projectId,
    workspace: workspacePath,
    target: (snapshot) => JSON.stringify([generation, fileTarget(snapshot)]),
    // This identity must survive a restart, unlike an in-flight picker visit.
    guidanceTarget(withImages) {
      if (!withImages) return fileTarget()
      const route = vision.routeKey()
      return route && JSON.stringify([fileTarget(), route])
    },
    allowed: storeAllowed,
    manualReceipt: () => !!firstDelivery() || supervisor?.restored(),
    quick: localText,
    photoOrigin: () => photoReview()?.from.session,
    stale: () => protectedScope() !== undefined && hasContent(content()) && protectedScope() !== authority(),
    locked,
    matchesContext,
    recovery: () => recovery,
    content,
    apply: applyDraft,
    resolved(session) {
      if (photoReview() && !hasDraftContent()) {
        drafts.delete(draftKey())
        enter(session)
      }
      void refreshList()
      if (session === selected()) refreshCurrent()
      notice.set(l("消息已确认送达。", "Message delivery confirmed.") + " " + session)
    },
    report: notice.set,
    retireAttempt(id) {
      for (const [key, previous] of drafts)
        if (previous.id === id) drafts.set(key, { ...previous, id: undefined, signature: undefined })
    },
    pendingElsewhere: () => !!firstDelivery() || hasDraftContent() || !!separateDraftKind() || !!workReference() || supervisor?.unsaved() ||
      waitingDrafts().length > 0,
  })
  const recovery = composerRecovery({
    enabled: storeAllowed,
    writeGuard() {
      const visit = connected()
      return visit && (() => connected() === visit && admittedHere())
    },
    profile: () => nativeProfileScope(base()),
    base,
    session: selected,
    info,
    draft,
    hasWork: () => !!workReference() || supervisor?.restored(),
    copiesReady: retention.copiesReady,
    pendingPhoto: images.loading,
    transient: () => !!firstDelivery() || protectedDraft() || !!retention.current() || !!images.items().length || !!files.items().length || !!skillIds().length || !!prompt(),
  })
  const valid = (g: number) => !destroyed && g === generation
  // Unlike text equality, this witness also retires when the user types
  // then clears a newer draft, or leaves and returns to the same session.
  const workEditor = computed(() => ({
    visit: editor.visit(), text: draft(), reference: workReference(), recall: recovery.recall(),
    images: images.items(), files: files.items(), skills: skillIds(), prompt: prompt(),
  }))
  // Only the marker, never the editor contents, enters quit confirmation.
  // Re-entering the same text is a new decision even if the bytes match.
  const editToken = computed(() => { workEditor(); return Symbol() })
  function draftMark(): DraftMark | undefined {
    const editor = workEditor()
    if (!editor.images.length && !editor.files.length) {
      if (!editor.text.trim() && !editor.recall?.original.trim()) return
      const automatic = recovery.expectedText()
      if (automatic) return { token: editToken(), automatic }
    }
    const copy = retention.matches() && !retention.memoryOnly() ? retention.current()?.value.revision : undefined
    return { token: editToken(), copy }
  }
  // Independent editors are never covered by the main draft's saved copy.
  // Read every source so a second edit also invalidates a pending decision.
  const separateMark = computed(() => {
    const side = sideQuestion(), intent = sideIntent(), quote = sideQuote()
    const original = detachedDraft(), withdrawn = withdrawals.items()
    return side || intent || quote || original || withdrawn.length ? { token: Symbol() } : undefined
  })
  function draftMarks() {
    if (!admission() || !base() || !admittedHere()) return []
    const prefix = draftPrefix(), active = draftKey()
    const marks: DraftMark[] = []
    const collect = (mark?: DraftMark) => {
      if (mark && (!mark.copy || !retention.rows().some(row => row.value.revision === mark.copy))) marks.push(mark)
    }
    collect(draftMark())
    collect(separateMark())
    // Only scan parked editors at a quit/update check. A copy that expired
    // or was removed while its session was hidden no longer covers it.
    for (const [key, item] of drafts) {
      if (key === active || !key.startsWith(prefix)) continue
      collect(item.quitMark)
      collect(item.separateMark)
    }
    return marks
  }
  function temporaryDrafts(saved?: ReadonlySet<symbol>) {
    // Before flushing, let automatic text try to save. Afterwards only
    // exact readbacks count, including for editors in the background.
    return draftMarks().flatMap(mark => mark.automatic && (!saved || saved.has(mark.token)) ? [] : [mark.token])
  }
  async function flushForQuit() {
    const saved = new Set<symbol>()
    if (!storeAllowed()) return saved
    const visit = serviceGeneration
    const pending = draftMarks().filter(mark => mark.automatic)
    await recovery.flush()
    if (!pending.length || !sameService(visit) || !storeAllowed()) return saved
    // inspect joins the same queue as leave(). It does not repair or
    // evict other records when the four-slot store is full or unreadable.
    const rows = await recoveryRecords.inspect(base(), actor => pending.some(mark => mark.automatic?.scope.actor === actor))
    if (!rows || !sameService(visit) || !storeAllowed()) return saved
    for (const { token, automatic } of pending) {
      if (automatic && rows.some(row => sameRecoveryScope(row, automatic.scope) && row.value === automatic.value))
        saved.add(token)
    }
    return saved
  }
  // A split can join after several primary logins. Use the verified primary
  // visit for shared delivery, while keeping each pane's draft keys local.
  const supervisorKey = (origin: string) => origin === base() && owner() && admittedHere() && sessionAccess()
    ? draftKey(DEFAULT_SUPERVISOR_SESSION_ID) : undefined
  const workKey = () => primary ? primary.supervisorKey(base()) : supervisorKey(base())
  const workOwner = (seen: SessionLifetime) => JSON.stringify([workKey(), seen.birth, seen.created])
  const supervisorAccess = () => selected() === DEFAULT_SUPERVISOR_SESSION_ID && owner() && admittedHere() &&
    sessionAccess() && !!workKey()
  const supervisorOwner = (seen = info()) => seen?.dialogueRoot && supervisorAccess() ? workOwner(seen) : ""
  const workTarget = (seen = info()) => JSON.stringify([fileTarget(seen, workKey()), seen?.rootMode])
  const runningTarget = () => running() && supervisorOwner() && online() && info()?.executionAllowed &&
    info()?.running && !info()?.waiting && !executionBlocked() ? JSON.stringify([generation, workTarget()]) : ""
  supervisor = supervisorOutbox({
    origin: base,
    visit: () => generation,
    owner: supervisorOwner,
    // The first empty history page can beat the session detail. Keep a
    // place while that detail is pending. Only supervisorOwner can display
    // the receipt or request another page, after checking both lifetimes.
    observing: (origin, expected) => {
      const known = info() ?? interruptedSession()
      if (known) return supervisorOwner(known) === expected
      return loading() && !inaccessible() && base() === origin && supervisorAccess()
    },
    syncHistory: () => void refreshHistory(generation),
    grant: () => sessionAccount()!,
    ready: () => !destroyed && !busy() && !connecting() && (running() ? !!runningTarget() : !!info()?.canSend) && online() &&
      !executionBlocked() && !images.loading() && !files.pending() && !pathReview.pending() && !retention.busy(),
    ordinaryOnly: () => protectedDraft() || !!retention.current() || !!files.items().length,
    runningTarget,
    destination: workTarget,
    imageRoute: vision.routeKey,
    history: () => lines().history,
    control: editor.ready,
    editor: workEditor,
    empty: () => !hasDraftContent() && !workReference() && !retention.current() && !recovery.recall() &&
      !retention.busy() && !pathReview.pending() && !protectedDraft() && !!editor.ready(),
    take(focus) {
      recovery.submit()
      recovery.finish(true)
      editor.reset()
      drafts.delete(draftKey())
      workReference.set(undefined)
      draft.set("")
      images.replace([])
      skillIds.set([])
      prompt.set("")
      if (!focus) return
      const visit = editor.visit()
      requestAnimationFrame(() => {
        if (!destroyed && visit === editor.visit() && !panel()) editor.ready()?.focus()
      })
    },
    restore({ text, options, recall }) {
      draft.set(text)
      images.replace(options.images ?? [])
      workReference.set(options.reference)
      skillIds.set(options.skillIds ?? [])
      prompt.set(options.prompt ?? "")
      recovery.recall.set(recall)
    },
    async verify(message, active) {
      if (message.options.images?.length && !await vision.verifyRoute(base(), message.route, active))
        throw new IngressProblem(reviewImages())
      if (!active()) throw Error()
      const fresh = await readSession(target())
      const allowed = running() ? fresh.running && !fresh.waiting && fresh.executionAllowed : fresh.canSend
      if (!allowed || !fresh.dialogueRoot || !fresh.permission || !fresh.birth || !fresh.created || !Number.isFinite(Date.parse(fresh.created)) ||
          message.destination !== workTarget(fresh)) throw Error()
    },
    accepted(run) {
      closeStream?.resumeActivity()
      if (run && !lines().terminal) {
        runId.set(run)
        running.set(true)
      }
      refreshCurrent()
      if (sibling?.base() === base()) void sibling.refreshList()
    },
    refresh: refreshCurrent,
    error: notice.set,
  }, primary ? primary.supervisor.store : undefined)
  const quitReview = createExitReview({
    work: supervisor.exit,
    interruptions: () => interruptions().concat(companion?.interruptions() ?? []),
    drafts: saved => temporaryDrafts(saved).concat(peer()?.temporaryDrafts(saved) ?? []),
  })
  const sameService = (g: number) => !destroyed && g === serviceGeneration
  // Even a disconnected or interrupted visit may close its window. Bind
  // that decision to the service and login observed at the time of review.
  function captureDesktopVisit() {
    const service = serviceGeneration, account = sessionAccount(), active = account?.()
    return () => sameService(service) && account === sessionAccount() && active === account?.()
  }
  function captureAccount() {
    const service = serviceGeneration, visit = connected(), admitted = owner()
    const account = sameAuthorization(base())
    return () => sameService(service) && visit === connected() && admitted === owner() &&
      account() && admittedHere() && (!primary || primary.base() === base())
  }
  function captureVisit() {
    const g = generation, account = captureAccount()
    return () => valid(g) && account()
  }
  let closeLocal: (() => void) | undefined
  const clearStream = () => {
    closeLocal?.()
    closeLocal = undefined
    closeStream?.()
    closeStream = undefined
    clearTimeout(settleTimer)
  }
  let stopMagpie: (() => void) | undefined
  effect(() => {
    const connection = magpieConnection()
    stopMagpie?.()
    stopMagpie = undefined
    if (!connection || lifecycle() === "background") return
    wakeCount()
    stopMagpie = untracked(() => watchMagpie(connection, magpieReview.set, refreshDefaults, () => defaultsRead))
  })
  cleanup(() => {
    destroyed = true
    stopMagpie?.()
    clearStream()
  })

  function hasDraftContent() {
    return Boolean(draft() || images.loading() || images.items().length || files.pending() || files.items().length || skillIds().length || prompt())
  }
  function remember(suspending = false) {
    if (!base()) return
    const key = draftKey(),
      old = drafts.get(key)
    const photo = photoReview()
    // Revoking a visit makes its receipt invisible before the host exit is
    // delivered. Keep the review intact until that same profile reconnects.
    if (photo && !suspending && !firstDelivery() && !retention.current() && matchesContext() && !files.items().length &&
      (!photoMismatch() || !hasDraftContent())) {
      if (photoMismatch()) drafts.delete(key)
      else drafts.set(key, {
        ...photo.before, text: draft(), images: images.items(), quitMark: draftMark(), separateMark: separateMark(),
      })
      return
    }
    const submitted = supervisor.restored(suspending)
    drafts.set(key, {
      ...old,
      quitMark: submitted ? undefined : draftMark(),
      separateMark: separateMark(),
      firstDelivery: firstDelivery() ?? old?.firstDelivery,
      photo: photoReview(),
      refusedPhotos: refusedPhotos(),
      lifetime: activeLifetime ?? old?.lifetime,
      detached: detached(),
      recall: submitted ? undefined : recovery.recall(),
      checkpoint: suspending ? recovery.checkpoint() : undefined,
      text: submitted ? "" : draft(),
      reference: submitted ? undefined : workReference(),
      images: submitted ? [] : images.items(),
      files: files.items(),
      withdrawn: withdrawals.items(),
      protectedScope: protectedDraft() ? protectedScope() : undefined,
      skillIds: submitted ? [] : skillIds(),
      sideQuestion: sideQuestion(),
      sideIntent: sideIntent(),
      sideQuote: sideQuote(),
      prompt: submitted ? "" : prompt(),
      pickedModel,
      pickedPermission,
      pickedEffort,
      model: draftModel(),
      permission: draftPermission(),
      effort: draftEffort(),
      ultra: draftUltra(),
    })
  }
  async function refreshList(more = false) {
    const service = serviceGeneration,
      seq = ++listRead,
      offset = more ? list().length : 0
    try {
      const page = await api.sessions(base(), offset)
      if (!sameService(service) || seq !== listRead) return
      const unique = new Map((more ? list() : []).map((s) => [s.id, s]))
      for (const item of page.items) unique.set(item.id, item)
      // A missing row means deletion only when this same index is complete.
      batch(() => {
        list.set([...unique.values()])
        total.set(page.total)
        features.set(page.features)
        supportsStateFirst.set(page.supportsStateFirst)
      })
    } catch (e) {
      if (sameService(service) && seq === listRead) notice.set(messageOf(e))
    }
  }
  async function refreshHistory(g: number) {
    const seq = ++historyRead,
      revision = lines().reconcileRevision
    try {
      const value = await api.history(target())
      if (valid(g) && seq === historyRead) {
        lines.update((state) => {
          const merged = applyMessageHistory(state, value, revision)
          // A local turn's final answer has a server-assigned ID. Replace the
          // live prefix in the same commit as the completed history read.
          return localText() && (!running() || value.messages.at(-1)?.role === "assistant")
            ? { ...merged, live: [] }
            : merged
        })
        truncated.set(lines().window ? !!lines().window?.before : value.truncated)
      }
    } catch (e) {
      if (valid(g) && seq === historyRead) notice.set(messageOf(e))
    }
  }
  function updateLocal(g: number, ref: Connection, value: SessionSnapshot) {
    clearTimeout(settleTimer)
    const previous = running()
    online.set(true)
    running.set(value.running)
    if (!value.running) {
      closeLocal?.()
      closeLocal = undefined
      runId.set(null)
      if (previous || lines().live.length) {
        void refreshHistory(g)
        void refreshList()
      }
      if (value.lastRunStatus === "error") notice.set("快速对话运行出错，请检查模型后再试")
      if (value.lastRunStatus === "cancelled")
        notice.set(
          l(
            "已停止生成",
            "Generation stopped.",
            "已停止產生。",
            "生成を停止しました。",
            "Génération arrêtée.",
            "जवाब बनना रुक गया।",
          ),
        )
      return
    }
    if (!loopback(ref.base) || !isLocalTextChatId(ref.session)) {
      // Remote clients can read the durable history, but must not establish
      // a local replay stream or attempt to cancel the host's turn.
      settleTimer = setTimeout(() => {
        if (valid(g)) void refreshInfo(g)
      }, 5000)
      return
    }
    if (closeLocal) return
    closeLocal = observeLocalTurn(ref, runId(), {
      started(run) {
        if (valid(g)) runId.set(run)
      },
      text(row) {
        if (valid(g)) lines.update((s) => ({ ...s, live: [row] }))
      },
      end(reason) {
        if (!valid(g)) return
        closeLocal = undefined
        runId.set(null)
        settleTimer = setTimeout(
          () => {
            if (valid(g)) void refreshInfo(g)
          },
          reason === "retry" ? 1000 : 50,
        )
      },
    })
  }
  async function refreshInfo(g: number, afterTerminal = false, attempt = 0) {
    const seq = ++infoRead,
      ref = target(),
      liveAtRead = lines().liveVersion
    let readingSession = true
    inaccessible.set(false)
    try {
      const value = await readConfirmedSession(ref)
      readingSession = false
      if (!valid(g) || seq !== infoRead) return
      const previous = observedLifetime(ref.session)
      if (previous && !matchesLifetime(previous, value)) {
        if (ref.session === DEFAULT_SUPERVISOR_SESSION_ID) supervisor.forget(base(), workOwner(previous))
        // A recycled ID must not inherit a reply, pending command, stream, attachment or send token.
        // Preserve the old text outside the active composer until explicitly copied or dismissed.
        const original = separateDraft(
          detachedScope(), detachedDraft(), recovery.detach(), sideQuestion(), sideIntent()?.request,
        )
        const actionNotice = notice()
        drafts.delete(draftKey())
        batch(() => {
          if (panel() === "session") panel.set(null)
          enter(ref.session)
          detached.set(original)
          if (actionNotice) notice.set(actionNotice)
        })
        return
      }
      activeLifetime = { birth: value.birth, created: value.created }
      batch(() => {
        info.set(value)
        interruptedSession.set(undefined)
      })
      void recovery.attach()
      if (list().some((item) => item.id === ref.session && item.is_running !== value.running)) {
        list.update((items) =>
          items.map((item) => (item.id === ref.session ? { ...item, is_running: value.running } : item)),
        )
      }
      if (value.localText) {
        closeStream?.()
        closeStream = undefined
        if (panel() === "session") panel.set(null)
        return updateLocal(g, ref, value)
      }
      // An older Actor can happen to use a local-looking ID. Route the
      // actual transport from the authoritative session detail.
      if (!closeStream && isLocalTextChatId(ref.session)) watchOrdinary(g)
      if (afterTerminal && value.running && attempt < 4) {
        clearTimeout(settleTimer)
        settleTimer = setTimeout(
          () => {
            if (valid(g)) void refreshInfo(g, true, attempt + 1)
          },
          150 * (attempt + 1),
        )
      } else if (value.running && !runId() && (!afterTerminal || !lines().terminal)) {
        const run = await api.activeRun(ref)
        if (valid(g) && seq === infoRead && run) {
          runId.set(run)
          running.set(true)
        }
      } else if (!value.running && liveAtRead === lines().liveVersion && (!lines().live.length || lines().terminal)) {
        runId.set(null)
        running.set(false)
      }
    } catch (e) {
      if (valid(g) && seq === infoRead) {
        const temporary = e instanceof BambooResponseError
          ? e.status === 408 || e.status === 429 || e.status >= 500
          : e instanceof TypeError || (e instanceof Error && e.name === "AbortError")
        interruptedSession.set(temporary ? info() ?? interruptedSession() : undefined)
        // A failure of the later active-run lookup says nothing about the session.
        const status = readingSession && e instanceof BambooResponseError ? e.status : undefined
        if (readingSession && !temporary) forgetGoals()
        inaccessible.set(status === 403 || status === 404)
        if ((inaccessible() || status === 401) && files.pending()) files.cancel()
        info.set(null)
        notice.set(messageOf(e))
        if (isLocalTextChatId(ref.session) && running() && attempt < 3) {
          clearTimeout(settleTimer)
          settleTimer = setTimeout(
            () => {
              if (valid(g) && infoRead === seq) void refreshInfo(g, false, attempt + 1)
            },
            1000 * (attempt + 1),
          )
        }
      }
    }
  }
  async function refreshTasks() {
    if (!selected()) return
    const g = generation,
      seq = ++taskRead
    taskLoading.set(true)
    todoError.set("")
    try {
      const items = await api.tasks(target())
      if (valid(g) && seq === taskRead) todo.set(items)
    } catch (e) {
      if (valid(g) && seq === taskRead) todoError.set(messageOf(e))
    } finally {
      if (valid(g) && seq === taskRead) taskLoading.set(false)
    }
  }
  function inspect(tab: InspectorTab = "details") {
    if (localText()) {
      panel.set(null)
      notice.set("快速对话仅支持纯文字")
      return
    }
    dock.activate(tab)
    inspectorTab.set(tab)
    panel.set("session")
    if (tab === "details" || tab === "tasks") void refreshTasks()
  }
  function openPanel(value: "settings" | "session") {
    if (value === "session" && localText()) {
      notice.set("快速对话仅支持纯文字")
      return
    }
    if (value === "session" && panel() === "session") return dock.close()
    panel.set(panel() === value ? null : value)
    if (panel() === "session") inspect(dock.current())
  }
  async function loadOlder(more?: (window: HistoryWindow) => boolean) {
    const start = lines().window
    if (!start?.before) return
    const ref = target(), authorized = sidebarView(ref.session).authorized
    if (!authorized()) return
    const page = await readHistoryPrefix(start, cursor => api.history(ref, cursor), edge => {
      const current = lines().window
      return authorized() && current?.before === start.before && current?.start === start.start && !!more?.(edge)
    })
    if (!authorized()) return
    // The latest page, live overlays or follow state can change during the read.
    lines.set(prependHistory(lines(), page, start.before))
    truncated.set(!!lines().window?.before)
  }
  async function exportRows() {
    const g = generation,
      ref = target()
    let full = lines()
    if (!ref.session || loading() || running()) throw Error("等待会话加载完成或结束当前运行后再导出")
    if (truncated() && !full.window?.before) throw Error("无法导出不完整的会话")
    while (full.window?.before) {
      const cursor = full.window.before,
        previous = await api.history(ref, cursor)
      if (!valid(g) || running()) throw Error("会话已变化，未导出")
      full = prependHistory(full, previous, cursor)
    }
    return messageTranscriptToUi(full)
  }
  function refreshCurrent() {
    if (selected() && !destroyed) {
      void refreshHistory(generation)
      void refreshInfo(generation)
      void refreshList()
    }
  }
  function enter(sid: string, project = "", path = "", quick = false) {
    pathReview.cancel()
    const review = sid ? drafts.get(draftKey(sid))?.photo : undefined
    if (review) sid = ""
    recovery.leave()
    clearStream()
    const g = ++generation
    activeLifetime = undefined
    batch(() => {
      interruptedSession.set(undefined)
      editor.reset()
      // Invalidate the previous generation's admission and release its busy state together.
      sessionBusy.set(false)
      searchJump.set(null)
      browserAttached.set(false)
      browserRequest.set(null)
      workFocus.set({ ticket: "", request: 0 })
      projectLink = undefined
      contextOpen.set(false)
      showAutomation.set(false)
      photoReview.set(review)
      photoMismatch.set(false)
      quickDraft.set(!sid && quick)
      selected.set(sid)
      dock.restore()
      projectId.set(sid ? "" : project)
      workspacePath.set(sid ? "" : path)
      const saved = drafts.get(draftKey(sid))
      firstDelivery.set(saved?.firstDelivery)
      refusedPhotos.set(!!saved?.refusedPhotos)
      detached.set(ownedDraft(saved?.detached))
      command.set(null)
      workReference.set(saved?.reference)
      sideQuestion.set(saved?.sideQuestion ?? "")
      sideIntent.set(saved?.sideIntent)
      sideQuote.set(saved?.sideQuote)
      images.replace(saved?.images ?? [])
      files.replace(saved?.files ?? [])
      inaccessible.set(false)
      withdrawals.replace(saved?.withdrawn ?? [])
      protectedScope.set(saved?.protectedScope)
      skillIds.set(saved?.skillIds ?? [])
      prompt.set(saved?.prompt ?? "")
      info.set(null)
      lines.set(emptyMessageTranscript())
      truncated.set(false)
      runId.set(null)
      online.set(false)
      running.set(false)
      streamNotice.set("")
      notice.set("")
      loading.set(Boolean(sid))
      todo.set([])
      todoError.set("")
      taskLoading.set(false)
      recovery.resume(saved?.checkpoint)
      recovery.recall.set(saved?.recall)
      draft.set(saved?.text ?? "")
      pickedModel = saved?.pickedModel ?? false
      pickedPermission = saved?.pickedPermission ?? false
      pickedEffort = saved?.pickedEffort ?? false
      const started = hasDraftContent()
      draftModel.set(saved && (pickedModel || (started && saved.model)) ? saved.model : defaultModel)
      draftPermission.set(saved ? inheritedPermission(saved.permission, started, pickedPermission) : defaultPermission)
      draftEffort.set(saved && (pickedEffort || started) ? saved.effort : defaultEffort)
      draftUltra.set(!quick && (saved && (pickedEffort || started) ? saved.ultra : defaultUltra))
    })
    if (base() && localRecovery()) void Storage.setItem(sessionKey(base()), review?.from.session ?? sid).catch(() => {})
    if (!sid) return
    if (!isLocalTextChatId(sid)) watchOrdinary(g)
    void Promise.all([refreshHistory(g), refreshInfo(g)]).finally(() => {
      if (valid(g)) loading.set(false)
    })
    if (panel() === "session") void refreshTasks()
  }
  function watchOrdinary(g: number) {
    closeStream = api.watchMessages(target(), {
      event(event) {
        if (!valid(g)) return
        lines.update((s) => applyMessageChannelEvent(s, event))
        if (
          event.type === "started" ||
          event.type === "delta" ||
          (event.type === "snapshot" && !event.terminal && event.messages.length > 0)
        ) {
          running.set(true)
        }
        if (event.type === "snapshot" && (event.terminal || event.history_committed)) {
          running.set(false)
          runId.set(null)
          void refreshHistory(g)
          void refreshInfo(g, true)
        } else if (
          event.type === "started" ||
          (event.type === "snapshot" && event.messages.length > 0) ||
          (event.type === "delta" && lines().needsReconcile)
        ) {
          void refreshHistory(g)
        }
      },
      control(control) {
        if (!valid(g)) return
        lines.update((s) => applyMessageChannelControl(s, control))
        if (control.type === "terminal") {
          running.set(false)
          runId.set(null)
          if (control.reason === "error")
            notice.set(
              l(
                "运行出错，请查看会话后重试",
                "Run failed. Check the session and retry.",
                "執行失敗，請檢查工作階段後重試。",
                "実行に失敗しました。セッションを確認して再試行してください。",
                "Échec de l’exécution. Vérifiez la session et réessayez.",
                "कार्य विफल हुआ। सत्र जाँचकर फिर कोशिश करें।",
              ),
            )
          if (control.reason === "cancelled")
            notice.set(
              l(
                "已停止生成",
                "Generation stopped.",
                "已停止產生。",
                "生成を停止しました。",
                "Génération arrêtée.",
                "जवाब बनना रुक गया।",
              ),
            )
        }
        if (control.type !== "gap") {
          void refreshHistory(g)
          void refreshInfo(g, true)
          void refreshList()
          if (panel() === "session") void refreshTasks()
        }
      },
      status(ready, message) {
        if (valid(g)) {
          online.set(ready)
          streamNotice.set(message)
        }
      },
      resync() {
        if (valid(g)) {
          void refreshHistory(g)
          void refreshInfo(g)
        }
      },
    })
  }
  function reloadSession(sid: string, cleared = false) {
    peer()?.reloadSession(sid, cleared)
    if (!base() || !sid || destroyed) return
    const key = draftKey(sid)
    if (sid === selected()) remember()
    const previous = drafts.get(key)
    if (cleared && sid === DEFAULT_SUPERVISOR_SESSION_ID && previous?.lifetime)
      supervisor.forget(base(), workOwner(previous.lifetime))
    if (cleared && previous) drafts.set(key, { ...previous, id: undefined, signature: undefined })
    if (sid === selected()) {
      if (cleared) forgetGoals()
      enter(sid)
    }
  }
  function forgetSession(sid: string, deleted: SessionLifetime) {
    peer()?.forgetSession(sid, deleted)
    if (!base() || !sid || destroyed) return
    if (sid === DEFAULT_SUPERVISOR_SESSION_ID) supervisor.forget(base(), workOwner(deleted))
    sidebarChecks.forget(sid)
    const key = draftKey(sid)
    drafts.delete(key)
    // A single confirmed deletion names one lifetime. An unbound local
    // JSONL chat has no authority over an ordinary Root's copies.
    const exact = storeAllowed() ? draftScope(base(), sid, deleted, "", "") : undefined
    if (exact) {
      recovery.forget(base(), sid, exact)
      retention.forget(base(), sid, exact)
    }
    if (sid === selected()) enter("")
    ++listRead
    list.update((items) => items.filter((s) => s.id !== sid))
  }
  function afterCleanup(ids?: string[]) {
    if (!base() || destroyed) return
    // Settings cleanup confirms a set of IDs for this profile, without
    // individual lifetimes. Only this bulk action removes all their copies.
    if (ids) {
      const gone = new Set(ids)
      if (gone.has(DEFAULT_SUPERVISOR_SESSION_ID)) supervisor.forget(base())
      for (const sid of gone) {
        sidebarChecks.forget(sid)
        drafts.delete(draftKey(sid))
        recovery.forget(base(), sid)
        retention.forget(base(), sid)
      }
      ++listRead
      list.update((items) => items.filter((s) => !gone.has(s.id)))
      if (gone.has(selected())) enter("")
    } else if (selected()) {
      remember()
      enter("")
      notice.set("清理结果待核实，请从刷新后的列表选择会话")
    }
  }
  // The review occupies the source draft's slot. Selecting another session
  // parks it there, leaving any existing ordinary first message untouched.
  const photoOffer = () => textOnlyPhotos() && !!images.items().length
  const freeForPhotos = () => !firstDelivery() && admittedHere() && owner() && !busy() && !connecting() && !running() &&
    !images.loading() && !files.pending() && !files.items().length && !workReference() &&
    !prompt() && !skillIds().length && !retention.current() && !retention.busy()
  const canMovePhotos = () => photoOffer() && !recovery.canRestore() && !separateDraftKind() && freeForPhotos() && !!activePhotoSource()
  function movePhotos() {
    const from = activePhotoSource()
    if (!canMovePhotos() || !from) return
    remember()
    const key = draftKey(), source = drafts.get(key)!
    const before = { ...source, text: "", images: [], recall: undefined, signature: undefined, id: undefined }
    drafts.set(key, {
      photo: { from, before }, text: draft(), images: images.items(), model: defaultModel,
      permission: "default", pickedPermission: true, effort: defaultEffort, ultra: false, pickedEffort: true,
    })
    enter(from.session)
  }
  const canReturnPhotos = () => !!photoReview() && freeForPhotos()
  async function checkPhotoSource(g: number) {
    const review = photoReview()
    if (!review) return false
    const current = () => valid(g) && admittedHere() && owner() && photoReview() === review
    const verified = await verifyPhotoSource(base(), review.from, current)
    if (current()) photoMismatch.set(!verified)
    return verified && current()
  }
  async function returnPhotos() {
    const review = photoReview(), g = generation
    if (!review || !canReturnPhotos()) return
    sessionBusy.set(true)
    try {
      if (!await checkPhotoSource(g) || !valid(g)) return
      const restored = { ...review.before, text: draft(), images: images.items() }
      drafts.set(draftKey(), restored)
      enter(review.from.session)
    } finally {
      if (valid(g)) sessionBusy.set(false)
    }
  }
  function setWorkspace(project: string, path: string) {
    if (busy() || connecting() || !base()) return
    if (!selected() && !quickDraft() && !photoReview() && project === projectId() && path === workspacePath()) return
    remember()
    enter("", project, path)
  }
  function startLocalChat() {
    if (busy() || connecting() || !loopback(base()) || quickDraft()) return
    remember()
    panel.set(null)
    enter("", "", "", true)
  }
  function select(sid: string) {
    if (!sid) return setWorkspace("", "")
    if (busy() || connecting() || !base() || sid === selected()) return
    remember()
    enter(sid)
  }
  function forgetMemory(prefix: string) {
    for (const key of drafts.keys()) if (key.startsWith(prefix)) drafts.delete(key)
  }
  function forgetUnbound(which: "all" | "first-deliveries") {
    const keep = Array.from(suspended().values(), (position) => position.prefix)
    for (const [key, item] of drafts) {
      if ((which === "all" || item.firstDelivery) && !keep.some((prefix) => key.startsWith(prefix))) drafts.delete(key)
    }
  }
  // A split pane may have failed to reconnect. Its base and current visit
  // are then empty, but the verified primary can still revoke this profile.
  function forgetSuspended(id: string) {
    const position = takeSuspended(id)
    if (position) forgetMemory(position.prefix)
    companion?.forgetSuspended(id)
  }
  // Host exits suspend the editor and its stream. Explicit sign-out clears
  // drafts, including copies persisted under the verified identity.
  function detach(interrupted: boolean) {
    const visit = connected()
    const replaced = interrupted && (!visit || (visit.current() && !visit.sameAccount()))
    if (admission() === "ordinary") {
      // A deliberate sign-out invalidates its own grant. Stop observing
      // this pane before that happens. Never sign out a replacement login.
      admission.set(undefined)
      if (interrupted) forgetUnbound("all")
    }
    if (interrupted && visit?.id && visit.memory === visit.id) {
      remember(true)
      const work = auxiliary || replaced ? undefined : supervisor.suspend()
      suspended.set(new Map(suspended()).set(visit.id, {
        interruption: visit.stoppedByApp() ? undefined : Symbol(),
        prefix: draftPrefix(), session: photoReview()?.from.session || selected(), project: projectId(), path: workspacePath(), quick: quickDraft(),
        // Loss of admission hides the copy action before suspension runs.
        // Keep the guard for the old profile even if its editors are empty.
        work, unsaved: !!work || retention.blocksHandoff() || detached()?.scope === draftPrefix(),
      }))
    }
    if (!auxiliary) supervisor.forget(base())
    magpieConnection.set(null)
    magpieReview.set(null)
    serviceGeneration++
    sidebarChecks.reset()
    ++defaultsRead
    if (interrupted) {
      // The host may stay alive while this particular account loses access.
      // Retire only that account, never credentials installed by a newer visit.
      if (visit && visit.memory !== visit.id) forgetMemory(draftPrefix())
      if (!auxiliary && visit?.sameAccount()) signOut(base())
      recovery.leave()
    } else {
      if (!auxiliary) signOut(base())
      // Disconnect revokes both panes of this connection. Other verified
      // profiles may have edits that never reached disk before a host exit.
      const profile = recoverableProfile()
      if (profile) forgetSuspended(profile)
      forgetUnbound("all")
      if (storeAllowed()) {
        recovery.forget(base())
        retention.forget(base())
        void discardDiscussionDrafts(base())
      } else recovery.leave()
    }
    localRecovery.set(false)
    defaultModel = undefined
    defaultEffort = "auto"
    defaultPermission = "default"
    defaultUltra = false
    batch(() => {
      base.set("")
      admission.set(undefined)
      enter("")
      groups.set([])
      list.set([])
      owner.set(false)
      vision.update()
      capabilities.set([])
      features.set([])
      total.set(0)
      supportsStateFirst.set(false)
      panel.set(auxiliary || (interrupted && !replaced) ? null : "connection")
      if (!auxiliary && replaced) notice.set(nativeText("connectionReplaced"))
    })
    if (!interrupted && !auxiliary) void Storage.removeItem(backendKey).catch(() => {})
  }
  effect(() => {
    if (!admittedHere()) untracked(() => batch(() => detach(true)))
  })
  function disconnect() {
    if (busy() || connecting() || peerLocked()) return
    // Explicit sign-out retires both live editors before dropping credentials.
    // A pane orphaned by loss of its primary connection is only suspended.
    const interrupted = !admittedHere() || (!!primary && primary.base() !== base())
    batch(() => {
      if (!interrupted) peer()?.disconnect()
      detach(interrupted)
    })
  }
  function resumeProfile(origin: string) {
    const id = nativeProfileScope(origin)
    if (auxiliary && !base() && id && suspended().has(id)) void connect(origin)
  }
  function unsavedForHandoff() {
    // A split pane may still be offline after the primary has reconnected.
    // It must not hide a draft from this profile's return preflight.
    const id = nativeProfileScope(managedOrigin)
    return retention.blocksHandoff() || !!(id && connected()?.memory !== id && suspended().get(id)?.unsaved)
  }
  // Make the same offer for every managed profile. A sign-in screen must not
  // inspect the previous owner's storage or reveal whether it contains drafts.
  let pendingReview: CredentialReview | undefined
  function reviewCredentials(value: string, remote: boolean) {
    let origin: string
    try {
      origin = api.backendOrigin(value, remote)
    } catch {
      return // connect() reports the invalid origin.
    }
    const visit = profileVisit(origin)
    if (!visit?.id || !visit.current()) return
    const sameAccount = watchAuthorization(origin), connection = serviceGeneration
    const review: CredentialReview = {
      origin,
      suspend: origin === base() && recoverableProfile() === visit.id,
      current: () => !destroyed && pendingReview === review && sameService(connection) && sameAccount() && visit.current(),
      cancel() { if (pendingReview === review) pendingReview = undefined },
    }
    pendingReview = review
    return review
  }
  async function connect(value: string, firstSession?: string, auth?: SignIn, review?: CredentialReview) {
    if (busy() || connecting() || peerLocked()) return
    // A credential change always starts from a detached pair of panes.
    if (auth && base() && !review) {
      notice.set(
        l(
          "请先断开当前连接再重新验证",
          "Disconnect before signing in again.",
          "請先中斷目前連線再重新驗證。",
          "いったん接続を切ってから再認証してください。",
          "Déconnectez-vous avant de vous authentifier à nouveau.",
          "फिर से साइन इन करने से पहले कनेक्शन बंद करें।",
        ),
      )
      return
    }
    let origin: string
    try {
      origin = api.backendOrigin(value, auth?.remote || auxiliary)
    } catch (e) {
      notice.set(messageOf(e))
      return
    }
    const visit = profileVisit(origin)
    if (visit && !visit.current()) return
    const credential = Boolean(auth?.secret || auth?.remote)
    const approved = review && credential && visit?.id && review === pendingReview && review.origin === origin && review.current()
    pendingReview = undefined
    if ((review || (visit?.id && credential)) && !approved) {
      notice.set(nativeText("credentialReviewRequired"))
      return
    }
    if (review && base()) {
      // Keep local recovery available until both authentication and the
      // subsequent owner read succeed. A failed login must not erase drafts.
      if (review.suspend) {
        const split = peer()
        batch(() => {
          detach(true)
          split?.disconnect()
          panel.set("connection")
        })
      } else disconnect()
    }
    connecting.set(true)
    notice.set("")
    let undo: (() => void) | undefined
    try {
      if (auth && credential) {
        const before = sameAuthorization(origin)
        undo = await signIn(origin, auth, () => !destroyed && before() && (!visit || visit.current()))
      }
      const sameAccount = sameAuthorization(origin)
      const current = () => !destroyed && sameAccount() && (!visit || visit.current()) && (!primary || primary.base() === origin)
      if (!current()) {
        undo?.()
        return
      }
      let caps: string[] = [],
        version = "",
        admitted = false
      const restoreLocal =
        !auxiliary &&
        !auth?.secret &&
        !auth?.remote &&
        !hasSignIn(origin) &&
        loopback(origin) &&
        (!base() || base() !== origin || localRecovery())
      const [page, catalog, defaults, last, provider] = await Promise.all([
        api.sessions(origin),
        readGroups({ base: origin, session: "" }),
        api.defaults(origin).catch(() => undefined),
        restoreLocal ? Storage.getItem(sessionKey(origin)).catch(() => null) : null,
        checkOwner(origin, value => { caps = value }, value => { version = value })
          .then(async (ok) => {
            admitted = ok
            if (ok && current()) await readVerification(origin).catch(() => {})
            return ok && current() ? loadSnapshot(origin) : undefined
          })
          .catch(() => undefined),
      ])
      if (!current()) {
        undo?.()
        return
      }
      // Keep the reconnect action reachable if owner verification failed.
      // A fresh unverified editor would hide the suspended draft and receipt.
      if (visit?.id && (credential || suspended().has(visit.id)) && !admitted) throw Error(nativeText("accessUnavailable"))
      if (!auxiliary && base() !== origin) signOut(base())
      magpieConnection.set(null)
      magpieReview.set(null)
      remember()
      recovery.leave()
      // Only suspended managed profiles can keep a split pane's first draft.
      // Its old service generation cannot authorize retry on the new visit.
      forgetUnbound("first-deliveries")
      if (!auxiliary && admitted && loopback(origin) && credential) {
        if (visit?.id) forgetSuspended(visit.id)
        void discardDiscussionDrafts(origin)
        void recoveryRecords.remove(origin, undefined, forProfile(nativeProfileScope(origin)))
        retention.forget(origin)
      }
      serviceGeneration++
      sidebarChecks.reset()
      serviceVersion = version
      defaultModel = defaults?.model
      defaultUltra = provider?.ultra ?? false
      defaultEffort = provider?.routes.chat.effort ?? "auto"
      defaultPermission = defaults?.permission ?? "default"
      batch(() => {
        // Split panes inherit the primary's recovery policy. A credentialed
        // visit or guest must never adopt or populate local owner's drafts.
        const memory = visit?.id && admitted && (restoreLocal || (primary && primary.recoverableProfile() === visit.id))
          ? visit.id : undefined
        const position = memory ? takeSuspended(memory) : undefined
        admission.set(visit ? {
          ...visit, owner: admitted, sameAccount, credential, memory: memory ?? visit.ephemeral + "." + serviceGeneration,
        } : "ordinary")
        localRecovery.set(restoreLocal)
        base.set(origin)
        owner.set(admitted)
        vision.update(provider)
        capabilities.set(caps)
        if (position?.work && admitted && restoreLocal && position.prefix === draftPrefix())
          supervisor.resume(position.work)
        address.set(origin)
        list.set(page.items)
        total.set(page.total)
        features.set(page.features)
        supportsStateFirst.set(page.supportsStateFirst)
        groups.set(catalog)
        routingInvalid.set(false)
        if (panel() !== "discussionGuest") panel.set(null)
        if (position && firstSession === undefined)
          enter(position.session, position.project, position.path, position.quick)
        else enter(firstSession ?? (last && page.items.some((s) => s.id === last) ? last : ""))
      })
      if (!auxiliary) {
        if (visit?.id && admitted && restoreLocal) companion?.resumeProfile(origin)
        if (admitted && caps.includes("magpie.handoff.v1") && localMagpieOrigin(origin, true)) {
          magpieConnection.set({ origin })
        }
        if (!restoreLocal) void Storage.removeItem(backendKey).catch(() => {})
        else void Storage.setItem(backendKey, origin).catch(() => {})
      }
    } catch (e) {
      undo?.()
      if (!destroyed) notice.set(messageOf(e))
    } finally {
      if (!destroyed) connecting.set(false)
    }
  }
  // Tightening policy takes effect even for an inherited draft. A new, more
  // permissive policy must not silently elevate a message already being written.
  function inheritedPermission(current: PermissionMode, started: boolean, manual: boolean) {
    const rank = { default: 0, bypass: 1, auto: 2 }
    if (manual) return current
    // Never pin an inherited elevation as an explicit override. The visible
    // change also invalidates an in-flight owner check and any file reviews.
    return started && rank[current] < rank[defaultPermission] ? "default" : defaultPermission
  }
  function applyPermissionDefault(mode: PermissionMode) {
    peer()?.applyPermissionDefault(mode)
    defaultPermission = mode
    if (!selected()) draftPermission.set(inheritedPermission(draftPermission(), hasDraftContent(), pickedPermission))
  }
  // The verified provider snapshot is authoritative. Refreshing display names
  // in the catalog is independent of the saved routing and permission policy.
  async function refreshDefaults(snapshot?: ProviderSnapshot) {
    if (!snapshot) return
    void peer()?.refreshDefaults(snapshot)
    vision.update(snapshot)
    const origin = base(),
      service = serviceGeneration,
      seq = ++defaultsRead
    const { provider, model, effort } = snapshot.routes.chat
    defaultModel = provider && model ? { provider, model } : undefined
    defaultEffort = effort
    defaultUltra = snapshot.ultra
    if (!selected() && !busy() && !connecting())
      batch(() => {
        const started = hasDraftContent()
        // First-run drafts can predate any model. Fill only the missing
        // binding, preserving a manual choice and the draft's other policies.
        if (!pickedModel && (!started || !draftModel())) draftModel.set(defaultModel)
        if (!pickedEffort && !started) {
          draftEffort.set(defaultEffort)
          draftUltra.set(defaultUltra)
        }
      })
    try {
      const catalog = await readGroups({ base: origin, session: "" })
      if (sameService(service) && seq === defaultsRead) groups.set(catalog)
    } catch {
      if (sameService(service) && seq === defaultsRead)
        notice.set(
          l(
            "无法刷新模型目录，请重新连接 Bamboo",
            "Could not refresh the model catalog. Reconnect to Bamboo.",
            "無法重新整理模型目錄，請重新連線至 Bamboo。",
            "モデル一覧を更新できません。Bamboo に再接続してください。",
            "Impossible d’actualiser les modèles. Reconnectez-vous à Bamboo.",
            "मॉडल सूची रीफ़्रेश नहीं हुई। Bamboo से फिर कनेक्ट करें।",
          ),
        )
    }
  }
  function invalidateRouting() {
    ++defaultsRead
    routingInvalid.set(true)
    vision.update()
    groups.set([])
    peer()?.invalidateRouting()
  }
  function restoreRouting() {
    routingInvalid.set(false)
    peer()?.restoreRouting()
  }
  async function reloadSettings() {
    const origin = base(),
      revision = serviceGeneration
    if (!origin) return
    const verified = await checkOwner(origin).catch((error) => {
      if (connected()?.credential && error instanceof BambooResponseError &&
        (error.status === 401 || error.status === 403)) return false
      throw error
    })
    if (!verified) {
      if (sameService(revision)) {
        owner.set(false)
        vision.update()
        if (localRecovery()) void discardDiscussionDrafts(origin)
        magpieConnection.set(null)
        magpieReview.set(null)
        applyPermissionDefault("default")
      }
      throw Error(
        l(
          "无法确认设置权限，请重新连接",
          "Could not verify settings access. Reconnect to Bamboo.",
          "無法確認設定權限，請重新連線。",
          "設定権限を確認できません。再接続してください。",
          "Accès aux paramètres non confirmé. Reconnectez-vous.",
          "सेटिंग की अनुमति की पुष्टि नहीं हुई। फिर कनेक्ट करें।",
        ),
      )
    }
    const [defaults, profile] = await Promise.all([
      api.defaults(origin).catch(() => null),
      loadSnapshot(origin).catch(() => null),
    ])
    if (!sameService(revision)) return
    applyPermissionDefault(defaults?.permission ?? "default")
    if (profile) await refreshDefaults(profile)
    if (!defaults || !profile)
      throw Error(
        l(
          "已更新配置，无法刷新全部默认值，请重新连接",
          "Settings updated. Reconnect to refresh all defaults.",
          "設定已更新，請重新連線以更新所有預設值。",
          "設定を更新しました。再接続して既定値を更新してください。",
          "Paramètres mis à jour. Reconnectez-vous pour actualiser les valeurs par défaut.",
          "सेटिंग बदल गई है। सभी डिफ़ॉल्ट रीफ़्रेश करने के लिए फिर कनेक्ट करें।",
        ),
      )
    if (sameService(revision)) {
      if (routingStale() && !groups().length)
        throw Error(
          l(
            "无法确认导入后的模型，请重新连接",
            "Could not verify imported models. Reconnect to Bamboo.",
            "無法確認匯入後的模型，請重新連線。",
            "インポートしたモデルを確認できません。再接続してください。",
            "Impossible de vérifier les modèles importés. Reconnectez-vous.",
            "आयात किए गए मॉडल की पुष्टि नहीं हुई। फिर कनेक्ट करें।",
          ),
        )
      restoreRouting()
      refreshCurrent()
    }
  }
  // A re-created connection has a different identity even when the label
  // and model match. Never submit an imported conversation through a guess.
  function modelRepair() {
    if (!selected() || localText() || !importedProfile(base())) return
    const current = info()
    if (!current) return
    if (modelPending(base()) || !groups().length) return "setup"
    if (!groups().some((group) =>
      group.provider === current.provider && group.models.includes(current.model),
    )) return current.editable ? "select" : "setup"
  }
  // Keep the editor and provider settings available while stopping every
  // path that could submit this draft, including speculative completion.
  const executionBlocked = () =>
    !admittedHere() ||
    routingStale() ||
    (owner() && !selected() && modelPending(base())) ||
    (!!selected() && importedProfile(base()) && !info()) ||
    !!modelRepair()
  // A first chat without a recovery scope has no verified actor. Keep only
  // a guard on this visit's existing draft. Never post it to /chat/recover.
  function firstAttempt(id: string): FirstDelivery {
    const account = sameAuthorization(base()), service = serviceGeneration, admitted = owner()
    return { id, current: () => admitted && owner() && sameService(service) && account() }
  }
  function firstBlocked() {
    const attempt = firstDelivery()
    if (!attempt) return false
    const previous = drafts.get(draftKey())
    return !!photoReview() || !attempt.current() || previous?.id !== attempt.id || previous.signature !== preparedSend().sig
  }
  function discardFirstDelivery(attempt: FirstDelivery) {
    if (locked() || firstDelivery() !== attempt) return
    for (const [key, item] of drafts) {
      if (item.id === attempt.id) drafts.set(key, { ...item, firstDelivery: undefined, id: undefined, signature: undefined })
    }
    firstDelivery.set(undefined)
    notice.set("")
  }
  function dropTarget() {
    if (!owner() || !loopback(base()) || executionBlocked() || attachmentsLocked() || files.pending() ||
      loading() || running() || localText() || photoReview() || photoOffer() || workReference() ||
      recovery.canRestore() || firstDelivery() || retention.current() || contextOpen() || panel() ||
      (selected() && (!info()?.canSend || !info()?.expectedRootMode)) ||
      (selected() === "bamboo-default-supervisor" && info()?.mode === "ultra")) return ""
    return JSON.stringify([generation, serviceGeneration, editor.visit(), fileTarget()])
  }
  async function verifyDrop(current = () => true) {
    const g = generation, destination = fileTarget(), same = sameAuthorization(base())
    if (!current() || !await checkOwner(base()) || !valid(g) || !same() || !current()) return false
    const latest = selected() ? await readSession(target()) : undefined
    return valid(g) && same() && current() && (!latest || (latest.canSend && destination === fileTarget(latest)))
  }
  const pathReview = createPathReview({
    text: draft,
    workspace: () => selected() ? info()?.workspace ?? "" : workspacePath(),
    // busy() includes the full attachment lock, including another image
    // reader. The active reader itself must be able to recheck dropTarget.
    target: () => retention.busy() ? "" : dropTarget(),
    verify: verifyDrop,
    protect() {
      protectedScope.set(authority())
    },
    report: notice.set,
  })
  async function dropFiles(event: FileDrop, end: number, receiver: Parameters<typeof editor.bind>[0]) {
    const visit = dropTarget(), field = editor.ready()
    if (!visit || !field || field !== receiver || retention.busy() || pathReview.saving()) return
    const { references, pictures } = splitDrop(event)
    if (!references.length && !pictures.length) return
    if (pictures.length) {
      const same = sameAuthorization(base()), before = draft()
      const active = () => same() && visit === dropTarget() && field === editor.ready() && before === draft() &&
        (!selected() || online()) && !retention.blocksSend()
      if (!active()) return
      pathReview.cancel()
      let confirmed = false
      const current = await images.load(async (existing, valid) => {
        if (!await verifyDrop(valid).catch(() => false)) throw Error(reviewImages())
        let warning = ""
        const result = await readPictures(existing, pictures, valid, message => { warning = message })
          .then(items => ({ items }), error => ({ error }))
        confirmed = await verifyDrop(valid).catch(() => false)
        if (!confirmed) throw Error(reviewImages())
        if ("error" in result) throw result.error
        if (warning) notice.set(warning)
        return result.items
      }, active)
      if (!current || !confirmed || !active()) return
    }
    // Opening a path review while the reader owns the draft would cancel it.
    // A rejected picture still leaves independent file references reviewable.
    pathReview.drop(references, end)
  }
  const canCompose = (work: boolean) =>
    Boolean(
      base() && !pathReview.pending() && !supervisor.blocked() &&
      !firstBlocked() &&
      !retention.blocksSend() &&
      !photoOffer() &&
      (!photoReview() || (!!draftModel() && !retention.uncertain() && !files.items().length && matchesContext() &&
        draftPermission() === "default" && !draftUltra())) &&
      !vision.status()?.blocked &&
      !executionBlocked() &&
      (!workReference() || (!!selected() && !localText() && owner())) &&
      (!localText() ||
        (loopback(base()) &&
          !draft().trimStart().startsWith("/") &&
          !images.items().length &&
          !files.items().length &&
          !prompt() &&
          !skillIds().length &&
          (selected() || draftModel()))) &&
      (draft().trim() || images.items().length || files.items().length) &&
      !files.pending() &&
      (!files.items().length || (!workReference() && (!selected() || !!info()?.expectedRootMode) && files.items().every(files.verified))) &&
      !images.loading() &&
      !busy() &&
      !connecting() &&
      (work
        ? runningTarget() && supervisor.channel.binding() && draft().trim() && !draft().trimStart().startsWith("/") &&
          !protectedDraft() && !retention.current() && !files.items().length && !!editor.ready()
        : !running() && (!selected() || (online() && info()?.canSend))),
    )
  const canSend = () => canCompose(false)
  const canSendWork = () => canCompose(true)
  function sendWork() {
    const binding = supervisor.channel.binding()
    if (binding && canSendWork()) void submitDraft(binding)
  }
  // Include the visit, not just the displayed session id. Replacing a
  // session or reconnecting to the same address invalidates pending reads.
  function sideTarget(seen = info()) {
    if (destroyed || !owner() || !base() || !selected() || selected() === DEFAULT_SUPERVISOR_SESSION_ID ||
        !features().includes(SIDE_CHAT_FEATURE) || localText() || connecting() || !seen?.dialogueRoot ||
        !seen.created || !Number.isFinite(Date.parse(seen.created)) || !seen.expectedRootMode) return ""
    return JSON.stringify([generation, fileTarget(seen)])
  }
  function askInSide(row: TranscriptRow, selection?: string) {
    if (!sideTarget() || busy() || loading() || executionBlocked() || sideIntent()) return
    const committed = rows().find(item => item.id === row.id && item.historyIndex === row.historyIndex)
    if (!committed || committed.content !== row.content) return
    const next = sideReference(committed, lines().window?.ids, selection)
    if (!next) return
    const previous = sideQuote()
    if (previous && !matchesReference(previous, next)) {
      notice.set(l(
        "侧聊已有引用，请先移除原引用。", "Remove the existing side chat quote first.",
        "側聊已有引用，請先移除原引用。", "先にサイドチャットの引用を削除してください。",
        "Retirez d’abord la citation existante de l’aparté.", "पहले साइड चैट से मौजूदा उद्धरण हटाएँ।",
      ))
    } else sideQuote.set(next)
    inspect("side")
  }
  function sideDraftReady() {
    return !!sideTarget() && !!editor.ready() && !locked() && !loading() && !executionBlocked() &&
      !retention.busy() && !retention.blocksSend() && !retention.current() && !detachedDraft() &&
      matchesContext() && !contextOpen() && !recovery.canRestore() && !images.items().length && !files.items().length &&
      !draft().trimStart().startsWith("/")
  }
  function appendSideQuote(scope: string, before: string, answer: string, floating: boolean) {
    const input = editor.ready()
    if (!input || !scope || scope !== sideTarget() || !sideDraftReady() || before !== draft() || !answer.trim()) return false
    const value = appendSideAnswer(before, answer)
    applyDraft({ text: value, images: [], files: [] })
    if (floating) dock.close()
    notice.set(tr("side_chat_added_to_draft"))
    // NSH orders the caret command after the text and panel changes. Waiting for
    // a frame would lose the next key or take focus back from a newer edit.
    if (editor.ready() === input && sideTarget() === scope && !locked() && draft() === value &&
        (!panel() || (panel() === "session" && inspectorTab() === "side"))) input.focus()
    return true
  }
  function personalTarget() {
    const seen = info()
    if (destroyed || !base() || selected() !== DEFAULT_SUPERVISOR_SESSION_ID || !owner() || connecting() ||
        !seen?.created || !Number.isFinite(Date.parse(seen.created)) || seen.assistantTitleVersion === undefined ||
        localText() || panel()) return ""
    return JSON.stringify([generation, fileTarget(), capabilities(), seen.assistantTitleVersion])
  }
  function personalBlock() {
    if (!personalTarget() || !capabilities().includes(PERSONAL_ASSISTANT_FEATURE) || locked() || loading() ||
        running() || executionBlocked() || !info()?.canSend || !info()?.expectedRootMode ||
        retention.busy() || retention.blocksSend() || contextOpen()) return "busy"
    if (hasDraftContent() || workReference() || detachedDraft() || sideQuestion() || recovery.canRestore() ||
        retention.current()) return "draft"
    return null
  }
  function fillPersonalDraft(target: string, value: string) {
    if (!target || personalTarget() !== target || personalBlock() || !value.trim()) return false
    // Reuse protected admission so a change in routing cannot turn this
    // personal request into a ticket when the user later sends the draft.
    applyDraft({ text: value, images: [], files: [] })
    return true
  }
  async function send() {
    if (pathReview.pending() || images.loading() || supervisor.blocked()) return
    if (running()) {
      if (info()?.mode === "ultra" || workReference()) sendWork()
      return
    }
    if (busy() || connecting() || executionBlocked() || files.pending() || retention.blocksSend() || firstBlocked()) return
    const input = draft().trim()
    if (photoOffer() || (photoReview() && !canSend())) return
    if (files.items().length && /^\/(compact|workflow|side|loop|goal)(?:\s|$)/i.test(input)) {
      notice.set(l("运行命令前请先移除文件。", "Remove the files before running a command."))
      return
    }
    if (localText() && !canSend()) {
      notice.set("本机快速对话仅支持纯文字，请确认所选模型和连接")
      return
    }
    if (!selected() && /^\/goal(?:\s|$)/i.test(input)) {
      if (images.loading() || images.items().length || skillIds().length || prompt()) {
        notice.set("运行命令前请移除图片、技能或提示词")
        return
      }
      if (/^(?:status|off|disable|disabled|clear|reset|resume|on|enable|enabled)?$/i.test(input.slice(5).trim())) {
        notice.set("请先打开会话，或在 /goal 后输入目标")
        return
      }
    }
    if (
      base() &&
      /^\/(compact$|workflow$|side(?:\s|$)|loop(?:\s|$)|goal(?:\s|$))/i.test(input) &&
      (selected() || !/^\/goal\s+\S/i.test(input))
    ) {
      if (!selected()) {
        notice.set("请先打开一个会话")
        return
      }
      if (workReference()) {
        notice.set(
          l(
            "运行命令前请取消工单引用",
            "Remove the work item reference before running a command.",
            "執行命令前請取消工單引用。",
            "コマンドを実行する前にチケットの参照を外してください。",
            "Retirez la référence au ticket avant d’exécuter une commande.",
            "कमांड चलाने से पहले वर्क आइटम का संदर्भ हटाएँ।",
          ),
        )
        return
      }
      if (images.loading() || images.items().length || skillIds().length || prompt()) {
        notice.set("运行命令前请移除图片、技能或提示词")
        return
      }
      if (/^\/(loop|goal)(?:\s|$)/i.test(input)) {
        if (selected() === "bamboo-default-supervisor") {
          notice.set("请在普通会话中使用目标和循环")
          return
        }
        command.set({ id: Date.now(), text: draft() })
        return
      }
      if (/^\/workflow$/i.test(input)) {
        draft.set("")
        inspect("workflows")
        return
      }
      if (/^\/side(?:\s|$)/i.test(input)) {
        if (!features().includes(SIDE_CHAT_FEATURE)) {
          notice.set("此服务不支持侧聊")
          return
        }
        const question = input.slice(5).trim()
        if (question && (sideQuestion() || sideIntent() || sideQuote())) {
          notice.set(l(
            "侧聊中有未发送的内容，已保留两个草稿。", "Both drafts are intact. Review the pending side question first.",
            "側聊有未傳送的內容，已保留兩份草稿。", "サイドチャットに下書きがあります。両方の下書きを残しました。",
            "L’aparté a un brouillon. Les deux textes sont conservés.", "साइड चैट में ड्राफ़्ट है। दोनों ड्राफ़्ट सुरक्षित हैं।",
          ))
          inspect("side")
          return
        }
        if (question) sideQuestion.set(question)
        draft.set("")
        inspect("side")
        return
      }
      if (input.toLowerCase() === "/compact") {
        if (!info()?.editable) {
          notice.set("等待会话空闲后重试")
          return
        }
        sessionBusy.set(true)
        const sid = selected(),
          g = generation
        try {
          const result = await api.compact(target())
          if (valid(g) && sid === selected()) {
            notice.set(result)
            draft.set("")
            refreshCurrent()
          }
        } catch (error) {
          if (valid(g)) notice.set(messageOf(error))
        } finally {
          if (valid(g)) sessionBusy.set(false)
        }
        return
      }
    }
    if (!canSend()) return
    await submitDraft()
  }
  function preparedSend(work = false) {
    const original = draft(),
      reviewed = files.items(),
      text = fileMessage(original, reviewed),
      oldSid = selected(),
      key = draftKey(),
      model = draftModel()
    // Never replay an inherited elevation as an explicit override. Bamboo
    // stamps its durable policy even when a previous readback timed out.
    const inheritPermission =
      !pickedPermission && draftPermission() === defaultPermission && defaultPermission !== "default"
    const guarded = !!(reviewed.length || protectedDraft() || (retention.current() && !retention.memoryOnly()))
    const destination = fileTarget()
    // Bamboo treats a bound Ultra Supervisor as ticket ingress, even without
    // a thread ID. That endpoint rejects the ordinary Root precondition.
    const ordinaryPhoto = images.items().length && !work && !workReference() &&
      !(oldSid === "bamboo-default-supervisor" && info()?.mode === "ultra")
    const options = {
      expectedRootMode: oldSid && (guarded || ordinaryPhoto) ? info()?.expectedRootMode : undefined,
      model,
      reference: workReference(),
      projectId: projectId(),
      workspacePath: workspacePath(),
      images: images.items(),
      skillIds: skillIds(),
      prompt: prompt(),
      localText: localText(),
      permission: localText() ? ("default" as const) : draftPermission(),
      inheritPermission: !localText() && inheritPermission,
      effort: draftEffort(),
      ultra: !localText() && draftUltra(),
    }
    const inheritedUpload = !oldSid && options.inheritPermission && (guarded || !!options.images.length)
    const policyChanged = () => destination !== fileTarget() || defaultPermission !== options.permission
    const sig = JSON.stringify([
      text,
      options.expectedRootMode,
      images.items().map((i) => i.id),
      skillIds(),
      prompt(),
      workReference(),
      oldSid ? null : { ...options, images: undefined },
    ])
    return { original, reviewed, text, oldSid, key, guarded, destination, options, sig, inheritedUpload, policyChanged }
  }
  async function submitDraft(runningWork?: WorkBinding) {
    const { original, reviewed, text, oldSid, key, guarded, destination, options, sig, inheritedUpload, policyChanged } = preparedSend(!!runningWork)
    const old = drafts.get(key)
    const id = old?.signature === sig && old.id ? old.id : crypto.randomUUID()
    if (oldSid === DEFAULT_SUPERVISOR_SESSION_ID && !guarded && !retention.current() &&
        (runningWork || options.reference || info()?.mode === "ultra")) {
      const current = captureVisit(), source = editor.ready(), draftIdentity = workEditor()
      if (await supervisor.submit({
        id, text, options, destination: workTarget(), recall: recovery.recall(), route: vision.routeKey(),
      }, undefined, runningWork)) return
      if (!current() || !source || source !== editor.ready() || draftIdentity !== workEditor() ||
          destination !== fileTarget() || !canSend() || retention.current() || protectedDraft()) return
    }
    if (runningWork) return
    if (options.images.length && exceedsChatLimit(api.chatRequest(oldSid || undefined, text, id, options))) {
      notice.set(tr("image_request_rejected"))
      return
    }
    const sending: Draft = {
      photo: photoReview(),
      refusedPhotos: refusedPhotos(),
      text: original,
      files: reviewed,
      ...options,
      lifetime: activeLifetime ?? old?.lifetime,
      detached: detachedDraft(),
      signature: sig,
      id,
    }
    drafts.set(key, sending)
    const sendingGeneration = generation
    const previous = firstDelivery()
    const source = photoReview()?.from.session
    let attempted: FirstDelivery | undefined
    sessionBusy.set(true)
    notice.set("")
    try {
      if (previous) {
        let version = ""
        const authorized = await checkOwner(base(), undefined, value => { version = value }).catch(() => false)
        if (!valid(sendingGeneration)) return
        if (!authorized || version !== serviceVersion || firstDelivery() !== previous || firstBlocked()) {
          firstDelivery.set({ id: previous.id, current: () => false })
          return
        }
      }
      if (photoReview() && (!await checkPhotoSource(sendingGeneration) || !valid(sendingGeneration))) return
      const photos = options.images.length ? await checkImages(guarded ? "protected" : "chat") : undefined
      if (options.images.length && !photos) return
      if (inheritedUpload) {
        // An inherited permission is omitted on the wire. Do not upload to
        // a different default or convert a previous elevation to an override.
        const fresh = await api.defaults(base()).catch(() => undefined)
        if (!valid(sendingGeneration)) return
        if (!fresh || policyChanged()) throw Error(recheckPermission())
        if (fresh.permission !== options.permission) {
          applyPermissionDefault(fresh.permission)
          throw Error(recheckPermission())
        }
      }
      if (oldSid && guarded) {
        // Recheck before transmitting bytes, then bind the actual admission under
        // Bamboo's persistence lock to the same Root and tool authority.
        const fresh = await readProtectedSession(target(), info()?.mode, () => valid(sendingGeneration))
        if (!valid(sendingGeneration)) return
        if (!fresh.canSend || !options.expectedRootMode || executionBlocked() || workReference() ||
          destination !== fileTarget(fresh) || reviewed.some((file) => file.destination !== destination)) {
          void refreshInfo(sendingGeneration)
          throw Error(photos && !reviewed.length ? reviewImages() : unverifiedFiles())
        }
        if (photos && !photos.current()) throw Error(reviewImages())
      }
      recovery.submit()
      const unconfirmed = retention.uncertain()
      const held = await retention.begin(id, options)
      if (!valid(sendingGeneration)) return
      if (inheritedUpload && policyChanged()) throw Error(recheckPermission())
      if (executionBlocked() || (guarded && destination !== fileTarget())) throw Error(unverifiedFiles())
      if (photos && !photos.current()) throw Error(reviewImages())
      if (previous && (firstDelivery() !== previous || firstBlocked())) return recovery.finish(false)
      if (!oldSid && !options.localText && !held) {
        attempted = previous ?? firstAttempt(id)
        // The host can exit after dispatch but before the request settles.
        // Leave a manual-only marker for remember() without changing the live UI.
        sending.firstDelivery = { id, current: () => false }
      }
      // Once submitted, even a missing receipt must go through delivery review.
      for (const file of reviewed) unsentFiles.delete(file.parts)
      const receipt = await api.submit(base(), oldSid || undefined, text, id, options).catch(async error => {
        if (valid(sendingGeneration) && !unconfirmed && error instanceof api.TextOnlyPhotoError) {
          refusedPhotos.set(true)
          if (held && retention.memoryOnly(held)) await retention.accepted(held)
        }
        throw error
      })
      if (!valid(sendingGeneration)) return
      if (source && (receipt.messageId !== id || !photoDestination(source, receipt.session)))
        throw Error(tr("desktop_uncertain"))
      if ((held || previous) && receipt.messageId !== id)
        throw Error(l("发送结果待核对。", "Check the delivery status."))
      if (held) {
        await retention.accepted(held)
        if (!valid(sendingGeneration)) return
      }
      recovery.finish(true)
      if (protectedScope() !== undefined) {
        editor.reset()
        protectedScope.set(undefined)
      }
      drafts.delete(key)
      workReference.set(undefined)
      draft.set("")
      images.replace([])
      files.replace([])
      skillIds.set([])
      prompt.set("")
      if (!oldSid) enter(receipt.session)
      else closeStream?.resumeActivity()
      if (options.localText && !receipt.local) notice.set("服务未启用快速对话，本次使用普通会话。")
      const g = generation
      void refreshHistory(g)
      // An accepted input is not authority to resume a whole session.
      if (receipt.failed) {
        notice.set("消息已接收，运行未启动。请核对会话后再操作。")
      } else if (receipt.run && !lines().terminal) {
        runId.set(receipt.run)
        running.set(true)
      }
      void refreshInfo(g)
      void refreshList()
      if (sibling?.base() === base()) void sibling.refreshList()
    } catch (e) {
      if (valid(sendingGeneration)) {
        if (attempted) firstDelivery.set(e instanceof BambooResponseError && (e.status === 401 || e.status === 403)
          ? { id: attempted.id, current: () => false } : attempted)
        recovery.finish(false)
        notice.set(messageOf(e))
      }
    } finally {
      if (valid(sendingGeneration)) sessionBusy.set(false)
    }
  }
  async function stopBackgroundCommand() {
    const g = generation,
      ref = target(),
      seen = info(),
      handle = monitoredCommand()?.execSessionId
    if (!ref.session || !seen || !handle || !canCancelWait()) return
    sessionBusy.set(true)
    try {
      const latest = await readConfirmedSession(ref)
      if (!valid(g)) return
      if (
        seen.created !== latest.created ||
        seen.birth !== latest.birth ||
        monitoredCommand()?.execSessionId !== handle ||
        commandWait(latest, rows())?.execSessionId !== handle
      )
        throw Error(
          l(
            "后台命令状态已变化，请刷新后重试",
            "The command status changed. Refresh and try again.",
            "背景命令狀態已變更，請重新整理後再試。",
            "バックグラウンドコマンドの状態が変わりました。更新して再試行してください。",
            "L’état de la commande a changé. Actualisez et réessayez.",
            "बैकग्राउंड कमांड की स्थिति बदल गई है। रीफ़्रेश करके फिर कोशिश करें।",
          ),
        )
      await cancelCommand(ref, handle)
      if (valid(g))
        notice.set(
          l(
            "后台命令已停止",
            "Background command stopped",
            "背景命令已停止",
            "バックグラウンドコマンドを停止しました",
            "Commande en arrière-plan arrêtée",
            "बैकग्राउंड कमांड रोक दी गई है",
          ),
        )
    } catch (e) {
      if (valid(g)) notice.set(messageOf(e))
    } finally {
      if (valid(g)) {
        sessionBusy.set(false)
        refreshCurrent()
      }
    }
  }
  async function stop() {
    const g = generation,
      ref = target()
    if (busy() || connecting() || !selected() || !running() || (localText() && !loopback(base()))) return
    sessionBusy.set(true)
    try {
      const id = runId() ?? (localText() ? null : await api.activeRun(ref))
      if (!id) throw new Error("没有可确认的活动运行")
      await api.stop(ref, id)
      if (valid(g)) {
        notice.set(
          l(
            "已请求停止",
            "Stop requested.",
            "已要求停止。",
            "停止を要求しました。",
            "Arrêt demandé.",
            "रोकने का अनुरोध भेजा गया।",
          ),
        )
        void refreshHistory(g)
        void refreshInfo(g, true)
      }
    } catch (e) {
      if (valid(g)) notice.set(messageOf(e))
    } finally {
      if (valid(g)) sessionBusy.set(false)
    }
  }
  async function save(edit: SessionEdit) {
    const seen = info(),
      g = generation,
      ref = target()
    if (!seen?.editable || busy() || running() || connecting()) return false
    sessionBusy.set(true)
    notice.set("")
    try {
      const result = await saveSession(
        ref,
        seen,
        edit,
        () =>
          valid(g) &&
          (!("permission" in edit) ||
            !(ref.session === "bamboo-default-supervisor" || seen.dispatchInherits) ||
            owner()),
      )
      if (valid(g)) {
        ++infoRead
        info.set(result)
        return true
      }
    } catch (e) {
      if (valid(g)) {
        notice.set(messageOf(e))
        info.set(null)
        await refreshInfo(g)
      }
    } finally {
      if (valid(g)) sessionBusy.set(false)
    }
    return false
  }
  async function choosePermission(mode: PermissionMode, inheritanceConfirmed = false) {
    if (busy() || connecting() || running()) return false
    if ((selected() === "bamboo-default-supervisor" || info()?.dispatchInherits === true) && !owner()) return false
    if (selected()) return save({ permission: mode, inheritanceConfirmed })
    pickedPermission = true
    draftPermission.set(mode)
    return true
  }
  function sidebarRow(sid: string) {
    return sidebarTarget(base(), list(), sid, visibleLifetime(sid))
  }
  function sidebarView(sid: string): SidebarView {
    // Drafts can survive a new visit to the same profile. Bind edits and
    // their receipts to the live authorization at the start of this visit.
    const g = generation, service = serviceGeneration, origin = base(), wasOwner = owner()
    const indexAtStart = listRead, detailAtStart = infoRead
    const visit = profileVisit(origin), sameAccount = watchAuthorization(origin)
    const connected = () => sameService(service) && base() === origin && owner() === wasOwner &&
      admittedHere() && sameAccount() && (!visit || visit.current())
    const authorized = () => valid(g) && !connecting() && connected()
    const target = sidebarRow(sid)
    return {
      target,
      participates: !!target || sid === selected() || !!visibleLifetime(sid) || list().some(row => row.id === sid),
      connected,
      authorized,
      detail: () => sid === selected() ? info() : null,
      current: () => {
        // Only supersede a read issued before this operation. A later index or
        // selected detail may still reveal a replacement, even if it is slow.
        if (!authorized() || indexAtStart !== listRead || (sid === selected() && detailAtStart !== infoRead)) return false
        const latest = sidebarRow(sid)
        return sameTarget(target, latest) && target?.witnessed === latest?.witnessed &&
          target?.title_version === latest?.title_version &&
          target?.title_generated === latest?.title_generated
      },
      publish: ({ snapshot, fields }, readOnly) => {
        sidebarChecks.remember(sid, snapshot, connected)
        // Keep loaded pages. An older index request must not undo the confirmed row.
        ++listRead
        list.update((items) => items.map((s) => (s.id === sid ? { ...s, ...fields } : s)))
        if (sid !== selected()) return
        if (info() && activeLifetime) {
          ++infoRead
          activeLifetime = { birth: snapshot.birth, created: snapshot.created }
          info.set(snapshot)
        } else if (!readOnly) {
          // An edit receipt cannot validate a restored draft or pending mode
          // recovery. A manual check must never initiate a recovery POST.
          void refreshInfo(g)
        }
      },
    }
  }
  function sidebarPeer(sid: string) {
    const other = peer()?.sidebarView(sid)
    return other?.participates ? other : undefined
  }
  const sidebarChecks = createSidebarChecks({
    view: sidebarView, peer: sidebarPeer, target: sidebarRow,
    offPage: ({ session, birth, created }) => {
      if (list().length >= total() || list().some(row => row.id === session)) return false
      const seen = visibleLifetime(session)
      return !seen || (seen.birth === birth && seen.created === created)
    },
    blocked: () => busy() || connecting() || peerLocked(),
  })
  async function sidebar(sid: string, edit: SidebarEdit, view = sidebarView(sid)) {
    const g = generation
    if (busy() || peerLocked() || !base() || !view.authorized() || sidebarChecks.has(sid)) return false
    const split = sidebarPeer(sid), detailAtStart = infoRead
    let submitted: SidebarCheck | undefined
    sessionBusy.set(true)
    notice.set("")
    try {
      const receipt = await editSidebar(view, split, edit, check => { submitted = check })
      verifySidebarVersion(receipt, view, split)
      batch(() => {
        view.publish(receipt)
        split?.publish(receipt)
      })
      return true
    } catch (e) {
      if (view.authorized()) {
        const message = messageOf(e)
        notice.set(message)
        if (submitted) sidebarChecks.add(submitted, view, () => {
          if (valid(g) && notice() === message) notice.set("")
        })
        if (e instanceof SidebarChanged && sid === selected() && infoRead === detailAtStart) await refreshInfo(g)
      }
      return false
    } finally {
      if (valid(g)) sessionBusy.set(false)
    }
  }
  const beginRename = (sid: string) => {
    const view = sidebarView(sid)
    return (name: string) => name.trim() ? sidebar(sid, { title: name.trim() }, view) : Promise.resolve(false)
  }
  const pin = (sid: string, pinned: boolean) => sidebar(sid, { pinned })
  function chooseModel(model: PickerModelRef) {
    if (selected()) void save({ model })
    else {
      pickedModel = true
      draftModel.set(model)
    }
  }
  async function chooseEffort(effort: PickerSelection) {
    if (busy() || connecting() || running()) return
    if (selected()) {
      let seen = info()
      if (!seen?.editable) return
      if ((effort === "ultra") !== (seen.mode === "ultra")) {
        const ref = target(),
          g = generation
        sessionBusy.set(true)
        notice.set("")
        try {
          ++infoRead
          seen = await changeRootMode(ref, seen, effort === "ultra")
          if (!valid(g)) return
          ++infoRead
          info.set(seen)
          void refreshList()
        } catch (error) {
          if (valid(g)) {
            notice.set(messageOf(error))
            info.set(null)
            await refreshInfo(g)
          }
          return
        } finally {
          if (valid(g)) sessionBusy.set(false)
        }
      }
      if (effort !== "ultra" && seen.effort !== effort) await save({ effort })
      return
    }
    pickedEffort = true
    draftUltra.set(effort === "ultra")
    if (effort !== "ultra") draftEffort.set(effort)
  }
  function theme(value: Appearance) {
    themeRevision++
    appearance.set(value)
    setColorScheme(value)
    void Storage.setItem("lotus.appearance", value).catch(() => {})
  }
  const themeAtStart = themeRevision
  void Storage.getItem("lotus.appearance")
    .then((v) => {
      if (!destroyed && themeRevision === themeAtStart && (v === "dark" || v === "light" || v === "system")) {
        appearance.set(v)
        setColorScheme(v)
      }
    })
    .catch(() => {})
  if (!auxiliary && restoreBackend)
    void Storage.getItem(backendKey)
      .then((v) => {
        if (!destroyed && !connecting() && !base() && panel() !== "discussionGuest" && v) void connect(v)
      })
      .catch(() => {})
  return {
    preferences,
    supervisor,
    quitReview,
    goalMemory,
    resumeProfile,
    reviewCredentials,
    recoverableProfile,
    supervisorKey,
    forgetSuspended,
    interruptions,
    temporaryDrafts,
    dock,
    localText,
    photoReview, photoOffer, photoMismatch, separateDraftKind, canMovePhotos, movePhotos, canReturnPhotos, returnPhotos, canStagePhotos,
    localRecovery,
    reviewRoom,
    flushForReturn: recovery.flush,
    flushForQuit,
    unsavedForHandoff,
    retention,
    firstDelivery,
    firstBlocked,
    discardFirstDelivery,
    withdrawals,
    captureAccount,
    captureDesktopVisit,
    captureVisit,
    interruptedSession,
    protectedDraft,
    editor, sideTarget, sideDraftReady, appendSideQuote, askInSide,
    personalTarget, personalBlock, fillPersonalDraft,
    textSaveFailed: recovery.saveFailed,
    priorText: recovery.priorText,
    waitingDrafts,
    recall: recovery.choose,
    canRestore: recovery.canRestore,
    detachedDraft,
    discardDetached,
    startLocalChat,
    routingStale,
    executionBlocked,
    invalidateRouting,
    restoreRouting,
    searchJump,
    browserAttached,
    browserRequest,
    workFocus: () => workFocus().ticket,
    workRequest: workFocus,
    openWork,
    referenceWork,
    workReference,
    shareList,
    mirror,
    peerLocked,
    refreshCurrent,
    loadOlder,
    exportRows,
    reloadSettings,
    sideQuestion,
    sideIntent,
    sideQuote,
    command,
    owner,
    capabilities,
    sessionAccess,
    magpieReview,
    features,
    projectId,
    workspacePath,
    setWorkspace,
    contextOpen,
    openProjects,
    takeProjectLink,
    projectTab,
    showAutomation,
    automation,
    palette,
    images,
    imageStatus: vision.status,
    canPreviewImages: () => !destroyed && admittedHere() && owner() && !localText(),
    imageRequestStatus: () => {
      const image = lines().activity?.image
      if (!image || localText() || !admittedHere() || (runId() && image.run !== runId())) return
      return image.status
    },
    checkImages,
    files,
    canDiscardFiles,
    pickFile,
    pathReview,
    dropFiles,
    skillIds,
    skillDraftIdentity: () => JSON.stringify([serviceGeneration, generation, fileTarget()]),
    clearDisabledSkills(disabled: Set<string>) {
      if (!disabled.size) return
      const keep = (id: string) => !disabled.has(id)
      if (skillIds().some((id) => disabled.has(id))) skillIds.set(skillIds().filter(keep))
      for (const [key, item] of drafts) {
        if (key.startsWith(draftPrefix()) && item.skillIds?.some((id) => disabled.has(id)))
          drafts.set(key, { ...item, skillIds: item.skillIds.filter(keep) })
      }
    },
    prompt,
    reloadSession,
    afterCleanup,
    forgetSession,
    historyLifetimes,
    hasDetachedDraft,
    beginRename,
    sidebarView,
    sidebarChecks,
    pin,
    permission,
    choosePermission,
    base,
    address,
    selected,
    list,
    total,
    supportsStateFirst,
    groups,
    info,
    rows,
    lines,
    draft,
    draftModel,
    draftEffort,
    draftUltra,
    appearance,
    panel,
    connecting,
    busy,
    loading,
    online,
    running,
    notice,
    streamNotice,
    truncated,
    todo,
    todoError,
    taskLoading,
    canSend,
    canSendWork,
    sendWork,
    send,
    stop,
    monitoredCommand,
    canCancelWait,
    stopBackgroundCommand,
    select,
    connect,
    disconnect,
    chooseModel,
    modelRepair,
    chooseEffort,
    theme,
    openPanel,
    inspect,
    inspectorTab,
    refreshDefaults,
    applyPermissionDefault,
    refreshTasks,
    refreshList,
  }
}
export type Conversation = ReturnType<typeof createConversation>
