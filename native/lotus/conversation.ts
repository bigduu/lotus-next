import type { SideIntent } from "./SideExchange"
import { separateDraft, type DetachedDraft } from "./DetachedDraft"
import { drafts as recoveryRecords, forProfile } from "./LocalRecovery"
import { discardDiscussionDrafts } from "./DiscussionRecovery"
import { composerRecovery, type Recalled } from "./ComposerRecovery"
import { commandWait, canCancelCommand, cancelCommand } from "./CommandObservation"
import { createDock } from "./WorkbenchLayout"
import { pendingImports } from "./PendingImports"
import { isLocalTextChatId, loopback, observeLocalTurn } from "./LocalChat"
import { isBundledEngine, sameAuthorization, signIn, signOut, type SignIn } from "./Transport"
import { imageDraft, type Attachment } from "./attachments"
import { fileDraft, fileMessage, unverifiedFiles, type ReviewedFile } from "./fileDraft"
import { readConfirmedSession, changeRootMode } from "./RootMode"
import { readProtectedSession } from "./ProtectedIngress"
import { checkOwner } from "./settingsCatalog"
import { loadSnapshot, type Snapshot as ProviderSnapshot } from "./ProviderAPI"
import { modelPending, readVerification } from "./ModelVerification"
import { importedProfile, nativeProfileScope, profileVisit } from "./ProfileIdentity"
import { watchMagpie, type MagpieConnection } from "./Magpie"
import { localMagpieOrigin, type MagpieHandoff } from "../../src/services/config/magpieProtocol"
import { createPreferences, localize as l } from "./preferences"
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
} from "./messageProjection"
import type { ModelGroup, PickerModelRef, PickerSelection, OrdinaryEffort } from "./modelEffort"
import {
  editSidebar,
  type SidebarEdit,
  type PermissionMode,
  readGroups,
  saveSession,
  type Connection,
  matchesLifetime,
  type SessionEdit,
  type SessionSnapshot,
} from "./BambooSession"
import * as api from "./BambooChat"

export type InspectorTab =
  "details" | "files" | "actors" | "side" | "browser" | "workflows" | "review" | "work" | "tasks"
type Appearance = "system" | "light" | "dark"
const backendKey = "lotus.backend"
const sessionKey = (base: string) => "lotus.session." + base
const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error))
type WorkReference = { work_id: string; id: string; title: string }
type Draft = {
  birth?: string
  created?: string
  detached?: DetachedDraft
  recall?: Recalled
  reference?: WorkReference
  permission: PermissionMode
  pickedPermission?: boolean
  pickedModel?: boolean
  pickedEffort?: boolean
  text: string
  images?: Attachment[]
  files?: ReviewedFile[]
  skillIds?: string[]
  sideQuestion?: string
  sideIntent?: SideIntent
  sideQuote?: string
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
  base(): string
  busy(): boolean
  connecting(): boolean
  selected(): string
  reloadSession(id: string, cleared?: boolean): void
  forgetSession(id: string): void
  refreshCurrent(): void
  refreshList(): Promise<void>
  invalidateRouting(): void
  restoreRouting(): void
  applyPermissionDefault(mode: PermissionMode): void
  refreshDefaults(snapshot?: ProviderSnapshot): Promise<void>
}
export function createConversation(auxiliary = false, restoreBackend = true) {
  let companion: Companion | undefined, sibling: Companion | undefined
  function shareList(other: Companion) {
    sibling = other
  }
  const automation = signal<AutomationActions | null>(null)
  const browserAttached = signal(false)
  const browserRequest = signal<{ base: string; session: string; url: string; id: string } | null>(null)
  const workFocus = signal("")
  const workReference = signal<WorkReference | undefined>(undefined)
  function openWork(ticketId = "") {
    workFocus.set(ticketId)
    inspect("work")
  }
  function referenceWork(request: WorkReference) {
    if (!base() || !selected() || !owner() || localText() || busy() || connecting() || !request.work_id || !request.id)
      return
    if (files.pending() || files.items().length) {
      notice.set(l("引用工单前请先移除文件。", "Remove the files before citing a work item."))
      return
    }
    workReference.set({ ...request })
    if (panel() === "session") dock.close()
    else panel.set(null)
  }
  const searchJump = signal<{ session: string; message: string } | null>(null)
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
  const magpieReview = signal<MagpieHandoff | null>(null)
  const magpieConnection = signal<MagpieConnection | null>(null)
  const sideQuestion = signal(""),
    sideQuote = signal(""),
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
  type ManagedVisit = NonNullable<ReturnType<typeof profileVisit>> & {
    memory: string; owner: boolean; sameAccount(): boolean
  }
  const connected = signal<ManagedVisit | undefined>(undefined)
  let activeLifetime: Pick<SessionSnapshot, "birth" | "created"> | undefined
  const draft = signal(""),
    draftModel = signal<PickerModelRef | undefined>(undefined),
    draftEffort = signal<OrdinaryEffort>("auto")
  const draftPermission = signal<PermissionMode>("default")
  const permission = () => (selected() ? (info()?.permission ?? null) : draftPermission())
  const contextOpen = signal(false)
  const projectTab = signal("sessions"),
    showAutomation = signal(false),
    palette = signal(false)
  function openProjects(tab = "sessions") {
    if (!base() || busy() || connecting()) return
    projectTab.set(tab)
    panel.set("projects")
  }
  const inspectorTab = signal<InspectorTab>("details")
  const draftUltra = signal(false),
    appearance = signal<Appearance>("system"),
    panel = signal<
      "settings" | "connection" | "providers" | "session" | "projects" | "discussions" | "discussionGuest" | null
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
  let serviceGeneration = 0,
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
  const quickDraft = signal(false)
  const localText = () => quickDraft() || info()?.localText === true || (isLocalTextChatId(selected()) && !info())
  // Save the departing editor under the connection that populated it, even
  // if a different profile has already been admitted on the same port.
  const draftPrefix = () => JSON.stringify([base(), connected()?.memory, connected()?.owner ?? owner()]) + "\0"
  const admittedHere = () => {
    const visit = connected()
    return !visit || (visit.current() && visit.sameAccount() && visit.owner === owner())
  }
  const detachedScope = () => admittedHere() && (!connected() || owner()) ? draftPrefix() : undefined
  const ownedDraft = (value?: DetachedDraft) => value && value.scope === detachedScope() ? value : undefined
  const detachedDraft = () => ownedDraft(detached())
  const draftKey = (sid = selected()) =>
    draftPrefix() + (sid || "\0" + JSON.stringify([projectId(), workspacePath(), quickDraft()]))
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
    const saved = drafts.get(draftKey(sid))
    if (saved?.birth !== undefined || saved?.created !== undefined) return saved
  }
  const attachmentsLocked = () => !base() || busy() || connecting() || destroyed || localText()
  const images = imageDraft(draftKey, attachmentsLocked, notice.set)
  const fileTarget = (seen = info()) =>
    JSON.stringify([
      draftKey(), seen?.birth, seen?.created, seen?.projectId, seen?.workspace,
      selected() ? seen?.provider : draftModel()?.provider, selected() ? seen?.model : draftModel()?.model,
      seen?.expectedRootMode, selected() ? seen?.mode : draftUltra(),
    ])
  const files = fileDraft(
    fileTarget,
    () => attachmentsLocked() || images.loading() || Boolean(selected() && !info()),
    notice.set,
  )
  function pickFile() {
    if (workReference()) return
    if (selected() && !info()?.expectedRootMode) return notice.set(unverifiedFiles())
    void files.pick()
  }
  const storeAllowed = () => localRecovery() && owner() && !destroyed && admittedHere() &&
    (!isBundledEngine(base()) || !!nativeProfileScope(base()))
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
    hasWork: () => !!workReference(),
    transient: () => !!images.items().length || !!files.items().length || !!skillIds().length || !!prompt(),
  })
  const target = (): Connection => ({ base: base(), session: selected() })
  const valid = (g: number) => !destroyed && g === generation
  const sameService = (g: number) => !destroyed && g === serviceGeneration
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
  function remember() {
    if (!base()) return
    const key = draftKey(),
      old = drafts.get(key)
    drafts.set(key, {
      ...old,
      birth: activeLifetime?.birth ?? old?.birth,
      created: activeLifetime?.created ?? old?.created,
      detached: detached(),
      recall: recovery.recall(),
      text: draft(),
      reference: workReference(),
      images: images.items(),
      files: files.items(),
      skillIds: skillIds(),
      sideQuestion: sideQuestion(),
      sideIntent: sideIntent(),
      sideQuote: sideQuote(),
      prompt: prompt(),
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
      list.set([...unique.values()])
      total.set(page.total)
      features.set(page.features)
      supportsStateFirst.set(page.supportsStateFirst)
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
    try {
      const value = await readConfirmedSession(ref)
      if (!valid(g) || seq !== infoRead) return
      const previous = observedLifetime(ref.session)
      if (previous && !matchesLifetime(previous, value)) {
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
      info.set(value)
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
    const ref = target(), g = generation, wasOwner = owner()
    const authorized = () => valid(g) && !connecting() && base() === ref.base && owner() === wasOwner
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
    recovery.leave()
    clearStream()
    const g = ++generation
    activeLifetime = undefined
    batch(() => {
      // Invalidate the previous generation's admission and release its busy state together.
      sessionBusy.set(false)
      searchJump.set(null)
      browserAttached.set(false)
      browserRequest.set(null)
      workFocus.set("")
      contextOpen.set(false)
      showAutomation.set(false)
      quickDraft.set(!sid && quick)
      selected.set(sid)
      dock.restore()
      projectId.set(sid ? "" : project)
      workspacePath.set(sid ? "" : path)
      const saved = drafts.get(draftKey(sid))
      detached.set(ownedDraft(saved?.detached))
      command.set(null)
      workReference.set(saved?.reference)
      sideQuestion.set(saved?.sideQuestion ?? "")
      sideIntent.set(saved?.sideIntent)
      sideQuote.set(saved?.sideQuote ?? "")
      images.replace(saved?.images ?? [])
      files.replace(saved?.files ?? [])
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
    if (base() && localRecovery()) void Storage.setItem(sessionKey(base()), sid).catch(() => {})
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
    if (cleared && previous) drafts.set(key, { ...previous, id: undefined, signature: undefined })
    if (sid === selected()) enter(sid)
  }
  function forgetSession(sid: string) {
    peer()?.forgetSession(sid)
    if (!base() || !sid || destroyed) return
    const key = draftKey(sid)
    drafts.delete(key)
    recovery.forget(base(), sid)
    if (sid === selected()) enter("")
    ++listRead
    list.update((items) => items.filter((s) => s.id !== sid))
  }
  function afterCleanup(ids?: string[]) {
    if (!base() || destroyed) return
    if (ids) {
      const gone = new Set(ids)
      for (const sid of gone) {
        drafts.delete(draftKey(sid))
        recovery.forget(base(), sid)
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
  function setWorkspace(project: string, path: string) {
    if (busy() || connecting() || !base()) return
    if (!selected() && !quickDraft() && project === projectId() && path === workspacePath()) return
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
  // A revoked host cannot continue displaying the previous owner's editor.
  // Keep the verified profile's drafts in memory for an authorized reconnect.
  function detach(interrupted: boolean) {
    const visit = connected()
    if (interrupted && visit?.id && visit.memory === visit.id) remember()
    magpieConnection.set(null)
    magpieReview.set(null)
    serviceGeneration++
    ++defaultsRead
    if (!interrupted || visit?.memory !== visit?.id) {
      const prefix = draftPrefix()
      for (const key of drafts.keys()) if (key.startsWith(prefix)) drafts.delete(key)
    }
    if (!interrupted && storeAllowed()) {
      recovery.forget(base())
      void discardDiscussionDrafts(base())
    } else recovery.leave()
    if (!auxiliary && (!visit || visit.sameAccount())) signOut(base())
    localRecovery.set(false)
    defaultModel = undefined
    defaultEffort = "auto"
    defaultPermission = "default"
    defaultUltra = false
    batch(() => {
      base.set("")
      connected.set(undefined)
      enter("")
      groups.set([])
      list.set([])
      owner.set(false)
      capabilities.set([])
      features.set([])
      total.set(0)
      supportsStateFirst.set(false)
      panel.set(auxiliary || interrupted ? null : "connection")
    })
    if (!interrupted && !auxiliary) void Storage.removeItem(backendKey).catch(() => {})
  }
  effect(() => {
    if (!admittedHere()) untracked(() => detach(true))
  })
  function disconnect() {
    if (busy() || connecting() || peerLocked()) return
    detach(!admittedHere())
  }
  async function connect(value: string, firstSession?: string, auth?: SignIn) {
    if (busy() || connecting() || peerLocked()) return
    // A credential change always starts from a detached pair of panes.
    if (auth && base()) {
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
    connecting.set(true)
    notice.set("")
    let undo: (() => void) | undefined
    try {
      if (auth && (auth.secret || auth.remote)) {
        const before = sameAuthorization(origin)
        undo = await signIn(origin, auth, () => !destroyed && before() && (!visit || visit.current()))
      }
      const sameAccount = sameAuthorization(origin)
      const current = () => !destroyed && sameAccount() && (!visit || visit.current())
      let caps: string[] = [],
        admitted = false
      const restoreLocal =
        !auxiliary &&
        !auth?.secret &&
        !auth?.remote &&
        loopback(origin) &&
        (!base() || base() !== origin || localRecovery())
      const [page, catalog, defaults, last, provider] = await Promise.all([
        api.sessions(origin),
        readGroups({ base: origin, session: "" }),
        api.defaults(origin).catch(() => undefined),
        restoreLocal ? Storage.getItem(sessionKey(origin)).catch(() => null) : null,
        checkOwner(origin, (value) => {
          caps = value
        })
          .then(async (ok) => {
            admitted = ok
            if (ok) await readVerification(origin).catch(() => {})
            return ok ? loadSnapshot(origin) : undefined
          })
          .catch(() => undefined),
      ])
      if (!current()) {
        undo?.()
        return
      }
      if (!auxiliary && base() !== origin) signOut(base())
      magpieConnection.set(null)
      magpieReview.set(null)
      remember()
      recovery.leave()
      if (!auxiliary && loopback(origin) && (auth?.secret || auth?.remote)) {
        void discardDiscussionDrafts(origin)
        void recoveryRecords.remove(origin, undefined, forProfile(nativeProfileScope(origin)))
      }
      serviceGeneration++
      defaultModel = defaults?.model
      defaultUltra = provider?.ultra ?? false
      defaultEffort = provider?.routes.chat.effort ?? "auto"
      defaultPermission = defaults?.permission ?? "default"
      batch(() => {
        const memory = visit?.id && admitted && restoreLocal ? visit.id : undefined
        connected.set(visit && {
          ...visit, owner: admitted, sameAccount, memory: memory ?? visit.ephemeral + "." + serviceGeneration,
        })
        localRecovery.set(restoreLocal)
        base.set(origin)
        owner.set(admitted)
        capabilities.set(caps)
        address.set(origin)
        list.set(page.items)
        total.set(page.total)
        features.set(page.features)
        supportsStateFirst.set(page.supportsStateFirst)
        groups.set(catalog)
        routingInvalid.set(false)
        if (panel() !== "discussionGuest") panel.set(null)
        enter(firstSession ?? (last && page.items.some((s) => s.id === last) ? last : ""))
      })
      if (!auxiliary) {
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
    return manual || (started && rank[current] < rank[defaultPermission]) ? current : defaultPermission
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
    if (!(await checkOwner(origin))) {
      if (sameService(revision)) {
        owner.set(false)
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
  const canSend = () =>
    Boolean(
      base() &&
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
      !running() &&
      (!selected() || (online() && info()?.canSend)),
    )
  async function send() {
    if (busy() || connecting() || running() || executionBlocked() || files.pending()) return
    const input = draft().trim()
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
        if (!features().includes("session_side_chat")) {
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
    const options = {
      expectedRootMode: oldSid && reviewed.length ? info()?.expectedRootMode : undefined,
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
    const sig = JSON.stringify([
        text,
        options.expectedRootMode,
        images.items().map((i) => i.id),
        skillIds(),
        prompt(),
        workReference(),
        oldSid ? null : { ...options, images: undefined },
      ]),
      old = drafts.get(key)
    const id = old?.signature === sig && old.id ? old.id : crypto.randomUUID()
    drafts.set(key, {
      text: original,
      files: reviewed,
      ...options,
      birth: info()?.birth,
      created: info()?.created,
      detached: detachedDraft(),
      signature: sig,
      id,
    })
    const sendingGeneration = generation
    recovery.submit()
    sessionBusy.set(true)
    notice.set("")
    try {
      if (oldSid && reviewed.length) {
        // Recheck before transmitting bytes, then bind the actual admission under
        // Bamboo's persistence lock to the same Root and tool authority.
        const fresh = await readProtectedSession(target(), info()?.mode, () => valid(sendingGeneration))
        if (!valid(sendingGeneration)) return
        if (!fresh.canSend || !options.expectedRootMode || executionBlocked() || workReference() ||
          reviewed.some((file) => file.destination !== fileTarget(fresh))) {
          void refreshInfo(sendingGeneration)
          throw Error(unverifiedFiles())
        }
      }
      const receipt = await api.submit(base(), oldSid || undefined, text, id, options)
      if (!valid(sendingGeneration)) return
      recovery.finish(true)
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
  async function sidebar(sid: string, edit: SidebarEdit) {
    const g = generation
    if (busy() || connecting() || !base() || !list().some((s) => s.id === sid)) return false
    sessionBusy.set(true)
    notice.set("")
    try {
      const listed = list().find((item) => item.id === sid)
      const seen = observedLifetime(sid)
      const fresh = await editSidebar(
        { base: base(), session: sid },
        edit,
        seen,
        listed?.created_at,
        () => valid(g),
      )
      if (!valid(g)) return false
      if (sid === selected()) {
        if (info() && activeLifetime) {
          ++infoRead
          activeLifetime = { birth: fresh.birth, created: fresh.created }
          info.set(fresh)
        } else {
          // A sidebar receipt cannot validate a restored draft or replace a pending mode recovery.
          await refreshInfo(g)
          if (!valid(g)) return false
        }
      }
      list.update((items) => items.map((s) => (s.id === sid ? { ...s, ...edit } : s)))
      if (peer()?.selected() === sid) peer()?.refreshCurrent()
      else void peer()?.refreshList()
      void refreshList()
      return true
    } catch (e) {
      if (valid(g)) {
        notice.set(messageOf(e))
        if (sid === selected()) await refreshInfo(g)
      }
      return false
    } finally {
      if (valid(g)) sessionBusy.set(false)
    }
  }
  const rename = (sid: string, title: string) =>
    title.trim() ? sidebar(sid, { title: title.trim() }) : Promise.resolve(false)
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
    dock,
    localText,
    localRecovery,
    reviewRoom,
    flushForReturn: recovery.flush,
    unsavedForHandoff: () =>
      hasDraftContent() || !!detachedDraft() || !!sideQuestion() || !!sideIntent() || !!sideQuote() || !!workReference() ||
      Array.from(drafts.entries()).some(([key, item]) =>
        key.startsWith(draftPrefix()) && key !== draftKey() && !!(
          item.text || ownedDraft(item.detached) || item.images?.length || item.skillIds?.length ||
          item.sideQuestion || item.sideIntent || item.sideQuote || item.prompt || item.reference
        ),
      ),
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
    workFocus,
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
    magpieReview,
    features,
    projectId,
    workspacePath,
    setWorkspace,
    contextOpen,
    openProjects,
    projectTab,
    showAutomation,
    automation,
    palette,
    images,
    files,
    pickFile,
    skillIds,
    prompt,
    reloadSession,
    afterCleanup,
    forgetSession,
    rename,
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
