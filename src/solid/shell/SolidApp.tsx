import { LEDGER_FEATURE } from "@services/ledger"
import { ChartColumn, BookText, Bot, ChevronLeft, Container, Download, FileDown, FolderClosed, ListChecks, Loader2, Maximize, MessageSquarePlus, Minimize, Monitor, MoreHorizontal, PanelLeftOpen, PanelRightClose, PanelRightOpen, RotateCcw, Server, Sparkles, WifiOff, Workflow } from "@lucide/solid"
import { createEffect, createMemo, createSignal, Errored, lazy, Loading, onSettled, Show, untrack } from "solid-js"
import { Dynamic } from "@solidjs/web"
import { agentClient } from "@services/chat/AgentService"
import { feedConnectionIdentity } from "@services/chat/v2Stream"
import { getBackendStorageScope } from "@services/api"
import { getErrorMessage } from "@services/api/errors"
import { SESSION_CONTENT_SEARCH_FEATURE } from "@services/chat/sessionContentSearch"
import { SIDE_CHAT_FEATURE } from "@services/chat/sideChat"
import { appendSideAnswer } from "@services/chat/sideChatProtocol"
import { DISCUSSION_GUESTS_FEATURE } from "@services/discussionGuests"
import type { ProjectManifest } from "@services/project/types"
import {
  DISCUSSIONS_FEATURE, DISCUSSION_MANAGEMENT_FEATURE, DISCUSSION_ACTIVITY_FEATURE, DISCUSSION_MULTI_MENTIONS_FEATURE, DISCUSSION_PARTICIPATION_FEATURE,
  discussionsService, type DiscussionBinding, type DiscussionMember,
} from "@services/discussions"
import type { WorkExecutionSession } from "@services/tickets/projectBoard"
import { needsTicketScope } from "../workbench/work/ticketAdmission"
import { WORK_SESSION_BINDING_FEATURE } from "@services/tickets/types"
import { backendSupports, onBackendFeatures } from "@/lib/backendFeatures"
import { providerStore } from "@shared/store/appStore/slices/providerState"
import { appStore, selectSessionById } from "@shared/store/appStore/state"
import { themeStore } from "@shared/store/themeState"
import { uiLayoutStore } from "@shared/store/uiLayoutState"
import { copyText } from "@shared/utils/clipboard"
import { applyGlobalAccentToDocument, getGlobalAccentColors } from "@shared/theme/globalAccentColors"
import { getUserMessageColors } from "@shared/theme/userMessageColors"
import { isVdiSafeModeEnabled, onVdiSafeModeChange } from "@shared/utils/vdiSafeMode"
import { markSessionRead } from "@/lib/sessionReadMarkers"
import { navigateRecordedSession } from "@/lib/recordedSessionNavigation"
import { setSessionSection } from "@/lib/projectSidebarPreferences"
import { assignSessionToSection } from "@/lib/projectSidebarWrites"
import { sessionHasLiveWork } from "@/lib/sessionBackgroundTasks"
import { DEFAULT_SUPERVISOR_SESSION_ID, PERSONAL_ASSISTANT_FEATURE, isDefaultSupervisor, sessionDisplayTitle } from "@/lib/supervisor"
import type { ChatItem } from "@shared/types/chatMessages"
import type { ChatImageAttachment } from "@/lib/chatImageAttachments"
import type { OpenWorkSession } from "../project-work/WorkDetails"
import { Badge } from "../ui/badge"
import { Button } from "../ui/button"
import { DropHint } from "../ui/DropHint"
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "../ui/dropdown-menu"
import type { HistoryReadingAnchor } from "../history/VirtualHistory"
import { ScheduleHistory } from "./ScheduleHistory"
import { SkillDraftContext, type SkillDraft } from "../chat/skillDraft"
import { createChat } from "../chat/createChat"
import { createExternalSnapshot } from "../chat/snapshots"
import { useBambooCapabilities } from "../bootstrap/Root"
import type { SideChatTurn } from "@services/chat/sideChat"
import type { WorkflowRunSnapshot } from "@services/workflow/workflowRuns"
import type { PendingSideChatIntent, SideChatIntent } from "@/lib/sideChatIntent"
import type { PreviewRequest } from "@services/workspace/preview"
import { FileReviewContext, FilePreviewContext } from "../chat/history/fileReviewContext"
import type { HistoryRevealRequest } from "../chat/history/createHistoryReveal"
import type { MessageNotice } from "../chat/message-actions/createMessageActions"
import type { QuickEntry, TaskChoice } from "../chat/quickTaskChoice"
import { cn } from "@/lib/utils"
import type { HomeActions } from "../chat/home/HomeDashboard"
import type { PersonalBotActions } from "../chat/home/PersonalBot"
import type { FollowupLauncher } from "../followups/model"
import { LazyFollowupCenter } from "../followups/LazyFollowupCenter"
import { createGoalLauncher } from "../project-goals/launcher"
import { GoalButton, LazyProjectGoals } from "../project-goals/LazyProjectGoals"
import { createDesktopDrafts } from "../chat/createDesktopDrafts"
import { useComposerDraftOrigin } from "../bootstrap/composerDraftOrigin"
import { createDraftLifetime } from "../chat/createComposerDraftRecovery"
import { ComposerPanel, type ComposerDraftEditor, type ComposerMounts, type ImageDraftHandoff } from "../chat/ComposerPanel"
import { newChatRequestId } from "@services/chat/requestId"
import type { InputState } from "@shared/store/appStore/slices/inputStateSlice"
import { createGuidanceQueue } from "../chat/guidance/createGuidanceQueue"
import { transcriptWorkWait } from "../chat/status/transcriptWorkWait"
import { ConversationClearDialog } from "../chat/ConversationClearDialog"
import { createProjectDream } from "../chat/createProjectDream"
import { createEnvironment } from "../chat/environment/createEnvironment"
import { EnvironmentCard, EnvironmentLauncher } from "../chat/environment/Environment"
import { collectEnvironmentSources, environmentPathName } from "../chat/environment/environmentSources"
import { createSupervisorApprovals } from "../chat/supervisor-approvals/createSupervisorApprovals"
import { SupervisorApprovalEntry } from "../chat/supervisor-approvals/SupervisorApprovalEntry"
import { createRootModeAuthority } from "../chat/model/createRootModeAuthority"
import { createTicketIngress } from "../chat/createTicketIngress"
import { createLazyChatTicketWork } from "../workbench/work/LazyChatTicketWork"
import { sessionGoal } from "../chat/status/goalStatusLabel"
import type { SessionFeaturePage, SessionFeatureTools } from "../chat/status/sessionFeatures"
import type { PendingRequest } from "@services/tickets/types"
import { childApprovalEntry, createRunInteractionTimeline, createTaskPermissionReview } from "../chat/RunInteractions"
import { SessionVersionMigrationGate } from "../chat/status/version-migration/SessionVersionMigrationAction"
import { createStoreSelector } from "../state/createStoreSelector"
import type { SettingsTab } from "./settingsSections"
import { createModelVerification, ModelVerificationContext } from "./modelVerification"
import { createSettingsLeave, SettingsLeaveContext } from "./settingsLeave"
import { MagpieStatus } from "./magpieStatus"
import type { MagpieHandoff } from "@services/config/magpieProtocol"
import { createSettingsHistory } from "./createSettingsHistory"
import { SettingsFrame } from "./SettingsFrame"
import { createConversationExport } from "./createConversationExport"
import { ToastCard, Toasts, type ToastNotice } from "./Toasts"
import { createSessionDeletion } from "./createSessionDeletion"
import { createDiscussionUnread } from "./createDiscussionUnread"
import { mergeDiscussionList, recentDiscussions, saveDiscussion } from "./discussionOrder"
import { SessionDeletionDialog } from "./SessionDeletionDialog"
import { ExternalLinkDialog } from "./ExternalLinkDialog"
import { createProjectSections } from "./createProjectSections"
import { createSessionDrop } from "./createSessionDrop"
import { createSessionTitleMotion } from "./createSessionTitleMotion"
import { createUiText } from "./uiText"
import { restoreCommandFocus } from "@/lib/commandFocusReturn"
import { isCommandComposing } from "@/lib/commandComposition"
import { discussionProjectId } from "@/lib/discussionProject"
import { captureWorkbenchFocusReturn } from "@/lib/workbenchFocusReturn"
import { revealSidebarChange } from "./sidebarMotion"
import { revealPanel } from "../ui/panelMotion"
import { ResizableLayout } from "../ui/resizable-layout"
import { createStoredPanelWidth } from "../ui/createPanelWidth"
import { activateWorkbenchTab } from "@/lib/workbenchState"
import type { RightWorkbenchTab, WorkbenchToolTab } from "@/lib/workbenchTabTypes"
import type { WorkbenchTabDrag } from "../workbench/RightWorkbench"
import { reorderVisibleWorkbenchTabIds, visibleWorkbenchTabIds } from "@/lib/workbenchTabs"
import { type SessionFileChangeGroup, collectLiveSessionFileChanges, collectSessionFileChanges, groupSessionFileChanges, sessionFileLocation, mergeSessionFileChanges, orderPersistedFileChanges, summarizeSessionFileChangeGroups } from "@/lib/sessionFileChanges"
import { isPhoneDevice } from "@/lib/browserAvailability"
import { getRuntimeConfig } from "@/runtime/runtimeConfig"
import { importWithLocalPreloadRecovery } from "@/runtime/preloadErrorPolicy"
import { createLazyBrowserSession, LazyBrowserPaneView } from "../workbench/browser/LazyBrowserPaneView"
import {
  browserAddressDraftScope, discardBrowserAddressDraft, discardBrowserAddressDrafts, readBrowserAddressDraft,
  reconcileBrowserAddressDrafts, sameBrowserAddressDraftScope, writeBrowserAddressDraft, type BrowserAddressDraftScope,
} from "../workbench/browser/browserAddressDrafts"
import { createWorkbenchState } from "../workbench/createWorkbenchState"
import { createWorkbenchHistory } from "../workbench/createWorkbenchHistory"
import { getWorkbenchMaxWidth, MIN_WORKBENCH_WIDTH } from "../ui/resizable-layout"
import { createWorkbenchWidth } from "../workbench/createWorkbenchWidth"
import { createWorkbenchBrowserSelection } from "../workbench/createWorkbenchBrowserSelection"
import { createTaskRequests } from "../chat/taskRequests"
import { TaskSource } from "../markdown/taskSource"
import { createSessionTaskDag } from "../workbench/tasks/createSessionTaskDag"
import { finishOnboarding, initialOnboardingStep, Onboarding, type OnboardingStep } from "./Onboarding"
import { Dialog, DialogContent, DialogTitle } from "../ui/dialog"
import { ProjectWorkPane } from "../project-work/ProjectWorkPane"
import { createSubagentFileChanges } from "../workbench/review/createSubagentFileChanges"
import { createHistoryPrefix } from "../workbench/review/createHistoryPrefix"
import type { DiscussionActions, DiscussionRequest } from "./DiscussionActions"
import { forgetDiscussionDraft, type DiscussionDrafts } from "./discussionDraft"

const WorkspacePicker = lazy(() => importWithLocalPreloadRecovery(() => import("./WorkspacePicker")), { export: "WorkspacePicker" })
const ProjectManagerModal = lazy(() => importWithLocalPreloadRecovery(() => import("./ProjectManagerModal")), { export: "ProjectManagerModal" })
const ImagePreviewDialog = lazy(() => importWithLocalPreloadRecovery(() => import("./ImagePreviewDialog")), { export: "ImagePreviewDialog" })
const WorkflowRunsDialog = lazy(() => import("../workbench/workflows/WorkflowRunsDialog"), { export: "WorkflowRunsDialog" })
const WorktreeManager = lazy(() => import("../workspace/WorktreeManager"), { export: "WorktreeManager" })
const MagpieHandoffNotice = lazy(() => import("../settings/MagpieHandoffNotice"), { export: "MagpieHandoffNotice" })
const LedgerPage = lazy(() => import("../ledger/LedgerPage"), { export: "LedgerPage" })
const SettingsPage = lazy(() => import("../settings/SettingsPage"), { export: "SettingsPage" })
const SubagentsPane = lazy(() => import("../workbench/subagents/SubagentsPane"), { export: "SubagentsPane" })
const SupervisorOverview = lazy(() => importWithLocalPreloadRecovery(() => import("../workbench/work/SupervisorOverview")), { export: "SupervisorOverview" })
const ConversationWork = lazy(() => import("../chat/ConversationWork"), { export: "ConversationWork" })
const SessionFeatureStatus = lazy(() => importWithLocalPreloadRecovery(() => import("../chat/status/SessionFeatureStatus")), { export: "SessionFeatureStatus" })
const SessionTaskDag = lazy(() => import("../workbench/tasks/SessionTaskDag"), { export: "SessionTaskDag" })
const SideChatPane = lazy(() => import("../workbench/side-chat/SideChatPane"), { export: "SideChatPane" })
const DiscussionManagementDialog = lazy(() => import("./DiscussionManagementDialog"), { export: "DiscussionManagementDialog" })
const DiscussionDialog = lazy(() => import("./DiscussionDialog"), { export: "DiscussionDialog" })
const DiscussionChannel = lazy(() => import("./DiscussionChannel"), { export: "DiscussionChannel" })
const RightWorkbench = lazy(() => import("../workbench/RightWorkbench"), { export: "RightWorkbench" })
const FilePreview = lazy(() => import("../workbench/preview/FilePreview"), { export: "FilePreview" })
const SessionResults = lazy(() => import("./SessionResults"), { export: "SessionResults" })
const ChatViewport = lazy(() => import("../chat/ChatViewport"), { export: "ChatViewport" })
const Sidebar = lazy(() => import("./Sidebar"), { export: "Sidebar" })
const CompactNavigation = lazy(() => import("./CompactNavigation"), { export: "CompactNavigation" })
const ReviewPane = lazy(() => import("../workbench/ReviewPane"), { export: "ReviewPane" })
const ProjectEditDialog = lazy(() => import("../workspace/project-edit/ProjectEditDialog"), { export: "ProjectEditDialog" })
const CommandPalette = lazy(() => import("./CommandPalette"), { export: "CommandPalette" })
const Inspector = lazy(() => import("../workbench/inspector/Inspector"), { export: "Inspector" })
const HomeDashboard = lazy(() => import("../chat/home/HomeDashboard"), { export: "HomeDashboard" })
const loadPersonalBot = () => importWithLocalPreloadRecovery(() => import("../chat/home/PersonalBot"))
const PersonalBotHome = lazy(loadPersonalBot, { export: "PersonalBotHome" })
const PersonalBotMenu = lazy(loadPersonalBot, { export: "PersonalBotMenu" })


type SectionIntent = { projectId: string; sectionId?: string | null; quick?: TaskChoice }
const MIN_PROJECT_WORK_SPLIT_WIDTH = 880

function isBoundProjectManager(session: ChatItem | undefined, project: ProjectManifest | undefined): boolean {
  return session?.kind === "root" && !session.parentSessionId && project?.status === "active"
    && session.config.projectId === project.id && session.id === project.project_manager_session_id
}

export function SolidApp(props: { ownerAccess: boolean }) {
  const text = createUiText()
  const capabilities = useBambooCapabilities()
  const categoryBrowsing = capabilities.includes("sessions.manual_categories.v1") && capabilities.includes("sessions.project_category_list.v1")
  const quickSupported = categoryBrowsing && capabilities.includes("sessions.create_category.v1")
    && capabilities.includes("projects.session_category_suggestion.v1") && props.ownerAccess
  const messageSearchEnabled = capabilities.includes(SESSION_CONTENT_SEARCH_FEATURE)
  const settingsLeave = createSettingsLeave()
  const settingsHistory = window.top === window && getRuntimeConfig().host.kind !== "bodhi-desktop"
    ? createSettingsHistory(props.ownerAccess, (tab) => {
      // Back has already traversed. Restore this section while the user
      // decides, then perform the requested navigation only on discard.
      if (settingsOpen() && tab !== settingsTab() &&
          settingsLeave.defer(() => tab ? selectSettingsTab(tab) : leaveSettings())) {
        settingsHistory?.select(settingsTab())
        return
      }
      if (tab) {
        setSettingsTab(tab)
        showSettings()
      } else if (settingsOpen()) hideSettings()
    }) : null
  const [settingsOpen, setSettingsOpen] = createSignal(Boolean(settingsHistory?.initial))
  const [magpieStatus, setMagpieStatus] = createSignal<MagpieHandoff>()
  const [settingsTab, setSettingsTab] = createSignal<SettingsTab>(settingsHistory?.initial ?? "general")
  const selectSettingsTab = (tab: SettingsTab) => {
    setSettingsTab(tab)
    settingsHistory?.select(tab)
  }
  const [projectManager, setProjectManager] = createSignal<"unopened" | "open" | "closed">("unopened")
  const projectsOpen = () => projectManager() === "open"
  const newChatDraft = createStoreSelector(appStore, (state) => state.inputStates[""])
  const newChatImages = createMemo(() => newChatDraft()?.attachments)
  const newChatText = createMemo(() => newChatDraft()?.content.trim() ?? "")
  const hasDraftImages = createMemo(() => Boolean(newChatImages()?.length))
  const hasNewChatText = createMemo(() => Boolean(newChatText()))
  const [discussionBindings, setDiscussionBindings] = createSignal<DiscussionBinding[]>([])
  const [discussionId, setDiscussionId] = createSignal<string | null>(null)
  const [discussionSetup, setDiscussionSetup] = createSignal<{ binding?: DiscussionBinding; member?: DiscussionMember } | null>(null)
  const [discussionRequest, setDiscussionRequest] = createSignal<DiscussionRequest | null>(null)
  const [memberRequest, setMemberRequest] = createSignal<string | null>(null)
  const retiredDiscussions = new Set<string>()
  const discussionDrafts: DiscussionDrafts = new Map()
  // POSTs survive room navigation but are cancelled if the entire owner shell is torn down.
  const discussionSendController = new AbortController()
  onSettled(() => () => discussionSendController.abort())
  const activeDiscussion = createMemo(() => discussionBindings().find(binding => binding.group_id === discussionId()))
  const [projectWork, setProjectWork] = createSignal<{
    id: string; opener: HTMLElement | null; executionSession?: WorkExecutionSession; managerSessionId?: string; initialTicketId?: string
  } | null>(null)
  const [projectWorkError, setProjectWorkError] = createSignal<string | null>(null)
  const [projectToEdit, setProjectToEdit] = createSignal<string | null>(null)
  const [workspacePickerNavigation, setWorkspacePickerNavigation] = createSignal<number | null>(null)
  const workspaceOpen = () => workspacePickerNavigation() !== null
  const [worktreeRootRevision, setWorktreeRootRevision] = createSignal(0)
  const [worktreeManager, setWorktreeManager] = createSignal<"unopened" | "open" | "closed">("unopened")
  const [pickedWorkspace, setPickedWorkspace] = createSignal<string | null>(null)
  const [pickedWorktree, setPickedWorktree] = createSignal<{ projectId: string; path: string } | null>(null)
  const [draftEpoch, setDraftEpoch] = createSignal(0)
  const [sidebarOpen, setSidebarOpen] = createSignal(false)
  const [onboardingStep, setOnboardingStep] = createSignal(initialOnboardingStep())
  const [onboardingVisit, setOnboardingVisit] = createSignal(0)
  const guideNeedsFirstMessage = () => onboardingStep() === "composer" || onboardingStep() === "conversation"
  const [composerEditor, setComposerEditor] = createSignal<ComposerDraftEditor | null>(null)
  const composerReady = () => composerEditor() !== null
  const sidebarCollapsed = createStoreSelector(uiLayoutStore, (layout) => layout.sidebar.collapsed)
  const [paletteOpen, setPaletteOpen] = createSignal(false)
  const [workflowSession, setWorkflowSession] = createSignal<{ id: string; runId?: string } | null>(null)
  const [observedRun, setObservedRun] = createSignal<WorkflowRunSnapshot | null>(null)
  const [containerWidth, setContainerWidth] = createSignal(window.innerWidth)
  const sidebarWidth = createStoredPanelWidth("lotus_next_sidebar_w", 288, () => ({ min: 220, max: 420 }))
  const mobileSidebar = () => containerWidth() < 768
  const prefersSidebar = () => !mobileSidebar() && !sidebarCollapsed()
  const projectWorkSpace = () => containerWidth() - (prefersSidebar() ? sidebarWidth.width() + 1 : 0)
  const projectWorkDocked = () => projectWorkSpace() >= MIN_PROJECT_WORK_SPLIT_WIDTH
  const projectWorkWidth = createStoredPanelWidth("lotus_next_project_work_w",
    () => Math.min(720, Math.floor((projectWorkSpace() - 1) / 2)),
    () => ({ min: MIN_WORKBENCH_WIDTH, max: getWorkbenchMaxWidth(containerWidth(), prefersSidebar() ? sidebarWidth.width() : 0) }))
  const projectWorkFull = () => Boolean(projectWork()) && !projectWorkDocked()
  const [ledgerOpen, setLedgerOpen] = createSignal(false)
  const [ledgerPending, setLedgerPending] = createSignal(0)
  const ledgerEnabled = () => props.ownerAccess && capabilities.includes(LEDGER_FEATURE)
  const personalBotEnabled = () => props.ownerAccess && capabilities.includes(PERSONAL_ASSISTANT_FEATURE)
  const showLedger = () => {
    navigationVersion += 1
    setDiscussionId(null)
    setProjectWork(null)
    setSidebarOpen(false)
    setLedgerOpen(true)
  }
  const chatPage = () => !ledgerOpen() && !projectWorkFull() && !activeDiscussion()
  const chatPageVisible = () => !settingsOpen() && chatPage()
  const tabDrag = { current: null as WorkbenchTabDrag | null }
  let paletteReturnFocus = () => null as HTMLElement | null
  let paletteNavigationVersion = 0
  let settingsReturnFocus: () => HTMLElement | null = () => null
  let shell!: HTMLDivElement
  const measureContainerWidth = () => setContainerWidth(shell.getBoundingClientRect().width || window.innerWidth)
  type PinEntry = Pick<ChatItem, "id" | "createdAtExact" | "createdAt" | "pinned">
  const [notice, setNotice] = createSignal<(ToastNotice & { scope?: object; pin?: PinEntry }) | null>(null)
  let noticeId = 0
  const reportNotice = (value: { text: string; error: boolean }) => {
    const id = ++noticeId
    setNotice({ id, message: value.text, kind: value.error ? "error" : "info" })
    return id
  }
  const [newSession, setNewSession] = createSignal<SectionIntent | null>(null)
  const deletion = createSessionDeletion()
  const [sessionToClear, setSessionToClear] = createSignal<ChatItem | null>(null)
  const [link, setLink] = createSignal<{ url: string; sessionId: string | null; navigation: number } | null>(null)
  // Keep the loaded dialog mounted with a null source for its close animation
  // and focus return. Undefined leaves a first load unmounted or dismissed.
  const [image, setImage] = createSignal<string | null>()
  let imageOpener: HTMLElement | null = null
  const openImagePreview = (src: string) => {
    if (!image()) {
      const active = document.activeElement
      imageOpener = active instanceof HTMLElement && active !== document.body ? active : null
    }
    setImage(src)
  }
  const restoreImageFocus = () => {
    const opener = imageOpener
    imageOpener = null
    requestAnimationFrame(() => {
      if (image() || !opener?.isConnected) return
      const active = document.activeElement
      if (active === document.body || active?.closest('[data-slot="responsive-dialog-content"][data-state="closed"]')) {
        opener.focus({ preventScroll: true })
      }
    })
  }
  const [connectionLost, setConnectionLost] = createSignal(false)
  const chat = createChat(undefined, undefined, { pageVisible: chatPageVisible })
  const visibleOnboardingStep = () => {
    if (!chat.booted || !chatPageVisible()) return null
    if (!onboardingVisit() && guideNeedsFirstMessage() && chat.currentSessionId
      && (chat.messages.length || (chat.currentChat?.messageCount ?? 0) > 0)) return null
    return onboardingStep()
  }
  const composerRunning = createMemo(() => chat.currentChat?.isRunning === true
    || (chat.sending && (chat.streaming !== null || chat.liveAnswerCommitted)) || transcriptWorkWait(chat).monitoredCommand)
  // A new session can be selected before its transport arrives. Negotiation
  // alone does not tell us whether Bamboo admitted an Actor or a local chat.
  const actorSessionId = createMemo(() => {
    const session = chat.currentChat
    return session && session.id === chat.currentSessionId && !session.localTextChat ? session.id : null
  })
  const guidanceQueue = createGuidanceQueue(actorSessionId, composerRunning, () => chat.messages)
  const projects = createStoreSelector(appStore, (state) => state.projects)
  const sections = createProjectSections(projects, appStore.getState)
  const availability = createStoreSelector(appStore, (state) => state.agentAvailability)
  const activityUnconfirmed = createStoreSelector(appStore, (state) => state.pendingSessionActivityRefresh !== null)
  const executions = createStoreSelector(appStore, (state) => state.executionBySession)
  const backgroundBash = createStoreSelector(appStore, (state) => state.backgroundBash)
  const theme = createStoreSelector(themeStore, (state) => state)
  const openError = (error: unknown) => reportNotice({ text: getErrorMessage(error), error: true })
  const [generatingTitles, setGeneratingTitles] = createSignal(new Set<string>())
  let sessionHeading!: HTMLHeadingElement
  const animateTitle = createSessionTitleMotion(() => chat.currentChat ?? undefined,
    () => chat.booted && !settingsOpen() && !paletteOpen())
  const regenerateTitle = async (id: string) => {
    if (generatingTitles().has(id)) return
    const connection = feedConnectionIdentity()
    setGeneratingTitles((current) => new Set(current).add(id))
    const pendingNotice = reportNotice({ text: text("session_title_generating"), error: false })
    const showOutcome = (message: string, error = false) => {
      const current = notice()
      if (!current || current.id === pendingNotice) reportNotice({ text: message, error })
    }
    try {
      const result = await agentClient.regenerateSessionTitle(id)
      switch (result.status) {
        case "updated":
          appStore.getState().applyServerTitle(id, result.title, result.title_version,
            connection !== null && connection === feedConnectionIdentity())
          break
        case "unavailable":
          showOutcome(text("session_title_generation_unavailable"), true)
          break
        case "insufficient_context":
          showOutcome(text("session_title_needs_context"))
          break
        case "unchanged":
        case "superseded":
          showOutcome(text("session_title_unchanged"))
          break
        case "accepted":
          showOutcome(text("session_title_generation_requested"))
          break
        case "busy":
          showOutcome(text("session_title_generation_busy"))
          break
      }
    } catch (error) { showOutcome(getErrorMessage(error), true) }
    finally {
      setNotice((current) => current?.id === pendingNotice ? null : current)
      setGeneratingTitles((current) => {
        const next = new Set(current)
        next.delete(id)
        return next
      })
    }
  }
  let navigationVersion = 0
  const openWorkspacePicker = () => setWorkspacePickerNavigation(navigationVersion)
  const currentSession = () => chat.currentSessionId
  const desktopDrafts = createDesktopDrafts(useComposerDraftOrigin(), chat.resolveFirstImage)
  const [imageHandoff, setImageHandoff] = createSignal<ImageDraftHandoff>()
  const reviewingImages = () => !currentSession() && imageHandoff()
  const viewingSession = () => {
    // An open transcript may still be reconciling after the run stops.
    if (settingsOpen() || chat.streamPhase !== null || chat.selectionHistoryPending) return null
    const current = chat.currentChat
    const history = current?.config.syncCursor
    return current && history && history.messageCount >= (current.messageCount ?? 0) ? current.id : null
  }
  const openLink = (url: string) => setLink({ url, sessionId: currentSession(), navigation: navigationVersion })
  // Only the header fades. Virtual rows, scroll anchors and the editor stay put.
  createEffect(currentSession, (id, previous) => {
    if (id && id !== previous && chatPageVisible() && sessionHeading) {
      return revealPanel(sessionHeading.closest("header"), "fade")
    }
  })
  createEffect(currentSession, (id) => {
    if (workflowSession()?.id !== id) setWorkflowSession(null)
    if (observedRun()?.session_id !== id) setObservedRun(null)
    if (link()?.sessionId !== id) setLink(null)
  })
  const selectedWorktreePath = () => {
    const worktree = pickedWorktree()
    return !currentSession() && worktree?.projectId === newSession()?.projectId ? worktree?.path ?? null : null
  }
  const draftProject = () => {
    const id = newSession()?.projectId
    return id ? projects()[id] : undefined
  }
  const displayWorkspace = () => reviewingImages() ? imageHandoff()?.workspace?.path ?? null : chat.currentChat?.config?.workspacePath ?? selectedWorktreePath()
    ?? (!currentSession() ? draftProject()?.project_path ?? pickedWorkspace() : null)
  const remotePlacement = () => {
    const session = chat.currentChat
    const placement = session?.id === currentSession() ? session?.placement : null
    return placement?.host && placement.kind !== "local" ? placement : null
  }
  const runTimeline = createRunInteractionTimeline({ chat, workspace: displayWorkspace })
  const workbenchApproval = createMemo(() => chat.currentChat?.id === currentSession()
    ? childApprovalEntry(chat, text) : undefined)
  const readingAnchors = new Map<string, HistoryReadingAnchor>()
  const sessionView = createMemo(() => ({ id: currentSession() }), {
    equals: (previous, next) => previous?.id === next.id,
  })
  const [environmentHandoff, setEnvironmentHandoff] = createSignal<ReturnType<typeof sessionView>>()
  const [followRequest, setFollowRequest] = createSignal<{ view: ReturnType<typeof sessionView> } | null>(null)
  let modelFailureScope: ReturnType<typeof sessionView> | null = null
  const currentNotice = () => {
    const value = notice()
    return value?.scope && (value.scope !== sessionView() || value.action && !chatPageVisible()) ? null : value
  }
  const recoveryNotice = () => {
    const value = currentNotice()
    return value?.action && !value.pin ? value : null
  }
  // A later account event or index refresh can settle an ambiguous pin after the GET failed.
  createEffect(() => {
    const pin = notice()?.pin
    if (!pin) return false
    const current = chat.chats.find(item => item.id === pin.id)
    return !current || (current.createdAtExact ?? current.createdAt) !== (pin.createdAtExact ?? pin.createdAt)
      || Boolean(current.pinned) !== Boolean(pin.pinned)
  }, settled => { if (settled) setNotice(current => current?.pin ? null : current) })
  const showPinCheck = ({ id: sessionId, createdAt, createdAtExact, pinned }: PinEntry) => {
    const entry = { id: sessionId, createdAt, createdAtExact, pinned }
    const id = ++noticeId
    const [checking, setChecking] = createSignal(false)
    setNotice({
      id, kind: "info", pin: entry, message: text("sidebar_session_pin_unknown"),
      action: {
        label: () => text("check_again_a925d402"), disabled: checking,
        onClick: async () => {
          if (checking() || notice()?.id !== id) return
          setChecking(true)
          const refreshed = await appStore.getState().refreshSessionPin(entry)
          setChecking(false)
          if (refreshed && notice()?.id === id) setNotice(null)
        },
      },
    })
  }
  const dismissNotice = () => setNotice(null)
  const restoreNoticeFocus = () => { if (!settingsOpen()) focusComposer() }
  const reportMessageNotice = (value: MessageNotice) => {
    const scope = sessionView()
    if (value.ifVacant && (currentNotice() || modelFailureScope === scope)) return
    setNotice({ id: ++noticeId, message: value.text, kind: value.error ? "error" : "info", details: value.details, action: value.action, scope })
  }
  const projectDream = createProjectDream(() => {
    const visit = sessionView()
    const session = chat.currentChat
    const projectId = session?.config.projectId
    if (!session || session.id !== visit.id || !projectId?.trim()) return null
    return { backend: getBackendStorageScope(), visit, sessionId: session.id, projectId }
  }, (outcome) => {
    if (outcome.kind === "failed") {
      reportMessageNotice({ text: text("project_dream_failed"), error: true, details: outcome.details })
    } else {
      reportMessageNotice({
        text: text(outcome.kind === "updated" ? "project_dream_updated" : "project_dream_unchanged"),
        error: false,
      })
    }
  })
  const [forking, setForking] = createSignal<ReturnType<typeof sessionView> | null>(null)
  const [homeActions, setHomeActions] = createSignal<HomeActions>()
  const showHome = () => !currentSession() && !chat.sending && !chat.pendingUserText
    && chat.pendingUserImages.length === 0 && chat.pendingUserMessages.length === 0
  const providerSettings = createStoreSelector(providerStore, (state) => state.providerSnapshot)
  const verification = createModelVerification()
  onSettled(verification.observe)
  const needsModelSetup = () => {
    const snapshot = providerSettings()
    return props.ownerAccess && chat.booted && snapshot && !snapshot.defaults?.chat
      && !snapshot.instances.some((instance) => instance.enabled && typeof instance.config.model === "string" && instance.config.model.trim())
  }
  // Only owners can open the provider editor and resolve their setup attempt.
  const needsFirstModel = () => needsModelSetup() || (props.ownerAccess && verification.pending())
  let openedForModelSetup = false
  const focusComposer = () => document.getElementById("lotus-message-input")?.focus()
  const rootAuthority = createRootModeAuthority(currentSession, () => chat.currentChat?.kind)
  const supervisorWorkEnabled = () => Boolean(chat.currentChat && isDefaultSupervisor(chat.currentChat))
  const displayTitle = (session?: ChatItem | null) => sessionDisplayTitle(session, text("personal_bot_title"))
  const chatTitle = () => displayTitle(chat.currentChat) || text("new_session_c57c30bc")
  const managerWorkProjectId = createMemo(() => {
    const session = chat.currentChat
    if (!props.ownerAccess || !session || session.id !== currentSession() || isDefaultSupervisor(session)) return null
    const projectId = session.config.projectId
    return projectId && isBoundProjectManager(session, projects()[projectId]) ? projectId : null
  })
  createEffect(
    () => ({ scope: projectWork(), projectId: managerWorkProjectId(), sessionId: currentSession() }),
    ({ scope, projectId, sessionId }) => {
      if (scope?.managerSessionId && (scope.managerSessionId !== sessionId || scope.id !== projectId)) setProjectWork(null)
    },
  )
  const supervisorApprovals = createSupervisorApprovals({
    active: () => chat.booted && supervisorWorkEnabled() && !settingsOpen(), anchor: () => chat.messages.at(-1)?.id ?? null,
  })
  // Summary flags also represent ordinary questions. Only project a live owner
  // permission already verified by the conversation or Supervisor, never its payload.
  const sidebarApprovals = createMemo(() => {
    const births = new Map<string, string>()
    if (!props.ownerAccess || mobileSidebar() || activityUnconfirmed() || !chatPageVisible()) return births
    for (const entry of supervisorApprovals.entries()) {
      if (entry.kind === "card" && !entry.receipt && !entry.stale && !entry.failed && !entry.submitting) {
        births.set(entry.card.sessionId, entry.card.createdAt)
      }
    }
    const session = chat.currentChat
    const question = chat.pendingQuestion
    if (session?.createdAtExact && session.id === currentSession() && question?.interaction_kind === "permission"
      && question.permission_request.session_id === session.id && !chat.executionCompatibility.blocked
      && !chat.questionLoading && !chat.questionSubmitting && !chat.questionUnavailable && !chat.questionError) {
      births.set(session.id, session.createdAtExact)
    }
    return births
  })
  const workAuthorityKey = () => {
    const authority = rootAuthority.authority
    return authority ? JSON.stringify([authority.birthToken, authority.epoch, authority.enabled]) : ""
  }
  const ingress = createTicketIngress(currentSession, () => rootAuthority.unsafe || chat.executionCompatibility.blocked, {
    owner: () => {
      const session = chat.currentChat
      if (!props.ownerAccess || !session || session.id !== currentSession()) return
      return JSON.stringify([getBackendStorageScope(), session.id, session.createdAtExact ?? session.createdAt,
        appStore.getState().getSessionNavigationRevision([session.id])])
    },
    messages: () => chat.messages,
    draft: createStoreSelector(appStore, state => state.inputStates[state.currentSessionId ?? ""]),
  })
  const ticketSession = createMemo(() => {
    const id = currentSession()
    if (!id || !props.ownerAccess) return null
    return needsTicketScope(id, capabilities.includes("tickets.default_supervisor_ingress.v1"), () => ingress.pending) ? id : null
  })
  const ticketWork = createLazyChatTicketWork({
    sessionId: ticketSession,
    ownerAccess: () => props.ownerAccess,
    authorityKey: workAuthorityKey,
    authorityBlocked: () => rootAuthority.unsafe,
    deferRead: () => rootAuthority.loading && !rootAuthority.authority && !rootAuthority.unsafe,
  })
  const tickets = () => ticketWork.current()?.controller
  const ticketScope = () => tickets()?.state?.current.scope
  const semanticIngress = () => ingress.pending ||
    (ticketScope()?.capabilities?.semantic_messages_v1 === true && ticketScope()?.mutation_enabled === true &&
      ticketScope()?.binding.supervisor_session_id === currentSession())
  const composerUsesSemanticIngress = () => !ticketWork.negotiated() || semanticIngress()
  const [workReference, setWorkReference] = createSignal<{ scope: ReturnType<typeof sessionView>; request: PendingRequest } | null>(null)
  const ticketReference = () => {
    const replay = ingress.pending ? ingress.references : null
    const accepted = workReference()
    const reference = replay?.in_reply_to
      ? { id: replay.in_reply_to, work_id: replay.thread_id ?? replay.in_reply_to }
      : accepted?.scope === sessionView() ? accepted.request : null
    if (!reference) return null
    const title = tickets()?.state?.works[reference.work_id]?.ticket.contract.title ?? text("supervisor_work_tab")
    return { id: reference.id, work_id: reference.work_id, title }
  }
  const [followups, setFollowups] = createSignal<FollowupLauncher>()
  const followupOwner = createMemo(() => {
    if (!props.ownerAccess || !chat.booted || !capabilities.includes("supervisor.personal_followups.v1")) return
    const session = supervisorWorkEnabled() ? chat.currentChat : chat.chats.find(isDefaultSupervisor)
    return session?.createdAtExact || session?.createdAt || session?.id
  })
  const projectGoals = createGoalLauncher(() => {
    if (!props.ownerAccess || !chat.booted || !capabilities.includes("projects.manager_goals.v1")
      || settingsOpen() || ledgerOpen() || activeDiscussion()) return
    const projectId = projectWork()?.id ?? managerWorkProjectId()
    if (projectId) return projectId
    if (supervisorWorkEnabled() && currentSession() === DEFAULT_SUPERVISOR_SESSION_ID) return null
  }, sessionView, projects, (id, initialTicketId, opener) => {
    if (id === managerWorkProjectId()) openManagerProjectWork(opener, initialTicketId)
    else openProjectWork(id, { initialTicketId, opener })
  })
  const personalBot = createMemo<PersonalBotActions | undefined>(() => {
    const visit = sessionView()
    if (!chatPageVisible() || !supervisorWorkEnabled() || visit.id !== DEFAULT_SUPERVISOR_SESSION_ID) return
    const launcher = followupOwner() ? followups() : undefined
    const reports = projectGoals.reports()
    if (!personalBotEnabled()) return launcher || reports ? { blocked: null, followups: launcher, reports } : undefined
    const editor = composerEditor()
    const busy = !editor || composerRunning() || chat.sending || chat.submissionPending || chat.selectionHistoryPending
      || !!chat.pendingQuestion || !!chat.pendingApproval || ingress.pending || chat.executionCompatibility.blocked
      || guidanceQueue.busy || guidanceQueue.hasUnconfirmed
    return {
      blocked: busy ? "busy" : editor.hasDraft || ticketReference() ? "draft" : null,
      followups: launcher,
      reports,
      onLedger: ledgerEnabled() ? showLedger : undefined,
      onDraft: content => {
        if (!editor || composerEditor() !== editor || sessionView() !== visit || personalBot()?.blocked !== null) return false
        return editor.insertIfEmpty(DEFAULT_SUPERVISOR_SESSION_ID, content)
      },
    }
  })
  const workbench = createWorkbenchState(currentSession)
  const workbenchState = workbench.state
  const supportsSideChat = createExternalSnapshot(onBackendFeatures, () => backendSupports(SIDE_CHAT_FEATURE))
  const supportsDiscussionGuests = createExternalSnapshot(onBackendFeatures, () => backendSupports(DISCUSSION_GUESTS_FEATURE))
  const supportsMultipleDiscussionMentions = createExternalSnapshot(onBackendFeatures, () => backendSupports(DISCUSSION_MULTI_MENTIONS_FEATURE))
  const supportsDiscussionParticipation = createExternalSnapshot(onBackendFeatures, () => backendSupports(DISCUSSION_PARTICIPATION_FEATURE))
  const backendSupportsDiscussions = createExternalSnapshot(onBackendFeatures, () => backendSupports(DISCUSSIONS_FEATURE))
  const supportsManagement = createExternalSnapshot(onBackendFeatures, () => backendSupports(DISCUSSION_MANAGEMENT_FEATURE))
  const supportsDiscussions = () => props.ownerAccess && backendSupportsDiscussions()
  const backendSupportsDiscussionActivity = createExternalSnapshot(onBackendFeatures, () => backendSupports(DISCUSSION_ACTIVITY_FEATURE))
  const tracksDiscussionRead = () => supportsDiscussions() && backendSupportsDiscussionActivity()
  const discussionUnread = createDiscussionUnread(() => tracksDiscussionRead() ? getBackendStorageScope() : null,
    () => availability() !== false)
  const sidebarDiscussions = createMemo(() => recentDiscussions(
    discussionBindings(), binding => discussionUnread.status(binding)?.activity,
  ), { equals: (a, b) => a.length === b.length && a.every((room, index) => room === b[index]) })
  const discussionVisible = () => !settingsOpen() && !projectWorkFull() && !sidebarOpen()
    && !paletteOpen() && !projectsOpen() && !projectToEdit() && !discussionSetup() && !discussionRequest()
    && !workspaceOpen() && worktreeManager() !== "open" && !deletion.confirmation() && !link() && !image()
    && !(workflowSession() && workflowSession()?.id === currentSession())
  createEffect(supportsDiscussions, (supported) => {
    if (!supported) {
      setDiscussionBindings([])
      setDiscussionId(null)
      setDiscussionSetup(null)
      setDiscussionRequest(null)
      setMemberRequest(null)
      retiredDiscussions.clear()
      return
    }
    const controller = new AbortController()
    void discussionsService.list(controller.signal).then(bindings => {
      if (!controller.signal.aborted) setDiscussionBindings(previous => mergeDiscussionList(previous, bindings, retiredDiscussions))
    }).catch(error => { if (!controller.signal.aborted) openError(error) })
    return () => controller.abort()
  })
  const supportsWorkSessionBinding = createExternalSnapshot(onBackendFeatures, () => backendSupports(WORK_SESSION_BINDING_FEATURE))
  const workExecutionSession = (): WorkExecutionSession | undefined => {
    const session = chat.currentChat
    const projectId = session?.config.projectId
    const project = projectId ? projects()[projectId] : undefined
    if (!props.ownerAccess || !supportsWorkSessionBinding() || !session || session.kind !== "root"
      || session.id !== currentSession() || isDefaultSupervisor(session) || !session.createdAtExact
      || !projectId || project?.status !== "active" || project.project_manager_session_id === session.id
      || session.isRunning || chat.sending) return undefined
    return { id: session.id, title: session.title, createdAt: session.createdAtExact, projectId }
  }
  const sideLifetime = createDraftLifetime(currentSession, () => rootAuthority.authority?.birthToken)
  const sideChatScope = createMemo(() => {
    const session = chat.currentChat
    const key = workbench.key()
    if (!key || !supportsSideChat() || supervisorWorkEnabled() || session?.kind !== "root" ||
      session.parentSessionId || session.id !== currentSession()) return null
    return { sourceId: session.id, key, lifetime: sideLifetime() }
  }, {
    equals: (before, after) => before === after || Boolean(before && after && before.sourceId === after.sourceId &&
      before.key === after.key && before.lifetime === after.lifetime),
  })
  type SideChatScope = NonNullable<ReturnType<typeof sideChatScope>>
  const [sideActivity, setSideActivity] = createSignal<{ scope: SideChatScope; status: SideChatTurn["status"] }>()
  const [sideChatIntent, setSideChatIntent] = createSignal<(PendingSideChatIntent & { scope: SideChatScope }) | null>(null)
  const [sideChatFocus, setSideChatFocus] = createSignal<{ token: number; scope: SideChatScope } | null>(null)
  const [historyReveal, setHistoryReveal] = createSignal<HistoryRevealRequest & (
    { source: "side-chat"; scope: SideChatScope } | { source: "search"; visit: ReturnType<typeof sessionView> }
  )>()
  const currentHistoryReveal = () => {
    const request = historyReveal()
    if (!request || !chatPageVisible() || (mobileSidebar() && sidebarOpen())) return undefined
    const current = request.source === "search" ? request.visit === sessionView() : request.scope === sideChatScope()
    return current ? request : undefined
  }
  let historyRevealToken = 0
  let sideChatToken = 0
  let sideChatFocusToken = 0
  const visibleWorkbenchTools = () => workbenchState().tools.filter((tab) =>
    (tab !== "side-chat" || sideChatScope() !== null) && (tab !== "work" || supervisorWorkEnabled()),
  )
  // A preview belongs to one visit. Leave the persisted tabs and their drafts intact.
  const [preview, setPreview] = createSignal<{ visit: ReturnType<typeof sessionView>; request: PreviewRequest }>()
  const currentPreview = () => {
    const value = preview()
    const session = chat.currentChat
    if (!value || value.visit !== sessionView() || !session || session.id !== value.request.session ||
        session.createdAtExact !== value.request.birth || session.config.workspacePath !== value.request.workspace ||
        session.config.projectId !== value.request.project) return undefined
    return value.request
  }
  createEffect(currentPreview, current => { if (!current) setPreview(undefined) })
  const closePreview = () => setPreview(undefined)
  const showFile = (visit: ReturnType<typeof sessionView>, path: string) => {
    const session = chat.currentChat
    if (visit !== sessionView() || !session || session.id !== visit.id) return
    setFocusVisit(undefined)
    setEnvironmentHandoff(undefined)
    setPreview({ visit, request: {
      session: session.id, birth: session.createdAtExact, path, workspace: session.config.workspacePath,
      project: session.config.projectId, supported: props.ownerAccess && capabilities.includes("sessions.file_preview.v1"),
    } })
  }
  const renderPreview = () => <Show when={currentPreview()} keyed>{request =>
    <FilePreview request={request} close={closePreview} />
  }</Show>
  const visibleWorkbenchTab = () => {
    if (currentPreview()) return null
    const tab = workbenchState().tab
    if (tab === "browser") return browserEnabled() ? tab : null
    return tab && visibleWorkbenchTools().includes(tab) ? tab : null
  }
  const failedWorkbench = () => {
    const visit = workbench.capture()
    onSettled(() => {
      if (!visit.isCurrent()) return
      closePreview()
      // Side Chat normally stays mounted even when collapsed. Unmount it too,
      // without discarding its separately stored draft or other sessions' tabs.
      visit.update(state => ({
        ...state, open: false,
        tab: state.tab === "side-chat" ? null : state.tab,
        tools: state.tools.filter(tool => tool !== "side-chat"),
      }))
      reportMessageNotice({ text: text("workbench_closed_after_error"), error: true })
    })
    return <aside id="right-workbench" hidden />
  }
  const environmentFromWorkbench = () => environmentHandoff() === sessionView() && workbenchState().open
  const [focusVisit, setFocusVisit] = createSignal<{ session: ReturnType<typeof sessionView>; fromMenu: boolean }>()
  const focused = () => focusVisit()?.session === sessionView() && !activeDiscussion() && !projectWork()
  const toggleFocus = () => {
    const visit = sessionView()
    const entering = !focused()
    const origin = focusVisit()
    setFocusVisit(entering ? { session: visit, fromMenu: false } : undefined)
    requestAnimationFrame(() => {
      if (visit !== sessionView() || !chatPageVisible() || entering !== focused()) return
      // The wider reading layout may still show the toolbar button for a
      // frame after exit. A menu launch always returns to the stable heading.
      const target = entering ? shell.querySelector<HTMLElement>("[data-exit-focus]")
        : origin?.fromMenu ? sessionHeading : shell.querySelector<HTMLElement>("[data-enter-focus]")
      ;(target ?? sessionHeading).focus({ preventScroll: true })
    })
  }
  const workbenchAvailable = () => !ledgerOpen() && !activeDiscussion() && !projectWork() && !environmentFromWorkbench() && !focused()
  const paneOpen = () => workbenchState().open || !!currentPreview()
  const workbenchVisible = () => workbenchAvailable() && paneOpen()
  const setPaneOpen = (open: boolean) => {
    if (!open && currentPreview()) { closePreview(); return }
    workbench.capture().setField("open", open)
  }
  // Estimate the normal 55:45 split before hiding anything. Feeding measured pane
  // widths back into this choice would make it oscillate near the breakpoint.
  const shareVisit = createMemo(() => {
    if (mobileSidebar() || !workbenchVisible() || getWorkbenchMaxWidth(containerWidth(), 0) < MIN_WORKBENCH_WIDTH) return null
    const tab = visibleWorkbenchTab()
    return (tab === "task-dag" || tab === "review") && (containerWidth() - sidebarWidth.width() - 2) * 0.55 < 600
      ? sessionView() : null
  })
  const [navigationOverride, setNavigationOverride] = createSignal(false)
  createEffect(shareVisit, () => { setNavigationOverride(false) })
  // Use the preferred width even when the sidebar is temporarily hidden.
  // End the split when this visit or the constrained layout ends.
  const splitCandidate = createMemo(() => {
    if (!workbenchVisible() || mobileSidebar() || sidebarCollapsed()) return null
    const width = containerWidth()
    return getWorkbenchMaxWidth(width, sidebarWidth.width()) < MIN_WORKBENCH_WIDTH &&
      getWorkbenchMaxWidth(width, 0) >= MIN_WORKBENCH_WIDTH ? sessionView() : null
  })
  const [splitVisit, setSplitVisit] = createSignal<ReturnType<typeof sessionView> | null>(null)
  createEffect(splitCandidate, candidate => { if (!candidate) setSplitVisit(null) })
  const yielding = () => (!!shareVisit() && !navigationOverride()) || (!!splitVisit() && splitVisit() === splitCandidate())
  const sidebarHidden = () => sidebarCollapsed() || focused() || yielding()
  const desktopSidebar = () => !mobileSidebar() && !sidebarHidden()
  let chatLauncher: HTMLButtonElement | undefined
  let discussionLauncher: HTMLButtonElement | undefined
  let ledgerLauncher: HTMLButtonElement | undefined
  const sidebarLauncher = () => ledgerOpen() ? ledgerLauncher : activeDiscussion() ? discussionLauncher : chatLauncher
  let projectManagerLauncher: HTMLButtonElement | undefined
  const openProjects = (opener: HTMLButtonElement) => {
    projectManagerLauncher = opener
    setProjectManager("open")
  }
  const restoreProjectManagerFocus = (startedChat: boolean) => {
    requestAnimationFrame(() => {
      if (projectsOpen() || settingsOpen()) return
      if (startedChat) {
        focusComposer()
        return
      }
      const opener = !desktopSidebar() && projectManagerLauncher?.closest('[data-slot="sidebar"]')
        ? sidebarLauncher() : projectManagerLauncher
      restoreCommandFocus(opener?.isConnected ? opener : document.getElementById("lotus-message-input"))
    })
  }
  const dialogPlaceholder = (failed: boolean, title: "manage_projects_302f96cf" | "image_preview_viewport" | "select_working_directory_18240aa3", dismiss: () => void) => (
    <Dialog open onOpenChange={(open) => { if (!open) dismiss() }}>
      <DialogContent closeLabel={text("close_3fd47edc")} onCloseAutoFocus={(event: Event) => event.preventDefault()}>
        <DialogTitle>{text(title)}</DialogTitle>
        {failed
          ? <p role="alert">{text("could_not_load_content_1df3cf32", { v0: text(title) })}</p>
          : <p role="status">{text("loading_4927a53b")}</p>}
      </DialogContent>
    </Dialog>
  )
  const workspacePlaceholder = (failed: boolean) => dialogPlaceholder(failed, "select_working_directory_18240aa3", () => {
    const version = workspacePickerNavigation()
    setWorkspacePickerNavigation(null)
    requestAnimationFrame(() => {
      if (!workspaceOpen() && navigationVersion === version) restoreCommandFocus(document.getElementById("lotus-message-input"))
    })
  })
  const projectManagerPlaceholder = (failed: boolean) => dialogPlaceholder(failed, "manage_projects_302f96cf", () => {
    setProjectManager("unopened")
    restoreProjectManagerFocus(false)
  })
  const imagePreviewPlaceholder = (failed: boolean) => dialogPlaceholder(failed, "image_preview_viewport", () => {
    setImage(undefined)
    restoreImageFocus()
  })
  const openSidebar = () => {
    setFocusVisit(undefined)
    if (mobileSidebar()) { setSidebarOpen(true); return }
    if (yielding()) {
      if (getWorkbenchMaxWidth(containerWidth(), sidebarWidth.width()) >= MIN_WORKBENCH_WIDTH) setNavigationOverride(true)
      else workbench.capture().setField("open", false)
    }
    if (sidebarCollapsed()) uiLayoutStore.getState().setSidebarCollapsed(false)
  }
  const dismissSidebar = () => {
    if (mobileSidebar() && sidebarOpen()) {
      sidebarLauncher()?.focus({ preventScroll: true })
    }
    setSidebarOpen(false)
  }
  const showOnboardingStep = (step: OnboardingStep) => {
    setOnboardingStep(step)
    requestAnimationFrame(() => shell.querySelector<HTMLElement>("#first-conversation-guide-title")?.focus({ preventScroll: true }))
  }
  const focusSessionNavigation = (target: "sidebar-navigation" | "sidebar-new-session") => {
    openSidebar()
    // Sidebar owns initial drawer focus and preserves controls already focused
    // inside it. Only desktop navigation and explicit shortcuts need a target.
    if (target === "sidebar-navigation" && mobileSidebar()) return
    requestAnimationFrame(() => {
      const canFocus = target === "sidebar-navigation" ? !settingsOpen() && !projectWorkFull() : chatPageVisible()
      if (canFocus && (desktopSidebar() || sidebarOpen())) {
        document.getElementById(target)?.focus({ preventScroll: true })
      }
    })
  }
  const dismissOnboarding = () => {
    finishOnboarding()
    setOnboardingStep(null)
  }
  let workbenchLauncher: HTMLButtonElement | undefined
  const compactHeader = () => environment.layoutWidth() < 512
  const wideHeader = () => environment.layoutWidth() >= 820
  const headerWorkspace = () => environment.layoutWidth() >= 640 ? displayWorkspace() : null
  const agentsInMenu = () => compactHeader() || agentCount() > 0 || taskList().length > 0
  const prepareSubagentNavigation = () => {
    closePreview()
    setFocusVisit(undefined)
    setEnvironmentHandoff(undefined)
    setProjectWork(null)
    browserSelectionVersion += 1
  }
  const openSubagentTree = () => {
    prepareSubagentNavigation()
    workbench.capture().update((state) => ({
      ...activateWorkbenchTab(state, "subagents"), subagents: { ...state.subagents, view: "tree" },
    }))
  }
  const openHeaderWorkbench = (event: MouseEvent, open: () => void) => {
    // Docking can move the clicked action into More as the chat pane narrows.
    if (event.detail === 0 && document.activeElement === event.currentTarget) {
      workbenchLauncher?.focus({ preventScroll: true })
      // The keyboard event can arrive before ResizeObserver delivers the new width.
      measureContainerWidth()
    }
    open()
  }
  const railWidth = () => sidebarCollapsed() && !focused() && !projectWork() && !activeDiscussion() && containerWidth() >= 1100 ? 56 : 0
  const panelWidth = () => containerWidth() - railWidth()
  const workbenchWidth = createWorkbenchWidth(panelWidth, () => desktopSidebar() ? sidebarWidth.width() : 0,
    () => workbenchState().dockWidth, (width) => workbench.capture().setField("dockWidth", width))
  // Session metadata can refresh frequently. Only a change of identity should reset the map.
  const dagSession = createMemo(() => {
    const session = chat.currentChat
    return !settingsOpen() && session && session.id === actorSessionId() && session.kind !== "child" && !session.parentSessionId
      ? session.id : null
  })
  const taskRequests = createTaskRequests(chat, dagSession, sessionView, () =>
    props.ownerAccess && chatPageVisible() && !supervisorWorkEnabled() && !managerWorkProjectId() &&
    !composerUsesSemanticIngress() && !ticketScope() && !rootAuthority.unsafe && !composerRunning() &&
    !guidanceQueue.busy && !guidanceQueue.hasUnconfirmed && !activityUnconfirmed(),
    status => reportMessageNotice({ text: text(`task_request_${status}`), error: false, ifVacant: true }))
  const taskReview = createTaskPermissionReview({ chat, workspace: displayWorkspace }, dagSession)
  const taskList = createSessionTaskDag(dagSession, () => chat.currentChat?.isRunning === true || (chat.sending && chat.streaming !== null))
  const taskSelections = new Map<string, { id: string; related: boolean }>()
  const [taskRequest, setTaskRequest] = createSignal<{ visit: ReturnType<typeof sessionView>; id: string | null }>()
  createEffect(() => workbenchVisible() && visibleWorkbenchTab() === "task-dag" ? sessionView() : null, visit => {
    setTaskRequest(request => request?.visit === visit ? request : undefined)
  })
  // Only persist the docked layout. Maximize belongs to this visit and tool.
  const expansionScope = () => {
    if (!workbenchVisible() || settingsOpen() || containerWidth() < 768) return null
    const tab = visibleWorkbenchTab()
    if (!tab || (tab === "task-dag" && !dagSession())) return null
    return JSON.stringify([workbench.key(), tab])
  }
  const [expandedScope, setExpandedScope] = createSignal<string | null>(null)
  const expanded = () => expandedScope() !== null && expandedScope() === expansionScope()
  const toggleExpanded = () => setExpandedScope(expanded() ? null : expansionScope())
  createEffect(expansionScope, (scope) => {
    if (scope !== expandedScope()) setExpandedScope(null)
  })
  const docked = () => workbenchVisible() && !expanded() && workbenchWidth.canDock()
  if (getRuntimeConfig().host.kind !== "bodhi-desktop") {
    createWorkbenchHistory(
      () => ({
        ready: chat.booted && !settingsOpen() && !settingsHistory?.active(),
        scope: workbenchAvailable() && !workbenchWidth.canDock() ? workbench.key() : null,
        open: paneOpen(),
      }),
      setPaneOpen,
    )
  }
  const browserEnabled = () => containerWidth() >= 768 && !isPhoneDevice()
  const [browserEntry, setBrowserEntry] = createSignal({
    scope: null as string | null, addressScope: null as BrowserAddressDraftScope | null,
    open: false, draft: "", resumeUntouched: false,
  })
  type BrowserLink = { sessionId: string; scope: string | null; navigation: number; url: string }
  const [browserLink, setBrowserLink] = createSignal<BrowserLink | null>(null)
  const [browserStarted, setBrowserStarted] = createSignal<string | null>(null)
  let linkAttempt: BrowserLink | null = null
  const localBrowserEntryOpen = () => browserEntry().scope === workbench.key() && browserEntry().open
  const browserRuntime = createLazyBrowserSession(currentSession, () => browserEnabled() && workbenchVisible() && !settingsOpen() &&
    (workbenchState().tab === "browser" || workbenchState().browserPresent || localBrowserEntryOpen() ||
      Boolean(currentSession() && browserStarted() === workbench.key())))
  createEffect(() => browserEnabled() && workbenchVisible() && !settingsOpen() && workbenchState().tab === "browser" ? workbench.key() : null,
    (scope) => { if (scope) setBrowserStarted(scope) })
  const browser = browserRuntime.browser
  const browserState = () => {
    const session = browser()
    return session && session.readySessionId === currentSession() ? session.state : null
  }
  const addressScope = createMemo(() => browserAddressDraftScope(workbench.key(), browserState()), {
    equals: sameBrowserAddressDraftScope,
  })
  const currentBrowserEntry = createMemo(() => {
    const scope = workbench.key()
    const authority = addressScope()
    const entry = browserEntry()
    if (entry.scope === scope && sameBrowserAddressDraftScope(entry.addressScope, authority)) return entry
    const draft = readBrowserAddressDraft(authority, "entry")
    if (draft !== undefined) return { scope, addressScope: authority, open: true, draft, resumeUntouched: false }
    if (entry.scope === scope && entry.open && entry.resumeUntouched && !entry.addressScope) {
      return { ...entry, addressScope: authority }
    }
    return { scope, addressScope: authority, open: false, draft: "", resumeUntouched: false }
  })
  const browserEntryOpen = () => currentBrowserEntry().open
  const resetBrowserEntry = (open: boolean, resumeUntouched = false) => {
    const scope = workbench.key()
    const authority = addressScope()
    if (!open) discardBrowserAddressDraft(authority, "entry")
    const draft = open ? readBrowserAddressDraft(authority, "entry") ?? "" : ""
    setBrowserEntry({ scope, addressScope: authority, open, draft, resumeUntouched: resumeUntouched && !draft })
  }
  const editBrowserEntry = (draft: string) => {
    const scope = workbench.key()
    const authority = addressScope()
    writeBrowserAddressDraft(authority, "entry", draft)
    setBrowserEntry({ scope, addressScope: authority, open: true, draft, resumeUntouched: false })
  }
  const browserTabIds = createMemo(() => browserState()?.tabs?.map((tab) => tab.tab_id), {
    equals: (before, after) => before?.length === after?.length && (!before || before.every((id, index) => id === after?.[index])),
  })
  createEffect(() => ({ scope: addressScope(), tabIds: browserTabIds() }), ({ scope, tabIds }) => {
    if (scope) reconcileBrowserAddressDrafts(scope, tabIds)
  })
  createEffect(() => browser()?.closedSessionId, (closedSession) => {
    const scope = workbench.key()
    if (!scope || !closedSession || closedSession !== currentSession()) return
    discardBrowserAddressDrafts(scope)
    const entry = browserEntry()
    // The first read can find a closed browser while an explicit open is pending.
    if (entry.scope === scope && (entry.addressScope || entry.draft)) resetBrowserEntry(false)
  })
  const ownsBrowserLink = (intent: BrowserLink) => browserEnabled() && intent.scope === workbench.key()
    && intent.sessionId === currentSession() && appStore.getState().currentSessionId === intent.sessionId
    && intent.navigation === navigationVersion && browserLink() === intent
  createEffect(
    () => ({ intent: browserLink(), state: browserState(), busy: browser()?.busy || browser()?.loading || browser()?.entryOpening,
      scope: workbench.key(), session: currentSession(), enabled: browserEnabled() }),
    ({ intent, state, busy }) => {
      if (!intent) return
      if (!ownsBrowserLink(intent)) { setBrowserLink(null); return }
      const session = browser()
      if (!session || !state || busy || linkAttempt === intent) return
      if (state.pending_dialog || session.hasPendingDialog()) {
        if (browserEntryOpen()) resetBrowserEntry(false)
        return
      }
      linkAttempt = intent
      void session.openUrlInNewTab(intent.url).then((opened) => {
        if (linkAttempt === intent) linkAttempt = null
        if (!ownsBrowserLink(intent)) return
        if (opened) {
          setBrowserLink(null)
          resetBrowserEntry(false)
        } else if (!session.hasPendingDialog()) setBrowserLink(null)
      })
    },
  )
  createEffect(
    () => ({ entry: currentBrowserEntry(), state: browserState(), scope: workbench.key(), intent: browserLink() }),
    ({ entry, state, scope, intent }) => {
      if (entry.scope !== scope || !entry.open || !entry.resumeUntouched || !state || intent) return
      const hasPage = state.tabs ? state.tabs.length > 0 : Boolean(state.url && state.url !== "about:blank")
      if (hasPage) resetBrowserEntry(false)
      else setBrowserEntry({ ...entry, resumeUntouched: false })
    },
  )
  const visibleTabOrder = () => visibleWorkbenchTabIds(visibleWorkbenchTools(), browserState()?.tabs, workbenchState().order)
  let browserSelectionVersion = 0
  createWorkbenchBrowserSelection({
    workbench, state: browserState, tools: visibleWorkbenchTools, selectionVersion: () => browserSelectionVersion,
    activateTab: id => browser()?.activateTab(id) ?? Promise.resolve(null), entryOpen: browserEntryOpen, linkPending: () => browserLink() !== null,
  })

  // Keep the snapshot refresh callback from constructing a JSX memo when it reads active.
  const subagentsActive = () => !settingsOpen() && workbenchVisible() && workbenchState().tab === "subagents"
  const reviewing = () => workbenchVisible() && visibleWorkbenchTab() === "review"
  const inspecting = () => workbenchVisible() && visibleWorkbenchTab() === "inspector"
  const environment = createEnvironment({
    sessionId: currentSession, pageVisible: chatPageVisible, sidePaneOpen: () => focused() || workbenchVisible(), temporaryOpen: environmentFromWorkbench,
  })
  const canSwitchToEnvironment = () => Boolean(currentSession() && chatPageVisible() && !paletteOpen() && workbenchVisible())
  const switchToEnvironment = () => {
    if (!canSwitchToEnvironment()) return
    const visit = sessionView()
    environment.clearDismissal()
    setEnvironmentHandoff(visit)
    requestAnimationFrame(() => {
      if (sessionView() === visit && environmentFromWorkbench() && environment.visible()) {
        document.getElementById(environment.controlsId)?.focus({ preventScroll: true })
      }
    })
  }
  const returnToWorkbench = () => {
    const visit = sessionView()
    setEnvironmentHandoff(undefined)
    requestAnimationFrame(() => {
      if (sessionView() !== visit || !chatPageVisible() || !workbenchVisible()) return
      const panel = document.getElementById("right-workbench")
      const target = panel?.querySelector<HTMLElement>(
        '[role="tab"][aria-selected="true"]:not([hidden], [aria-hidden="true"], :disabled)',
      ) ?? panel
      target?.focus({ preventScroll: true })
    })
  }
  const workbenchLauncherLabel = () => {
    if (environmentFromWorkbench()) return text("return_to_workbench")
    return text(workbenchVisible() ? "collapse_side_panel_e7d2fdd8" : "open_side_panel_732ea38b")
  }
  const [draftAttachments, setDraftAttachments] = createSignal<readonly ChatImageAttachment[]>([])
  const prefix = createHistoryPrefix({
    sessionId: currentSession, connectionScope: workbench.key,
    enabled: () => !settingsOpen() && (reviewing() || inspecting() || environment.requestsHistory()),
  })
  const historyStatus = () => {
    const status = prefix().status
    return status ? text(status === "loading" ? "history_prefix_loading" : "history_prefix_unavailable") : undefined
  }
  // Browsing the actor tree must not fetch every child's transcript.
  const [inspectorHistory, setInspectorHistory] = createSignal<ReturnType<typeof sessionView>>()
  createEffect(() => inspecting() && !settingsOpen() ? sessionView() : undefined, () => setInspectorHistory(undefined))
  const subagentChanges = createSubagentFileChanges(() => chat.currentChat, workbench.key,
    () => !settingsOpen() && (reviewing() || environment.visible() || (inspecting() && inspectorHistory() === sessionView())))
  const ownFileChanges = createMemo(() => {
    const earlier = prefix().messages
    return collectSessionFileChanges(earlier.length ? [...earlier, ...chat.messages] : chat.messages)
  })
  const persistedFileChanges = createMemo(() => {
    const own = ownFileChanges()
    const descendants = subagentChanges().changes
    return descendants.length ? orderPersistedFileChanges([...own, ...descendants]) : own
  })
  const fileChanges = createMemo(() => groupSessionFileChanges(mergeSessionFileChanges(
    persistedFileChanges(), collectLiveSessionFileChanges(chat.liveSegments),
  ), displayWorkspace() ?? undefined))
  const fileChangeSummary = createMemo(() => summarizeSessionFileChangeGroups(fileChanges()))
  const environmentSources = createMemo(() => collectEnvironmentSources(prefix().messages, chat.messages, draftAttachments()))
  const partialChildChanges = () => subagentChanges().loading || subagentChanges().unavailable || subagentChanges().truncated
  const subagentFileStatus = () => (
    <>
      <Show when={subagentChanges().loading}>
        <p role="status" class="text-xs text-muted-foreground">{text("review_subagent_changes_loading")} {subagentChanges().done} / {subagentChanges().total}</p>
      </Show>
      <Show when={subagentChanges().unavailable}>
        <div class="flex items-center gap-2">
          <p role="status" class="text-xs text-muted-foreground">{text("review_subagent_changes_unavailable")}</p>
          <Button size="sm" variant="ghost" onClick={() => {
            if (inspecting()) setInspectorHistory(sessionView())
            subagentChanges().retry()
          }}>{text("retry_b8784c8d")}</Button>
        </div>
      </Show>
      <Show when={subagentChanges().truncated}>
        <p role="status" class="text-xs text-muted-foreground">{text("review_subagent_changes_truncated")}</p>
      </Show>
    </>
  )
  const rootId = () => chat.currentChat?.kind === "root" ? chat.currentChat.id : chat.currentChat?.rootSessionId ?? null
  const descendants = () => chat.chats.find((entry) => entry.id === rootId())?.subagentCount ?? null
  const agentCount = () => currentSession() && currentSession() === rootId() ? descendants() ?? 0 : 0
  const goal = createMemo(() => sessionGoal(chat.currentChat?.config?.goldConfig, chat.currentChat?.config?.goalState))
  type InspectorSection = SessionFeaturePage | "usage"
  const [sessionFeatures, setSessionFeatures] = createSignal<SessionFeatureTools>()
  const [composerMounts, setComposerMounts] = createSignal<ComposerMounts>()
  const [followMount, setFollowMount] = createSignal<HTMLDivElement>()
  const [inspectorRequest, setInspectorRequest] = createSignal<{ visit: ReturnType<typeof sessionView>; section: InspectorSection }>()
  const openInspectorSection = (section: InspectorSection) => {
    setInspectorRequest({ visit: sessionView(), section })
    openWorkbenchTab("inspector")
  }
  const sectionRequest = (section: InspectorSection) => {
    const request = inspectorRequest()
    return request?.visit === sessionView() && request.section === section ? request : undefined
  }
  createEffect(() => [inspectorRequest(), inspecting(), settingsOpen(), sessionView()] as const, ([request, open, settings, visit]) => {
    if (!request) return
    const cancel = () => setInspectorRequest(undefined)
    if (!open || settings || visit !== request.visit) { cancel(); return }
    // The inspector can load after the user has already resumed typing.
    document.addEventListener("pointerdown", cancel, true)
    document.addEventListener("keydown", cancel, true)
    return () => {
      document.removeEventListener("pointerdown", cancel, true)
      document.removeEventListener("keydown", cancel, true)
    }
  })
  const childViews = new Map<string | null, { anchors: Map<string, HistoryReadingAnchor>; expanded: Set<string> }>()
  const childView = createMemo(() => {
    const scope = workbench.key()
    let view = childViews.get(scope)
    if (!view) {
      view = { anchors: new Map(), expanded: new Set() }
      childViews.set(scope, view)
    }
    return view
  })
  const openPalette = (opener: HTMLElement | null) => {
    paletteReturnFocus = captureWorkbenchFocusReturn(opener, workbench.key(), workbench.key, tabDrag.current?.getSourceId())
    paletteNavigationVersion = navigationVersion
    setPaletteOpen(true)
  }
  const closePalette = () => {
    const returnFocus = paletteReturnFocus
    const version = paletteNavigationVersion
    setPaletteOpen(false)
    requestAnimationFrame(() => {
      if (!paletteOpen() && !settingsOpen() && version === navigationVersion) restoreCommandFocus(returnFocus())
    })
  }
  const showSettings = (trigger?: HTMLElement) => {
    if (settingsOpen()) return
    if (ledgerOpen()) navigationVersion += 1
    const element = trigger ?? document.activeElement
    const opener = element instanceof HTMLElement ? element : null
    settingsReturnFocus = mobileSidebar() && sidebarOpen()
      ? () => sidebarLauncher() ?? null
      : paletteOpen() ? paletteReturnFocus
        : captureWorkbenchFocusReturn(opener, workbench.key(), workbench.key, tabDrag.current?.getSourceId())
    setSidebarOpen(false)
    setPaletteOpen(false)
    setSettingsOpen(true)
  }
  const openSettings = (trigger?: HTMLElement) => {
    settingsHistory?.select(settingsTab())
    showSettings(trigger)
  }
  const openModelSetup = () => {
    openedForModelSetup = true
    selectSettingsTab("providers")
    showSettings()
  }
  const runChatCommand = (command: () => void) => {
    const run = () => {
      if (settingsOpen()) settingsHistory?.close()
      openedForModelSetup = false
      setSettingsOpen(false)
      command()
    }
    if (!settingsLeave.defer(run)) run()
  }
  const closeSettings = () => {
    if (!settingsLeave.defer(leaveSettings)) leaveSettings()
  }
  // Keep a pending skill lookup bound to the chat that opened settings.
  const skillOrigin = createMemo(() => settingsOpen() && chat.booted
    ? untrack(() => ({ visit: sessionView(), epoch: draftEpoch() })) : null)
  const skillTarget = () => {
    const origin = skillOrigin()
    if (!origin || origin.visit !== sessionView() || origin.epoch !== draftEpoch() || !chatPage()) return
    return composerEditor()?.skillDraft
  }
  const skillDraft: SkillDraft = {
    current: () => skillTarget()?.current(),
    apply(skill) {
      if (settingsTab() !== "skills" || !skillTarget()?.apply(skill)) return false
      settingsReturnFocus = () => document.getElementById("lotus-message-input")
      closeSettings()
      return true
    },
    clear: id => composerEditor()?.skillDraft.clear(id),
  }
  const leaveSettings = () => {
    settingsHistory?.close()
    hideSettings()
  }
  const hideSettings = () => {
    openedForModelSetup = false
    const returnFocus = settingsReturnFocus
    setSettingsOpen(false)
    requestAnimationFrame(() => {
      if (settingsOpen() || (mobileSidebar() && sidebarOpen())) return
      if (document.activeElement?.closest("[data-composer-editor]")) return
      const opener = returnFocus()
      if (opener?.isConnected && opener.getClientRects().length && !opener.closest('[inert]')
        && (desktopSidebar() || !opener.closest('[data-slot="sidebar"]'))) opener.focus({ preventScroll: true })
      else shell.querySelector<HTMLElement>('[data-composer-column] [role="textbox"]')?.focus({ preventScroll: true })
    })
  }
  onSettled(() => {
    const observer = new ResizeObserver(measureContainerWidth)
    observer.observe(shell)
    measureContainerWidth()
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented) return
      if (event.key === "Escape" && paletteOpen() && !isCommandComposing(event)) {
        event.preventDefault()
        event.stopPropagation()
        closePalette()
        return
      }
      if ((!event.metaKey && !event.ctrlKey) || event.key.toLowerCase() !== "k" || isCommandComposing(event)) return
      event.preventDefault()
      if (settingsLeave.pending()) return
      if (paletteOpen()) closePalette()
      else openPalette(document.activeElement instanceof HTMLElement ? document.activeElement : null)
    }
    // Let editors, IME, menus and dialogs handle Escape first.
    const exitFocus = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || !focused() || event.defaultPrevented || isCommandComposing(event)
        || !chatPageVisible() || paletteOpen() || document.querySelector('[aria-modal="true"], [role="menu"], [role="listbox"]')) return
      event.preventDefault()
      toggleFocus()
    }
    window.addEventListener("keydown", exitFocus)
    window.addEventListener("keydown", onKey, true)
    return () => {
      window.removeEventListener("keydown", exitFocus)
      window.removeEventListener("keydown", onKey, true)
      observer.disconnect()
    }
  })

  const openWorkbenchTab = (tab: RightWorkbenchTab | null, intent?: BrowserLink) => {
    closePreview()
    if (tab === "side-chat" && !sideChatScope()) return
    if (tab) setFocusVisit(undefined)
    if (tab === "side-chat") {
      // Selecting Side Chat is an explicit open, so its composer may take focus.
      // A restored session or a newly revealed tab requests no such focus.
      const scope = sideChatScope()
      if (scope) setSideChatFocus({ token: ++sideChatFocusToken, scope })
    }
    if (tab === "work" && !supervisorWorkEnabled()) {
      if (managerWorkProjectId()) {
        openManagerProjectWork(workbenchLauncher)
        workbench.capture().setField("open", false)
      }
      return
    }
    browserSelectionVersion += 1
    if (tab === null) {
      if (workbenchState().tab === "browser" && browserEntryOpen()) resetBrowserEntry(false)
      workbench.capture().setField("tab", null)
      return
    }
    setEnvironmentHandoff(undefined)
    setProjectWork(null)
    workbench.capture().update((state) => activateWorkbenchTab(state, tab))
    if (tab === "browser" && browserEnabled()) {
      const sessionId = currentSession()
      const state = browserState()
      const legacyPage = state?.tabs === undefined && state?.url && state.url !== "about:blank"
      resetBrowserEntry(!legacyPage && !browser()?.hasPendingDialog(), state === null)
      if (sessionId) {
        const visit = workbench.capture()
        const version = browserSelectionVersion
        browserRuntime.requestEntryOpen(sessionId,
          () => visit.isCurrent() && version === browserSelectionVersion && (!intent || intent.navigation === navigationVersion),
          () => { if (intent) setBrowserLink(intent) },
        )
      }
    }
  }
  const workBinding = createMemo(() => {
    const binding = ticketScope()?.binding
    return binding && binding.supervisor_session_id === currentSession()
      ? JSON.stringify([binding.scope_id, binding.binding_revision]) : null
  })
  const featuredWork = createMemo(() => supervisorWorkEnabled() && workBinding() ? ticketWork.current()?.featured() : undefined)
  const sideStatus = () => {
    const latest = sideActivity()
    return latest?.scope === sideChatScope() && visibleWorkbenchTools().includes("side-chat") ? latest.status : null
  }
  const workflow = () => {
    const run = observedRun()
    return run?.session_id === currentSession() ? run : null
  }
  // Only a reported context window and its trigger can justify a reminder.
  const pressure = createStoreSelector(appStore, state => {
    const id = currentSession()
    if (!id || state.pendingSessionActivityRefresh !== null || chat.currentChat?.id !== id) return null
    const usage = state.tokenUsages[id] ?? chat.currentChat.config?.tokenUsage
    const p = usage?.contextPressure
    return p && p.triggerTokens > 0 && p.windowTokens > 0 && Number.isFinite(p.usagePercent)
      && p.usagePercent >= p.triggerTokens / p.windowTokens * 100 ? p.usagePercent : null
  })
  const inlineGoal = () => sessionFeatures()?.sessionId && !focused() ? null : goal()
  const hasWork = () => taskList().length || fileChangeSummary().fileCount || inlineGoal() || featuredWork()
    || sideStatus() || workflow() || pressure() !== null
  const [workSelection, setWorkSelection] = createSignal<{
    session: ReturnType<typeof sessionView>; binding: string; id: string | null; focus: boolean
  } | null>(null)
  const currentWorkSelection = () => {
    const selection = workSelection()
    return selection?.session === sessionView() && selection.binding === workBinding() ? selection : null
  }
  const workTabButton = () => (
    <Button size="icon" variant="ghost" aria-label={text("supervisor_work_tab")}
      data-testid="ticket-work-status" onClick={() => openWorkbenchTab("work")}>
      <ListChecks class="size-4" />
    </Button>
  )
  const openTicketWork = (id: string | null) => {
    const binding = workBinding()
    if (!supervisorWorkEnabled() || !binding) return
    setWorkSelection({ session: sessionView(), binding, id, focus: true })
    openWorkbenchTab("work")
  }
  const finishWorkFocus = (selection: NonNullable<ReturnType<typeof currentWorkSelection>>) => {
    setWorkSelection((current) => current === selection ? { ...selection, focus: false } : current)
  }
  const focusWorkPanel = () => {
    const selection = currentWorkSelection()
    if (!selection?.focus || settingsOpen() || !workbenchVisible() || visibleWorkbenchTab() !== "work") return
    const panel = document.getElementById("right-workbench")
    const overview = panel?.querySelector<HTMLElement>('[data-testid="ticket-work-overview"]')
    if (!overview?.getClientRects().length) return
    const active = document.activeElement
    if (!active?.matches('input, textarea, [contenteditable="true"]') || panel?.contains(active)) {
      overview.focus({ preventScroll: true })
    }
    finishWorkFocus(selection)
  }
  createEffect(
    () => [currentWorkSelection(), settingsOpen(), workbenchVisible(), visibleWorkbenchTab()] as const,
    ([selection, settings, open, tab]) => {
      if (!selection?.focus) return
      if (settings || !open || tab !== "work") { finishWorkFocus(selection); return }
      const cancel = () => finishWorkFocus(selection)
      document.addEventListener("pointerdown", cancel, true)
      document.addEventListener("keydown", cancel, true)
      const frame = requestAnimationFrame(focusWorkPanel)
      return () => {
        cancelAnimationFrame(frame)
        document.removeEventListener("pointerdown", cancel, true)
        document.removeEventListener("keydown", cancel, true)
      }
    },
  )
  const openLinkInBrowser = (url: string) => {
    const current = currentSession()
    const origin = link()
    if (!current || !browserEnabled() || origin?.url !== url || origin.sessionId !== current || origin.navigation !== navigationVersion) return
    openWorkbenchTab("browser", { sessionId: current, scope: workbench.key(), navigation: navigationVersion, url })
  }
  const openSideChat = (intent?: SideChatIntent) => {
    const scope = sideChatScope()
    if (!scope || appStore.getState().currentSessionId !== scope.sourceId) return
    setSideChatIntent({ ...intent, token: ++sideChatToken, scope })
    openWorkbenchTab("side-chat")
  }
  const [reviewRequest, setReviewRequest] = createSignal<{ sequence: number; changeId?: string }>(() => {
    void sessionView()
    return { sequence: 0 }
  })
  const reviewVisit = createMemo(() => ({ session: sessionView(), seen: new Map<string, SessionFileChangeGroup>() }))
  const discussChange = (sessionId: string, group: SessionFileChangeGroup) => {
    const visit = sessionView()
    const store = appStore.getState()
    if (visit.id !== sessionId || store.currentSessionId !== sessionId || !reviewing() || !chatPageVisible()
      || !fileChanges().includes(group)) return
    const draft = store.getInputState(sessionId)
    const source = group.changes[0].source
    const prefix = source && group.id.startsWith("subagent-file:")
      ? text("review_subagent_change_source", { title: JSON.stringify(source.title) }) + " · " : ""
    const reference = prefix + JSON.stringify(group.filePath)
    if (!store.setInputContentIfRevision(sessionId, draft.contentRevision,
      draft.content ? draft.content + "\n\n" + reference : reference)) return
    if (!docked()) workbench.capture().setField("open", false)
    requestAnimationFrame(() => {
      if (sessionView() === visit && chatPageVisible()) focusComposer()
    })
  }
  const openReview = (fileId?: string, changeId?: string) => {
    closePreview()
    setFocusVisit(undefined)
    setReviewRequest(value => ({ sequence: value.sequence + 1, changeId }))
    setEnvironmentHandoff(undefined)
    setProjectWork(null)
    browserSelectionVersion += 1
    workbench.capture().update((state) => ({ ...activateWorkbenchTab(state, "review"), reviewTarget: fileId ?? null }))
  }
  const [environmentReviewFocus, requestEnvironmentReviewFocus] = createSignal<{
    visit: ReturnType<typeof sessionView>
    opener: Element | null
  }>()
  const openEnvironmentReview = () => {
    requestEnvironmentReviewFocus({ visit: sessionView(), opener: document.activeElement })
    openReview()
  }
  createEffect(
    () => [environmentReviewFocus(), sessionView(), docked() && reviewing() && !settingsOpen()] as const,
    ([request, visit, active]) => {
      if (!request) return
      if (!active || request.visit !== visit) { requestEnvironmentReviewFocus(undefined); return }
      const focusReview = () => {
        if (environmentReviewFocus() !== request) return
        const activeElement = document.activeElement
        if (activeElement !== request.opener && activeElement !== document.body) {
          requestEnvironmentReviewFocus(undefined)
          return
        }
        const tab = shell.querySelector<HTMLElement>('#right-workbench [role="tab"][aria-selected="true"]')
        if (!tab?.getClientRects().length) return
        tab.focus({ preventScroll: true })
        requestEnvironmentReviewFocus(undefined)
      }
      // The workbench can load and render in a detached tree on its first visit.
      const observer = new MutationObserver(focusReview)
      observer.observe(shell, { childList: true, subtree: true })
      const frame = requestAnimationFrame(focusReview)
      return () => { observer.disconnect(); cancelAnimationFrame(frame) }
    },
  )
  const selectWorkbenchActor = (id: string) => {
    prepareSubagentNavigation()
    const root = id === rootId()
    if (root && id !== currentSession()) {
      const visit = workbench.capture()
      visit.update((state) => ({ ...state, subagents: { ...state.subagents, childId: null, view: "tree" } }))
      visit.openToolForSession(id, "inspector")
      void select(id).catch(openError)
      return
    }
    workbench.capture().update((state) => ({
      ...(root ? state : activateWorkbenchTab(state, "subagents")),
      subagents: { ...state.subagents, childId: id, view: root ? "tree" : "messages" },
    }))
  }
  const copySessionId = (id: string) => {
    void copyText(id).then(() => reportNotice({ text: text("session_id_copied_3afb54a6"), error: false })).catch(openError)
  }
  const quoteToMain = (scope: SideChatScope, answer: string) => {
    const store = appStore.getState()
    if (!answer.trim() || sideChatScope() !== scope || store.currentSessionId !== scope.sourceId ||
      !composerEditor()?.canQuoteToMain(scope.sourceId)) return false
    const draft = store.getInputState(scope.sourceId)
    if (!store.setInputContentIfRevision(scope.sourceId, draft.contentRevision,
      appendSideAnswer(draft.content, answer), { protect: draft })) return false
    if (!docked()) workbench.capture().setField("open", false)
    return true
  }
  const revealSideChatSource = (scope: SideChatScope, id: string) => {
    if (sideChatScope() !== scope || appStore.getState().currentSessionId !== scope.sourceId) return
    if (!docked()) workbench.capture().setField("open", false)
    setHistoryReveal({ source: "side-chat", scope, id, token: ++historyRevealToken })
  }
  const closeSuccessor = (key: string) => {
    const visible = visibleTabOrder()
    const index = visible.indexOf(key)
    if (index === -1) return null
    const remaining = visible.filter((item) => item !== key)
    return remaining[index] ?? remaining[index - 1] ?? null
  }
  const removeClosedTab = (key: string, next?: string | null, serverTab = browserState()?.active_tab_id) => {
    const nextBrowser = next?.startsWith("browser:") ? next.slice("browser:".length) : null
    const nextTool = next?.startsWith("tool:") ? next.slice("tool:".length) as WorkbenchToolTab : null
    workbench.capture().update((state) => ({
      ...state,
      tools: key.startsWith("tool:") ? state.tools.filter((tool) => `tool:${tool}` !== key) : state.tools,
      order: state.order.filter((id) => id !== key),
      tab: next === undefined ? state.tab : nextBrowser ? "browser" : nextTool,
    }))
    if (nextBrowser) {
      resetBrowserEntry(false)
      if (nextBrowser !== serverTab) void browser()?.activateTab(nextBrowser)
    }
  }
  const closeWorkbenchTool = (tab: WorkbenchToolTab) => {
    browserSelectionVersion += 1
    const key = `tool:${tab}`
    removeClosedTab(key, workbenchState().tab === tab ? closeSuccessor(key) : undefined)
  }
  const closeWorkbenchBrowser = (id: string) => {
    const version = ++browserSelectionVersion
    const visit = workbench.capture()
    const key = `browser:${id}`
    const successor = closeSuccessor(key)
    const selected = workbenchState().tab === "browser" && browserState()?.active_tab_id === id && !browserEntryOpen()
    void browser()?.closeTab(id).then((state) => {
      if (!state || !visit.isCurrent()) return
      const selectSuccessor = selected && version === browserSelectionVersion
      if (selectSuccessor) browserSelectionVersion += 1
      removeClosedTab(key, selectSuccessor ? successor : undefined, state.active_tab_id)
    })
  }

  createEffect(theme, (state) => {
    const root = document.documentElement
    root.classList.toggle("dark", state.themeMode === "dark")
    const colors = getUserMessageColors(state.themeMode, state.userMessageColorPreset, state.customUserMessageColor)
    root.style.setProperty("--user-message-background", colors.background)
    root.style.setProperty("--user-message-foreground", colors.foreground)
    applyGlobalAccentToDocument(getGlobalAccentColors(state.themeMode, state.globalAccentPreset, state.customGlobalAccentColor))
  })
  onSettled(() => {
    if (props.ownerAccess) void appStore.getState().loadSkills()
    const sync = () => {
      const enabled = String(isVdiSafeModeEnabled())
      document.body.setAttribute("data-vdi-safe", enabled)
      document.getElementById("root")?.setAttribute("data-vdi-safe", enabled)
    }
    sync()
    const unsubscribe = onVdiSafeModeChange(sync)
    const pause = () => { document.body.toggleAttribute("data-motion-paused", document.hidden) }
    pause()
    document.addEventListener("visibilitychange", pause)
    return () => {
      unsubscribe()
      document.removeEventListener("visibilitychange", pause)
      document.body.removeAttribute("data-motion-paused")
    }
  })
  createEffect(availability, (available) => {
    if (available === false) {
      const timer = window.setTimeout(() => setConnectionLost(true), 3000)
      return () => window.clearTimeout(timer)
    }
    setConnectionLost(false)
  })
  createEffect(() => chatPageVisible() ? chat.currentChat : null, (current) => {
    if (!current) return
    const mark = () => { if (chatPageVisible()) markSessionRead(current) }
    mark()
    document.addEventListener("visibilitychange", mark)
    return () => { document.removeEventListener("visibilitychange", mark) }
  })
  createEffect(() => chat.booted, (booted) => {
    if (booted) void appStore.getState().loadProjects().catch(openError)
  })

  const select = async (id: string, messageId?: string, categoryProjectId?: string | null, scheduleId?: string) => {
    const version = ++navigationVersion
    const revealToken = ++historyRevealToken
    setHistoryReveal(undefined)
    setPaletteOpen(false)
    const previousSession = appStore.getState().currentSessionId
    if (!messageId && id === DEFAULT_SUPERVISOR_SESSION_ID) {
      await agentClient.ensureDefaultSupervisor()
      if (!await appStore.getState().restoreSession(id)) throw new Error(text("workflow_run_not_found"))
      if (version !== navigationVersion || previousSession !== appStore.getState().currentSessionId) return
    }
    // Search and Project category reads can be newer than the global sidebar index.
    const scoped = categoryProjectId !== undefined
    const cached = selectSessionById(id)(appStore.getState())
    if (scoped && cached && (cached.config.projectId ?? null) !== categoryProjectId) {
      await appStore.getState().refreshChatsNow()
      if (version !== navigationVersion || previousSession !== appStore.getState().currentSessionId) return
    }
    if ((messageId || scoped || scheduleId) && !cached) {
      const restored = await appStore.getState().restoreSession(id)
      if (version !== navigationVersion || revealToken !== historyRevealToken
        || previousSession !== appStore.getState().currentSessionId) return
      if (!restored) throw new Error(text(scoped ? "project_category_session_gone" : "session_content_search_message_unavailable"))
    }
    if (scheduleId && selectSessionById(id)(appStore.getState())?.createdByScheduleId !== scheduleId) {
      throw new Error(text("session_content_search_message_unavailable"))
    }
    if (scoped) {
      const session = selectSessionById(id)(appStore.getState())
      if (session?.kind !== "root" || (session.config.projectId ?? null) !== categoryProjectId) {
        throw new Error(text("project_category_session_gone"))
      }
    }
    setDiscussionId(null)
    if (!retainDraft()) setNewSession(null)
    setLedgerOpen(false)
    const work = projectWork()
    const workSessionId = work?.managerSessionId ?? work?.executionSession?.id
    if (projectWorkFull() || (workSessionId && workSessionId !== id)) setProjectWork(null)
    const loaded = chat.select(id, { followingLatest: !readingAnchors.has(id) })
    if (!messageId) return
    const ready = await loaded
    const visit = sessionView()
    if (version !== navigationVersion || revealToken !== historyRevealToken
      || visit.id !== id || appStore.getState().currentSessionId !== id || !chatPageVisible()) return
    if (!ready) throw new Error(text("session_content_search_message_unavailable"))
    setHistoryReveal({ source: "search", visit, id: messageId, token: revealToken })
  }
  const openDiscussion = (binding: DiscussionBinding) => {
    if (!supportsDiscussions() || retiredDiscussions.has(binding.group_id)) return
    setLedgerOpen(false)
    setMemberRequest(null)
    navigationVersion += 1
    dismissSidebar()
    setProjectWork(null)
    setDiscussionId(binding.group_id)
  }
  const saveDiscussionBinding = (binding: DiscussionBinding, created = false) => {
    if (retiredDiscussions.has(binding.group_id)) return
    setDiscussionBindings(previous => saveDiscussion(previous, binding, created))
  }
  const discussionProject = (binding: DiscussionBinding) => {
    const id = discussionProjectId(binding, id => chat.chats.find(entry => entry.id === id))
    if (!id || sections.busy().has(id)) return
    const project = projects()[id]
    return project?.status === "active" && project.sidebar ? project : undefined
  }
  const discussionActions: DiscussionActions = {
    canMove: binding => binding.revision !== undefined && !!discussionProject(binding),
    manage: request => {
      if (!supportsDiscussions() || !supportsManagement()) return
      dismissSidebar()
      setDiscussionRequest(request)
    },
  }
  const applyDiscussionChange = (original: DiscussionBinding, saved: DiscussionBinding | null) => {
    const id = original.group_id
    if (saved && !saved.archived) {
      retiredDiscussions.delete(id)
      saveDiscussionBinding(saved)
      return
    }
    // Ignore late list and membership responses for a retired room.
    retiredDiscussions.add(id)
    if (!saved) forgetDiscussionDraft(discussionDrafts, getBackendStorageScope(), id, original.member.id)
    setDiscussionBindings(previous => previous.filter(binding => binding.group_id !== id))
    if (discussionId() === id) setDiscussionId(null)
    if (memberRequest() === id) setMemberRequest(null)
  }
  const openProjectManagerChat = async (projectId: string) => {
    const version = ++navigationVersion
    const previousSession = appStore.getState().currentSessionId
    const isCurrent = () => version === navigationVersion
      && previousSession === appStore.getState().currentSessionId && !settingsOpen()
    try {
      const id = await appStore.getState().openProjectManager(projectId)
      if (!isCurrent()) return
      const restored = await appStore.getState().restoreSession(id)
      if (!isCurrent()) return
      const state = appStore.getState()
      const target = state.chats.find((entry) => entry.id === id)
      const project = state.projects[projectId]
      if (!restored || !isBoundProjectManager(target, project)) {
        throw new Error(text("project_manager_open_failed"))
      }
      setSidebarOpen(false)
      await select(id)
    } catch (error) {
      if (isCurrent()) throw error
    }
  }
  const sessionDrop = createSessionDrop(() => chat.chats, (id) => {
    if (!settingsOpen()) void select(id).catch(openError)
  })
  const [imageDropActive, setImageDropActive] = createSignal(false)
  let addDroppedImages: ((files: FileList) => void) | null = null
  const clearImageDrop = () => setImageDropActive(false)
  onSettled(() => {
    window.addEventListener("dragend", clearImageDrop)
    window.addEventListener("drop", clearImageDrop)
    return () => {
      window.removeEventListener("dragend", clearImageDrop)
      window.removeEventListener("drop", clearImageDrop)
    }
  })
  const closeProjectWork = () => {
    const scope = projectWork()
    if (!scope) return
    const { opener } = scope
    setProjectWork(null)
    requestAnimationFrame(() => {
      if (projectWork() || settingsOpen()) return
      const target = !desktopSidebar() && opener?.closest('[data-slot="sidebar"]') ? sidebarLauncher() ?? null : opener
      restoreCommandFocus(target)
    })
  }
  const dismissProjectWork = () => {
    navigationVersion += 1
    closeProjectWork()
  }
  const openProjectWork = (id: string, options: {
    executionSession?: WorkExecutionSession; managerSessionId?: string; initialTicketId?: string; opener?: HTMLElement
  } = {}) => {
    setLedgerOpen(false)
    const { executionSession, managerSessionId, opener = document.activeElement } = options
    setDiscussionId(null)
    const current = projectWork()
    // Either explicit choice supersedes a pending Manager open.
    if (current?.id === id && !current.executionSession && !executionSession && !options.initialTicketId) { dismissProjectWork(); return }
    navigationVersion += 1
    const scope = { id, opener: opener instanceof HTMLElement ? opener : null, executionSession, managerSessionId, initialTicketId: options.initialTicketId }
    setProjectWorkError(null)
    setProjectWork(scope)
    setSidebarOpen(false)
    void appStore.getState().ensureProject(id).then(() => {
      if (projectWork() !== scope || appStore.getState().projects[id]) return
      closeProjectWork()
      reportNotice({ text: text("the_project_does_not_exist_or_has_been_deleted_e99cf9dc"), error: true })
    }).catch((error: unknown) => {
      if (projectWork() === scope) setProjectWorkError(getErrorMessage(error))
    })
  }
  const openManagerProjectWork = (opener: HTMLElement | undefined, initialTicketId?: string) => {
    const projectId = managerWorkProjectId()
    const sessionId = currentSession()
    if (projectId && sessionId) openProjectWork(projectId, { managerSessionId: sessionId, opener, initialTicketId })
  }
  const openProjectWorkSession: OpenWorkSession = async (id, verifyAccess, isWorkCurrent) => {
    const scope = projectWork()
    const previousSession = appStore.getState().currentSessionId
    const version = ++navigationVersion
    const isCurrent = () => isWorkCurrent() && scope !== null && projectWork() === scope && version === navigationVersion
      && appStore.getState().currentSessionId === previousSession && !!appStore.getState().projects[scope.id]
    return navigateRecordedSession(id, verifyAccess, {
      isCurrent,
      restore: (target) => appStore.getState().restoreSession(target),
      select: (target) => {
        setProjectWork(null)
        setSidebarOpen(false)
        if (!retainDraft()) setNewSession(null)
        chat.select(target)
      },
      notFound: () => new Error(text("workflow_run_not_found")),
    })
  }
  const openRecordedSession = (
    id: string, expectedCreatedAt: string, unavailable: "workflow_run_not_found" | "discussion_session_unavailable" = "workflow_run_not_found",
  ) => {
    const version = ++navigationVersion
    const initial = appStore.getState()
    const targetRevision = initial.getSessionNavigationRevision([id])
    const current = () => {
      const state = appStore.getState()
      return version === navigationVersion && initial.currentSessionId === state.currentSessionId
        && state.getSessionNavigationRevision([id]) === targetRevision
    }
    const matchesLifetime = (allowMissing = false) => {
      const cached = appStore.getState().chats.find((entry) => entry.id === id)
      return cached ? cached.kind === "root" && cached.createdAtExact === expectedCreatedAt : allowMissing
    }
    const verify = async () => {
      const { session } = await agentClient.getSession(id)
      return session.id === id && session.kind === "root" && session.created_at === expectedCreatedAt
    }
    return navigateRecordedSession(id, verify, {
      isCurrent: current,
      restore: async (target) => {
        if (!matchesLifetime(true) || !await appStore.getState().restoreSession(target)) return false
        return current() && matchesLifetime() && await verify() && matchesLifetime()
      },
      select: (target) => { void select(target).catch(openError) },
      notFound: () => new Error(text(unavailable)),
    })
  }
  const conversationExport = createConversationExport()
  const exportConversation = (format: "markdown" | "pdf") => {
    const session = chat.currentChat
    if (!session) return
    const version = navigationVersion
    const scope = workbench.key()
    const visit = sessionView()
    const revision = appStore.getState().getSessionNavigationRevision([session.id])
    void conversationExport.start(format, session, chat.messages, () =>
      navigationVersion === version && scope === workbench.key() && chatPageVisible() && visit === sessionView()
      && chat.currentChat?.id === session.id && chat.currentChat?.createdAtExact === session.createdAtExact
      && appStore.getState().getSessionNavigationRevision([session.id]) === revision)
  }
  const retainDraft = () => quickSupported && (hasNewChatText() || hasDraftImages() || Boolean(newSession()?.quick))
  const returnImages = (entry: ImageDraftHandoff, navigate: boolean) => {
    if (entry !== imageHandoff()) return
    const store = appStore.getState()
    const draft = store.getInputState(entry.key)
    if ((draft.content || draft.attachments.length) && !store.moveInputContentIfRevision(entry.key, draft, entry.source)) return
    desktopDrafts.move(entry.key, entry.source, draft)
    if (draft.thinkingModeRevision !== undefined) store.clearInputThinkingModeIfRevision(entry.key, draft.thinkingModeRevision)
    if (draft.reasoningEffort !== undefined) store.clearInputReasoningEffort(entry.key)
    store.clearInputState(entry.key)
    setImageHandoff(undefined)
    if (navigate && entry.source) void select(entry.source).catch(openError)
  }
  const moveImages = (source: string, draft: InputState, restoredKey?: string, workspace?: ImageDraftHandoff["workspace"]) => {
    const store = appStore.getState()
    if ((store.currentSessionId ?? "") !== source || chat.submissionPending || imageHandoff() || (!workspace && !draft.attachments.length)) return
    const key = restoredKey ?? "__image_draft__" + newChatRequestId()
    if (store.inputStates[source] && !store.moveInputContentIfRevision(source, draft, key)) return
    desktopDrafts.move(source, key, draft)
    const birth = source ? rootAuthority.authority?.birthToken ?? chat.currentChat?.createdAtExact : undefined
    const entry = { source, key, workspace, birth }
    setImageHandoff(entry)
    navigationVersion += 1
    setDraftEpoch(epoch => epoch + 1)
    try {
      openDraft()
    } finally {
      if (appStore.getState().currentSessionId) returnImages(entry, false)
    }
  }
  const beginNewDraft = () => {
    const handoff = imageHandoff()
    if (handoff && !chat.submissionPending) returnImages(handoff, false)
    setLedgerOpen(false)
    navigationVersion += 1
    setDiscussionId(null)
    if (projectWorkFull() || projectWork()?.executionSession) setProjectWork(null)
    setPaletteOpen(false)
    if (!retainDraft()) setDraftEpoch((epoch) => epoch + 1)
  }
  const chooseDraftDestination = (intent: SectionIntent | null) => {
    const failure = chat.sendFailure
    const conflict = failure?.kind === "submission-unconfirmed" ? failure.workspaceConflict : undefined
    const folder = pickedWorkspace() ?? selectedWorktreePath()
    // Keep the explicitly picked folder across matching choices, even when
    // it is a secondary binding or the Project normally creates worktrees.
    const matched = folder && conflict?.workspace === folder && (!intent || conflict.projectIds.includes(intent.projectId))
    setPickedWorktree(matched && intent ? { projectId: intent.projectId, path: folder } : null)
    setPickedWorkspace(intent ? null : matched ? folder : pickedWorkspace())
    setNewSession(intent)
  }
  const openDraft = () => {
    chat.newChat()
    const version = navigationVersion
    requestAnimationFrame(() => {
      if (version === navigationVersion && !currentSession() && chatPageVisible()) revealSidebarChange(sessionHeading)
    })
  }
  const newChat = (projectId?: string | null, sectionId?: string | null) => {
    beginNewDraft()
    if (!retainDraft() || (projectId && !newSession()?.quick && !chat.submissionPending)) {
      chooseDraftDestination(projectId ? { projectId, sectionId } : null)
    }
    openDraft()
  }
  const selectableDraftProject = (projectId?: string | null) => {
    const state = appStore.getState()
    const project = projectId ? state.projects[projectId] : undefined
    return state.projectsAvailable !== false && project?.status === "active" && project.project_path_status === "configured"
      ? project : undefined
  }
  const reuseProjectSource = (id: string, reference: string) => {
    const store = appStore.getState()
    const draft = store.getInputState("")
    if (!props.ownerAccess || projectWork()?.id !== id || !selectableDraftProject(id) || settingsOpen() || paletteOpen()
      || chat.submissionPending || imageHandoff() || newSession()?.quick || quickBusy() || startingQuick()
      || pickedWorktree() || pickedWorkspace() || draft.content || draft.referenceText || draft.attachments.length) return false
    if (!store.setInputContentIfRevision("", draft.contentRevision, reference, { protect: draft })) return false
    setProjectWork(null)
    newChat(id)
    dismissSidebar()
    requestAnimationFrame(focusComposer)
    return true
  }
  const selectDraftProject = (projectId: string | null) => {
    const state = appStore.getState()
    if (state.currentSessionId || projectId === (newSession()?.projectId ?? null)) return
    if (projectId && !selectableDraftProject(projectId)) return
    beginNewDraft()
    chooseDraftDestination(projectId ? { projectId, quick: newSession()?.quick ? { kind: "automatic" } : undefined } : null)
  }
  let submitQuick: (() => void) | undefined
  const [startingQuick, setStartingQuick] = createSignal(false)
  const [quickBusy, setQuickBusy] = createSignal(false)
  const quickProject = createMemo(() => {
    if (newSession() || retainDraft()) return newSession()?.projectId ?? null
    if (projectWorkFull()) return projectWork()?.id ?? null
    const discussion = activeDiscussion()
    if (discussion) return discussionProjectId(discussion, (id) => chat.chats.find((item) => item.id === id)) ?? null
    return chat.currentChat?.config.projectId ?? null
  })
  const quickMembership = createMemo(() => {
    const id = quickProject()
    if (!quickSupported || !id) return ""
    return JSON.stringify(chat.chats.filter((item) => item.kind === "root" && item.config.projectId === id)
      .map((item) => [item.id, item.category]))
  })
  // Quick shares the New Session input, including images the sidebar does
  // not display. Check both retained and in-memory deliveries.
  const quickDeliveryPending = createMemo(() => {
    if (desktopDrafts.blocksQuick()) return true
    const pending = chat.unconfirmedFirstDraft(newChatText(), newChatImages())
    return !!pending && !desktopDrafts.reviewed(pending)
  })
  createEffect(() => newSession()?.quick && !quickDeliveryPending() ? newChatDraft() : undefined, input => {
    if (input) desktopDrafts.separateQuick(input)
  })
  const chooseQuick = (id: string, choice: TaskChoice) => {
    if (quick.disabled) return
    const previous = newSession()
    if (previous?.projectId === id && previous.quick === choice) return
    if (previous?.projectId !== id) {
      setPickedWorktree(null)
      setPickedWorkspace(null)
      setDraftEpoch((epoch) => epoch + 1)
    }
    setNewSession({ projectId: id, quick: choice,
      sectionId: previous?.projectId === id ? previous.sectionId : undefined })
  }
  const quick: QuickEntry = {
    get projects() { return projects() },
    get projectId() { return quickProject() },
    get choice() { return newSession()?.quick ?? { kind: "automatic" as const } },
    get deliveryPending() { return quickDeliveryPending() },
    get disabled() {
      return quickDeliveryPending() || Boolean(reviewingImages()) || !chat.booted || chat.submissionPending || startingQuick() || quickBusy()
    },
    get membership() { return quickMembership() },
    onOpen: (id, project) => { void select(id, undefined, project).catch(openError) },
    onChange: chooseQuick,
    onSubmit: () => {
      const id = quickProject()
      if (!id || quick.disabled || !hasNewChatText()) return
      if (!selectableDraftProject(id)) {
        reportNotice({ text: text("quick_choose_project"), error: true })
        return
      }
      chooseQuick(id, quick.choice)
      setStartingQuick(true)
      if (currentSession() || activeDiscussion() || projectWorkFull()) {
        beginNewDraft()
        chat.newChat()
      }
      dismissSidebar()
      const version = navigationVersion
      const source = appStore.getState().getInputState("")
      requestAnimationFrame(() => {
        setStartingQuick(false)
        const current = appStore.getState().getInputState("")
        if (!quickDeliveryPending() && version === navigationVersion && !currentSession() && chatPageVisible()
          && current.contentRevision === source.contentRevision && current.attachments === source.attachments) submitQuick?.()
      })
    },
  }
  const newGlobalChat = () => {
    const state = appStore.getState()
    const discussion = activeDiscussion()
    if (discussion || state.currentSessionId) {
      // A global action has no Project scope. Only labeled actions and
      // choices made in the draft can supply a destination.
      newChat()
      return
    }

    const intent = newSession()
    const project = selectableDraftProject(intent?.projectId)
    beginNewDraft()
    // An existing draft can already have an explicit Project, Section, or checkout.
    if (!project && !retainDraft()) setNewSession(null)
    if (!retainDraft() && ((intent && !project) || (project?.new_chat_worktree === true && pickedWorktree()?.projectId === project.id))) {
      setPickedWorkspace(null)
      setPickedWorktree(null)
    }
    openDraft()
  }
  const sessionCreated = (sessionId: string, intent: SectionIntent | null, keepDraft: boolean) => {
    if (!intent) return
    if (!keepDraft && newSession() === intent) setNewSession(null)
    if (intent.sectionId !== undefined) {
      void assignSessionToSection(
        appStore.getState, intent.projectId, sessionId, intent.sectionId, projects()[intent.projectId]?.section,
      ).then((ok) => {
        if (!ok) reportNotice({ text: text("sidebar_sections_save_failed"), error: true })
      }).catch(openError)
    }
  }
  return (
    <div class="chat-layout relative flex h-full min-h-0 flex-col bg-background text-foreground">
      <div role="status" aria-live="polite" class="pointer-events-none fixed inset-x-0 top-0 z-[140]">
        <Show when={connectionLost()}>
          <div class="flex items-center justify-center gap-2 bg-destructive px-3 py-1.5 pt-[max(0.375rem,env(safe-area-inset-top))] text-xs font-medium text-white">
            <WifiOff class="size-3.5 shrink-0" />
            <span>{text("connection_lost_reconnecting_7ea3f97f")}</span>
          </div>
        </Show>
      </div>
      <Show when={props.ownerAccess && capabilities.includes("magpie.handoff.v1")}>
        <Loading fallback={null}><MagpieHandoffNotice visible={!settingsOpen() && !paletteOpen()} onReview={setMagpieStatus} /></Loading>
      </Show>
      <Show when={followupOwner()} keyed>{_owner =>
        <LazyFollowupCenter register={setFollowups} neutral={theme().globalAccentPreset === "neutral"}
          visible={chatPageVisible() && !paletteOpen() && !(mobileSidebar() && sidebarOpen())} />
      }</Show>
      <Show when={projectGoals.panel()} keyed>{panel =>
        <LazyProjectGoals panel={panel} neutral={theme().globalAccentPreset === "neutral"} />
      }</Show>
      <div ref={(element) => { shell = element }} data-slot="chat-shell"
        data-neutral-accent={theme().globalAccentPreset === "neutral" ? "" : undefined} inert={settingsOpen()} aria-hidden={settingsOpen() ? "true" : undefined}
        class={`relative h-full min-h-0 overflow-hidden ${settingsOpen() ? "hidden" : "flex"}`}>
        <Show when={railWidth() > 0}>
          <div class="shrink-0" style={{ width: railWidth() + "px" }}>
            <Loading fallback={null}>
              <CompactNavigation onExpand={() => focusSessionNavigation("sidebar-navigation")}
                onSearch={openPalette} onNew={newGlobalChat} onProjects={openProjects} onSettings={openSettings}
                assistantTitle={displayTitle(chat.chats.find(isDefaultSupervisor))}
                assistantActive={chatPageVisible() && supervisorWorkEnabled()}
                onSupervisor={() => { void select(DEFAULT_SUPERVISOR_SESSION_ID).catch(openError) }}
                ready={chat.booted} />
            </Loading>
          </div>
        </Show>
        <ResizableLayout desktopSidebar={desktopSidebar()} containerWidth={panelWidth()}
          sidebarWidth={{ width: sidebarWidth.width(), setWidth: sidebarWidth.setWidth }}
          dock={projectWork() && projectWorkDocked() ? "project-work" : docked() ? "workbench" : null}
          dockWidth={projectWork()
            ? { width: projectWorkWidth.width(), setWidth: projectWorkWidth.setWidth, reset: projectWorkWidth.reset }
            : { width: workbenchWidth.width(), setWidth: workbenchWidth.setWidth,
              reset: () => workbench.capture().setField("dockWidth", "auto") }}
          suspended={settingsOpen() || paletteOpen()} scopeKey={projectWork()?.id ?? workbench.key()}
          projectWork={<Show when={projectWork()} keyed>{(scope) => (
            <ProjectWorkPane project={projects()[scope.id] ?? null} metadataError={projectWorkError()} docked={projectWorkDocked()}
              sourceSession={chat.currentChat?.config.projectId === scope.id ? currentSession() : null}
              sourceBirth={chat.currentChat?.createdAtExact}
              onPreviewSource={chat.currentChat?.config.projectId === scope.id && capabilities.includes("sessions.file_preview.v1")
                && chat.currentChat?.config.workspacePath === projects()[scope.id]?.project_path
                ? path => { setProjectWork(null); showFile(sessionView(), path) } : undefined}
              onReuseSource={reference => reuseProjectSource(scope.id, reference)}
              onSettings={(tab, trigger) => { selectSettingsTab(tab); showSettings(trigger) }}
              onGoals={projectGoals.forProject(scope.id)}
              ownerAccess={props.ownerAccess} onClose={dismissProjectWork} onOpenSession={openProjectWorkSession}
              initialTicketId={scope.initialTicketId}
              executionSession={scope.executionSession?.id === currentSession() ? scope.executionSession : undefined} />
          )}</Show>}
          sidebar={<Loading fallback={null}><Sidebar
          open={sidebarOpen()} mobile={mobileSidebar()} collapsed={sidebarHidden()} width="100%"
          compactHeaders={!mobileSidebar() && sidebarWidth.width() < 266}
          booted={chat.booted} messageSearchEnabled={messageSearchEnabled}
          categoryBrowsing={categoryBrowsing} quick={quickSupported ? quick : undefined}
          onCategoryTask={(projectId, category) => {
            if (!quickSupported || quick.disabled) return
            chooseQuick(projectId, { kind: "fixed", category })
            beginNewDraft()
            chat.newChat()
            dismissSidebar()
            requestAnimationFrame(() => document.getElementById("lotus-message-input")?.focus())
          }}
          chats={chat.chats} currentSessionId={ledgerOpen() || activeDiscussion() ? null : currentSession()}
          viewingSessionId={ledgerOpen() || activeDiscussion() ? null : viewingSession()}
          discussions={supportsDiscussions() ? {
            bindings: sidebarDiscussions(), selected: discussionId(), onSelect: openDiscussion,
            actions: supportsManagement() ? discussionActions : undefined,
            onMembers: binding => { openDiscussion(binding); setMemberRequest(binding.group_id) },
            isUnread: binding => discussionUnread.status(binding)?.unread ?? false,
            onCreate: () => { dismissSidebar(); setDiscussionSetup({}) },
          } : undefined}
          projects={projects()} sections={sections} ownerAccess={props.ownerAccess} approvalBirths={sidebarApprovals()}
          suspended={settingsOpen() || paletteOpen() || projectsOpen() || !!projectToEdit()}
          isRunning={(entry) => sessionHasLiveWork(entry, executions()[entry.id], backgroundBash())}
          activityUnconfirmed={activityUnconfirmed()}
          onClose={() => setSidebarOpen(false)} onDismiss={dismissSidebar}
          onToggleCollapse={() => {
            uiLayoutStore.getState().setSidebarCollapsed(true)
            requestAnimationFrame(() => sidebarLauncher()?.focus({ preventScroll: true }))
          }}
          onSelect={select} onNewChat={newGlobalChat} onNewProjectChat={newChat}
          onOpenProjectManager={openProjects} onOpenProjectManagerChat={openProjectManagerChat}
          activeProjectWorkId={projectWork()?.id} onOpenProjectWork={openProjectWork}
          onEditProject={setProjectToEdit}
          onOpenWorktrees={() => setWorktreeManager("open")}
          onOpenOnboarding={chat.booted && chatPageVisible() ? () => {
            dismissSidebar()
            setOnboardingVisit((visit) => visit + 1)
            showOnboardingStep("composer")
          } : undefined}
          personalBotEnabled={personalBotEnabled()}
          ledger={ledgerEnabled() ? {active: ledgerOpen(), pending: ledgerPending(), open: showLedger} : undefined}
          onOpenSettings={openSettings} onOpenPalette={openPalette}
          onMoveToSection={(projectId, sessionId, sectionId) => {
            return sections.update(projectId, (previous) =>
              setSessionSection(previous, projectId, sessionId, sectionId, projects()[projectId]?.section),
            ).then((ok) => {
              if (!ok) reportNotice({ text: text("sidebar_sections_save_failed"), error: true })
              return ok
            })
          }}
          onRename={(id, title) => appStore.getState().persistSessionTitle(id, title)}
          onRegenerateTitle={(id) => { void regenerateTitle(id) }}
          titleGenerating={(id) => generatingTitles().has(id)}
          onTogglePin={(entry, onPersisted) => {
            const state = appStore.getState()
            if (notice()?.pin?.id === entry.id) dismissNotice()
            const save = entry.pinned ? state.unpinSession : state.pinSession
            void save(entry.id).then(
              saved => {
                if (saved === true) onPersisted()
                else if (saved === "unconfirmed") {
                  const current = appStore.getState().chats.find(item => item.id === entry.id)
                  if (current && (current.createdAtExact ?? current.createdAt) === (entry.createdAtExact ?? entry.createdAt)) {
                    showPinCheck(current)
                  }
                }
              },
              () => reportNotice({ text: text("sidebar_session_pin_failed"), error: true }),
            )
          }}
          onCopySessionId={copySessionId}
          onClear={setSessionToClear}
          onDelete={deletion.openSingle}
          deletion={deletion}
          onError={openError}
        /></Loading>}
        workbench={<Show when={!activeDiscussion() && (paneOpen() || visibleWorkbenchTools().includes("side-chat"))} fallback={<aside id="right-workbench" hidden />}>
          <Errored fallback={failedWorkbench}><Loading fallback={<aside id="right-workbench" hidden />}>
            <RightWorkbench visible={workbenchVisible()} docked={docked()} expanded={expanded() || !!currentPreview()}
              preview={currentPreview() ? renderPreview : undefined}
              onShowBesideChat={splitCandidate() && !docked() && !expanded() ? () => setSplitVisit(splitCandidate()) : undefined}
              onToggleExpanded={expansionScope() && visibleWorkbenchTab() !== "task-dag" ? toggleExpanded : undefined}
              pageVisible={!settingsOpen() && !projectWork()} width="100%"
              environmentAction={<Show when={canSwitchToEnvironment() && !docked()}>
                <EnvironmentLauncher environment={environment} onSwitch={switchToEnvironment}
                  labeled={visibleTabOrder().length === 0} />
              </Show>}
              activeTab={visibleWorkbenchTab()}
              openToolTabs={visibleWorkbenchTools()}
              workEnabled={supervisorWorkEnabled() || managerWorkProjectId() !== null}
              sideChatEnabled={sideChatScope() !== null}
              sideChat={<Show when={sideChatScope()} keyed>{(scope) =>
                <SideChatPane sourceId={scope.sourceId} scope={scope.key}
                  onActivity={status => {
                    if (sideChatScope() === scope) setSideActivity(status ? { scope, status } : undefined)
                  }}
                  theme={theme().themeMode} onOpenLink={openLink} onPreviewImage={openImagePreview}
                  active={!settingsOpen() && workbenchVisible() && visibleWorkbenchTab() === "side-chat"}
                  intent={sideChatIntent()?.scope === scope ? sideChatIntent() ?? undefined : undefined}
                  onConsumeIntent={(token) => setSideChatIntent((pending) => pending?.scope === scope && pending.token === token ? null : pending)}
                  focusRequest={sideChatFocus()?.scope === scope ? sideChatFocus() ?? undefined : undefined}
                  onConsumeFocusRequest={(token) => setSideChatFocus((pending) => pending?.scope === scope && pending.token === token ? null : pending)}
                  onQuoteToMain={(answer) => quoteToMain(scope, answer)}
                  onRevealSource={(id) => revealSideChatSource(scope, id)} />
              }</Show>}
              work={<Show when={ticketWork.current()} keyed fallback={
                <p class="p-4 text-sm" role="status">{text(!props.ownerAccess ? "supervisor_work_forbidden"
                  : ticketWork.failed() ? "supervisor_work_error" : "supervisor_work_loading")}</p>
              }>{({ Panel, controller }) =>
                <Panel onSelectWork={openTicketWork} selectedWorkId={currentWorkSelection()?.id}
                  onConfigureModel={needsFirstModel() ? openModelSetup : undefined}
                  onManageProjects={props.ownerAccess && !Object.values(projects()).some((project) => project.project_path)
                    ? openProjects : undefined}
                  onShowAll={() => openTicketWork(null)} onReady={() => { requestAnimationFrame(focusWorkPanel) }}
                  onReference={controller.canSendIngress && ticketScope()?.capabilities?.message_references_v1 === true && !ingress.pending
                    ? (request) => {
                        const origin = sessionView()
                        setWorkReference({ scope: origin, request })
                        if (!docked()) workbench.capture().setField("open", false)
                        requestAnimationFrame(() => {
                          if (sessionView() === origin) document.getElementById("lotus-message-input")?.focus()
                        })
                      } : undefined} />
              }</Show>}
              onTabChange={openWorkbenchTab} onToolClose={closeWorkbenchTool}
              tabOrder={workbenchState().order}
              onTabReorder={(order) => workbench.capture().update((state) => ({
                ...state, order: reorderVisibleWorkbenchTabIds(state.order, order),
              }))}
              onRestore={expanded() ? () => setExpandedScope(null) : undefined}
              onClose={() => setPaneOpen(false)}
              focusScopeKey={workbench.key()} getCurrentFocusScope={workbench.key}
              tabDragRef={tabDrag}
              interactionSuspended={settingsOpen() || paletteOpen()}
              browserEnabled={browserEnabled()} browserSessionAvailable={Boolean(currentSession())}
              browserEntryOpen={browserEntryOpen()} browserTabs={browserState()?.tabs}
              activeBrowserTabId={browserState()?.active_tab_id} browserBusy={browser()?.busy || Boolean(browserState()?.pending_dialog)}
              onBrowserActivate={(id) => {
                browserSelectionVersion += 1
                workbench.capture().update((state) => activateWorkbenchTab(state, "browser"))
                resetBrowserEntry(false)
                if (browserState()?.active_tab_id !== id) void browser()?.activateTab(id)
              }}
              onBrowserClose={closeWorkbenchBrowser}
              browser={<Show when={browserEnabled()}>
                <LazyBrowserPaneView sessionId={currentSession()} runtime={browserRuntime}
                  active={!settingsOpen() && workbenchVisible() && workbenchState().tab === "browser"}
                  newTabEntry={browserEntryOpen()} entryDraft={currentBrowserEntry().draft} addressDraftScope={addressScope()}
                  onEntryDraftChange={editBrowserEntry}
                  onNewTabOpened={() => resetBrowserEntry(false)} />
              </Show>}
              inspector={<Inspector open={!settingsOpen() && inspecting()} sessionId={currentSession()}
                managerProjectId={managerWorkProjectId()} onProjectBoard={openManagerProjectWork}
                onProjectSession={(id, projectId) => {
                  if (managerWorkProjectId() === projectId) void select(id, undefined, projectId)
                    .catch(() => reportNotice({ text: text("project_category_session_gone"), error: true }))
                }}
                supervisorTickets={supervisorWorkEnabled() && workBinding() ? tickets() : undefined} onSupervisorTicket={openTicketWork}
                featureTools={sessionFeatures()}
                goalRequest={sectionRequest("goal") ?? sectionRequest("loop") ?? sectionRequest("guide")}
                usageRequest={sectionRequest("usage")}
                onRevealSource={(session, id) => {
                  const visit = sessionView()
                  if (visit.id !== session || appStore.getState().currentSessionId !== session || !chatPageVisible()) return
                  if (!docked()) workbench.capture().setField("open", false)
                  setHistoryReveal({ source: "search", visit, id, token: ++historyRevealToken })
                }}
                workspace={displayWorkspace()} fileChangeGroups={fileChanges()} historyStatus={historyStatus()} status={subagentFileStatus()}
                incomplete={partialChildChanges()} onIncludeChildren={subagentChanges().deferred ? () => setInspectorHistory(sessionView()) : undefined}
                onEditWorkspace={openWorkspacePicker} onOpenReview={openReview} onCopySessionId={copySessionId}
                onSelectActor={selectWorkbenchActor} approvalId={workbenchApproval()?.childId} selectedActorId={workbenchState().subagents.childId} />}
              results={<Show when={visibleWorkbenchTab() === "results" && workbenchVisible() && chatPageVisible() && sessionView()} keyed>{visit =>
                <FileReviewContext value={payload => {
                  if (sessionView() === visit) openReview(sessionFileLocation(payload, displayWorkspace() ?? undefined).id)
                }}>
                  <SessionResults messages={chat.messages} workspace={displayWorkspace() ?? undefined}
                    settled={chat.historyPrecedesNewTurn || (!chat.sending && !chat.currentChat?.isRunning && !transcriptWorkWait(chat).yielded)}
                    theme={theme().themeMode} onOpenLink={openLink} onPreviewImage={openImagePreview}
                    onReveal={id => {
                      if (sessionView() !== visit || !chatPageVisible()) return
                      if (!docked()) workbench.capture().setField("open", false)
                      setHistoryReveal({ source: "search", visit, id, token: ++historyRevealToken })
                    }} />
                </FileReviewContext>
              }</Show>}
              review={<ReviewPane sessionId={currentSession()} groups={fileChanges()}
                seen={reviewVisit().seen} onDiscuss={discussChange}
                workspace={displayWorkspace()} targetFile={workbenchState().reviewTarget}
                request={reviewRequest().sequence} targetChange={reviewRequest().changeId}
                incomplete={partialChildChanges()}
                historyStatus={historyStatus()} status={subagentFileStatus()} />}
              subagents={<SubagentsPane rootId={rootId()} descendantCount={descendants()}
                active={subagentsActive()} approval={workbenchApproval()}
                selection={workbenchState().subagents} readingAnchors={childView().anchors} expandedChildren={childView().expanded}
                theme={theme().themeMode} onOpenLink={openLink} onPreviewImage={openImagePreview}
                onSelectChild={selectWorkbenchActor}
                onShowTree={() => workbench.capture().update((state) => ({
                  ...state, subagents: { ...state.subagents, view: "tree" },
                }))}
                onMissingChild={(id) => workbench.capture().update((state) => state.subagents.childId === id ? {
                  ...state, subagents: { ...state.subagents, childId: null, view: "tree" },
                } : state)}
                onExpandedChange={(branchExpansion) => workbench.capture().update((state) => ({
                  ...state, subagents: { ...state.subagents, branchExpansion },
                }))} />}
              taskDag={dagSession() ? () => <SessionTaskDag sessionId={dagSession()!} expanded={expanded()}
                selections={taskSelections} scopeKey={workbench.key()}
                request={taskRequest()?.visit === sessionView() ? taskRequest() : undefined}
                onRequestHandled={handled => setTaskRequest(current => current === handled ? undefined : current)}
                onToggleExpanded={expansionScope() ? toggleExpanded : undefined} /> : undefined} />
          </Loading></Errored>
        </Show>}>
        <Show when={discussionId()} keyed>
          {groupId => <Show when={discussionBindings().find(entry => entry.group_id === groupId)}>{binding => (
            <Show when={binding().member.id} keyed>{readerId => (
              <Loading fallback={<div class="flex flex-1 items-center justify-center text-sm text-muted-foreground" role="status">{text("discussion_loading")}</div>}>
                <DiscussionChannel binding={binding()} readerId={readerId} drafts={discussionDrafts} guestAccess={supportsDiscussionGuests()}
                  actions={supportsManagement() ? discussionActions : undefined}
                  membersRequested={memberRequest() === groupId} onMembersOpened={() => setMemberRequest(null)}
                  multipleMentions={supportsMultipleDiscussionMentions()} menu={!desktopSidebar()}
                  reading={tracksDiscussionRead() ? {
                    tracked: !!discussionUnread.status(binding()),
                    unread: discussionUnread.status(binding())?.unread ?? false,
                    hasEarlierGap: discussionUnread.status(binding())?.hasEarlierGap ?? false,
                    visible: discussionVisible(),
                    onDisplayed: (visible, own) => discussionUnread.recordDisplayed(binding(), visible, own),
                    onMarkRead: (fetchedTail) => discussionUnread.markRead(binding(), fetchedTail),
                  } : undefined}
                  menuRef={button => { discussionLauncher = button }} onOpenSidebar={() => focusSessionNavigation("sidebar-navigation")}
                  sendSignal={discussionSendController.signal}
                  ownsSendScope={() => discussionBindings().find(entry => entry.group_id === groupId)?.member.id === readerId}
                  onAddMember={() => setDiscussionSetup({ binding: binding() })}
                  onEditMember={member => setDiscussionSetup({ binding: binding(), member })}
                  onBindingChange={saveDiscussionBinding}
                  onOpenMemberSession={link => {
                    void openRecordedSession(link.session_id, link.session_birth, "discussion_session_unavailable").catch(openError)
                  }} />
              </Loading>
            )}</Show>
          )}</Show>}
        </Show>
        <Show when={ledgerEnabled() && chat.booted}>
          <Loading fallback={null}><LedgerPage open={ledgerOpen()} projects={projects()}
            menu={!desktopSidebar()} menuRef={button => { ledgerLauncher = button }}
            onMenu={() => focusSessionNavigation("sidebar-navigation")} onPending={setLedgerPending}
            onOpen={showLedger} onClose={() => { navigationVersion += 1; setLedgerOpen(false) }}
            sessionTitle={id => displayTitle(chat.chats.find(c => c.id === id))}
            onSession={async id => {
              const initial = appStore.getState()
              if (!selectSessionById(id)(initial) && id !== DEFAULT_SUPERVISOR_SESSION_ID) {
                const version = ++navigationVersion
                const restored = await initial.restoreSession(id)
                if (version !== navigationVersion || !ledgerOpen() || settingsOpen()
                  || initial.currentSessionId !== appStore.getState().currentSessionId) return
                if (!restored) throw new Error(text("session_content_search_message_unavailable"))
              }
              await select(id)
            }} /></Loading>
        </Show>
        <main class={`relative min-h-0 min-w-0 flex-col ${ledgerOpen() || activeDiscussion() || projectWorkFull() ? "hidden" : "flex flex-1"}`}
          inert={ledgerOpen() || !!activeDiscussion() || projectWorkFull()} data-conversation-focus={focused() ? "" : undefined}
          onDragOver={(event) => {
            const transfer = event.dataTransfer
            if (!transfer?.types.includes("Files")) return
            event.preventDefault()
            // File contents are protected until drop, and some drags omit MIME types.
            const files = Array.from(transfer.items).filter((item) => item.kind === "file")
            const acceptsImages = !files.length || files.some((file) => !file.type || file.type.startsWith("image/"))
            transfer.dropEffect = acceptsImages ? "copy" : "none"
            setImageDropActive(acceptsImages)
          }}
          onDragLeave={(event) => {
            if (!(event.relatedTarget instanceof Node) || !event.currentTarget.contains(event.relatedTarget)) clearImageDrop()
          }}
          onDrop={(event) => {
            clearImageDrop()
            const transfer = event.dataTransfer
            if (!transfer?.types.includes("Files")) return
            event.preventDefault()
            if (transfer.files.length) addDroppedImages?.(transfer.files)
          }}>
          <Show when={sessionDrop.active() || imageDropActive()}>
            <DropHint inset label={text(sessionDrop.active() ? "drop_to_open_session" : "drop_to_add_images_6ccb05f2")} />
          </Show>
          <Show when={focused()}>
            <Button data-exit-focus="" variant="ghost" size="sm" class="mx-3 mt-2 self-end text-xs text-muted-foreground"
              aria-keyshortcuts="Escape" onClick={toggleFocus}>
              <Minimize class="size-3.5" />{text("conversation_exit_focus")}
            </Button>
          </Show>
          <header role="banner" data-compact-header={compactHeader() ? "" : undefined}
            class={cn("flex min-h-14 min-w-0 shrink-0 items-center gap-1 px-2 py-2 md:min-h-[60px] md:px-4",
            focused() && "hidden", showHome() ? "text-muted-foreground" : "border-b")}>
            <Button ref={(element) => { chatLauncher = element }} variant="ghost" size="icon" class={desktopSidebar() ? "hidden" : ""}
              aria-label={text("menu_4ce4cafd")} title={text("menu_4ce4cafd")} aria-controls={mobileSidebar() ? "sidebar-panel" : undefined}
              aria-expanded={mobileSidebar() ? (sidebarOpen() ? "true" : "false") : undefined}
              onClick={() => focusSessionNavigation("sidebar-navigation")}>
              <PanelLeftOpen class="size-4" />
            </Button>
            <Show when={!compactHeader() && currentSession()}>
              <Button size={headerWorkspace() ? "sm" : "icon"} variant="ghost" title={displayWorkspace() ?? undefined}
                class="max-w-36 gap-1.5 text-muted-foreground" aria-label={text("select_working_directory_18240aa3")} onClick={openWorkspacePicker}>
                <FolderClosed class="size-4 shrink-0" />
                <Show when={headerWorkspace()}>{(path) =>
                  <span class="truncate">{environmentPathName(path())}</span>
                }</Show>
              </Button>
            </Show>
            <Show when={currentSession() && headerWorkspace()}><span aria-hidden="true" class="text-muted-foreground/50">/</span></Show>
            <div class={compactHeader() ? "flex min-w-0 flex-1 flex-col gap-0.5" : "flex min-w-0 flex-1 items-center gap-2"}>
              <h1 ref={element => { sessionHeading = element; animateTitle(element) }} data-session-title="" tabindex={-1} title={displayTitle(chat.currentChat)} aria-label={personalBot() ? chatTitle() : undefined} class={cn("min-w-0 flex-1 truncate px-1", showHome() ? "text-sm font-medium" : "text-base font-semibold")}>
                <Show when={personalBot()} fallback={chatTitle()}>{actions =>
                  <Errored fallback={chatTitle}>
                    <Loading fallback={chatTitle()}><PersonalBotMenu name={chatTitle()} actions={actions()} /></Loading>
                  </Errored>
                }</Show>
              </h1>
              <Show when={compactHeader() && currentSession() && displayWorkspace()}>{(path) =>
                <span class="flex min-w-0 items-center gap-1 px-1 text-xs text-muted-foreground" title={path()}>
                  <FolderClosed aria-hidden="true" class="size-3 shrink-0" />
                  <span class="truncate">{environmentPathName(path())}</span>
                </span>
              }</Show>
              <Show when={categoryBrowsing && chat.currentChat?.kind === "root" && chat.currentChat.category !== undefined && chat.currentChat}>{(root) => {
                const path = () => {
                  const id = root().config.projectId
                  const project = id ? projects()[id]?.name ?? text("unknown_project_9714067d") : text("unassigned_52496e5a")
                  return project + " / " + (root().category ?? text("project_category_none"))
                }
                return <span class="min-w-0 truncate text-xs text-muted-foreground" style={{ "max-width": compactHeader() ? "100%" : "50%" }} title={path()}>{path()}</span>
              }}</Show>
              <Show when={projectDream.running}>
                <span role="status" class="min-w-0 truncate text-xs text-muted-foreground" title={text("project_dream_running")}>
                  {text("project_dream_running")}
                </span>
              </Show>
              <Show when={remotePlacement()}>{(placement) => (
                <Badge variant="outline" class={`${compactHeader() ? "max-w-full self-start" : "max-w-[min(9rem,50%)]"} min-w-0 shrink border-transparent bg-blue-500/15 px-1.5 font-normal text-blue-600 dark:text-blue-400`}
                  title={text("running_on_caee1687", { v0: placement().kind, v1: placement().host })}>
                  <Dynamic component={placement().kind === "ssh" ? Server : placement().kind === "docker" ? Container : Monitor}
                    class="shrink-0" aria-hidden="true" />
                  <span class="min-w-0 truncate">{placement().kind} · {placement().host}</span>
                </Badge>
              )}</Show>
            </div>
            <Show when={!focused() && sessionFeatures()?.sessionId === currentSession() &&
              (goal() || sessionFeatures()?.loop.snapshot?.loop) && currentSession()} keyed>{id =>
              <Loading fallback={null}>
                <SessionFeatureStatus sessionId={id} tools={sessionFeatures()!} goal={goal()}
                  tasks={taskList()} unconfirmed={activityUnconfirmed()}
                  onOpen={section => { if (currentSession() === id) openInspectorSection(section) }} />
              </Loading>
            }</Show>
            <Show when={props.ownerAccess && !settingsOpen() && chat.currentChat?.id === currentSession()
              && chat.currentChat?.createdByScheduleId} keyed>{(scheduleId) =>
              <ScheduleHistory scheduleId={scheduleId}
                onOpenRun={(id, messageId) => { void select(id, messageId, undefined, scheduleId).catch(openError) }} />
            }</Show>
            <div ref={setFollowMount} class="shrink-0 empty:hidden" />
            <Show when={currentSession() && wideHeader() && !workbenchVisible() && !projectWork()}>
              <Button size="sm" variant="ghost" class="gap-1.5 text-muted-foreground"
                onClick={event => openHeaderWorkbench(event, () => openWorkbenchTab("results"))}>
                <ChartColumn class="size-4" />{text("workbench_results")}
              </Button>
            </Show>
            <Show when={sideChatScope()}>
              <Button size="icon" variant="ghost" title={text("side_chat_open")} aria-label={text("side_chat_open")}
                onClick={() => openSideChat()}>
                <MessageSquarePlus class="size-4" />
              </Button>
            </Show>
            <Show when={supervisorWorkEnabled()}>
              <Show when={workBinding()} keyed fallback={workTabButton()}>
                <Errored fallback={workTabButton}>
                  <Loading fallback={<span class="size-9 shrink-0" role="status" aria-label={text("supervisor_work_loading")} />}>
                    <SupervisorOverview controller={tickets()!} onSelectWork={openTicketWork} name={chatTitle()}
                      running={Boolean(chat.currentChat && sessionHasLiveWork(chat.currentChat, executions()[chat.currentChat.id], backgroundBash()))} />
                  </Loading>
                </Errored>
              </Show>
            </Show>
            <Show when={managerWorkProjectId()}>
              <Show when={!projectWork() && projectGoals.forProject(managerWorkProjectId()!)}>{open =>
                <GoalButton open={open()} compact={compactHeader()} />
              }</Show>
              <Button size="icon" variant="ghost" title={text("supervisor_work_tab")} aria-label={text("supervisor_work_tab")}
                aria-controls="project-work-pane" aria-expanded={projectWork()?.id === managerWorkProjectId() ? "true" : "false"}
                onClick={(event) => openManagerProjectWork(event.currentTarget)}>
                <ListChecks class="size-4" />
              </Button>
            </Show>
            <Show when={currentSession() && !compactHeader() && !projectWork()}>
              <Button data-enter-focus="" size="icon" variant="ghost" title={text("conversation_focus")}
                aria-label={text("conversation_focus")} onClick={toggleFocus}><Maximize class="size-4" /></Button>
            </Show>
            <Show when={currentSession()}>
              <EnvironmentLauncher environment={environment}
                onSwitch={canSwitchToEnvironment() && docked() ? switchToEnvironment : undefined} />
              <Show when={!agentsInMenu()}>
                <Button size="icon" variant="ghost" title={text("open_subagent_tree")}
                  aria-label={text("open_subagent_tree")} onClick={(event) => openHeaderWorkbench(event, openSubagentTree)}>
                  <Bot class="size-4" />
                </Button>
              </Show>
            </Show>
            <Show when={currentSession()} keyed>{(id) => (
              <DropdownMenu>
                <DropdownMenuTrigger title={text("more_38844b13")} aria-label={text("more_38844b13")} class="rounded-md p-2 hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring">
                  <MoreHorizontal class="size-4" />
                </DropdownMenuTrigger>
                <DropdownMenuContent class="min-w-44" onCloseAutoFocus={(event: Event) => {
                  // Resizing the chat can refocus a menu item until the menu has
                  // closed. Hand off then, unless the user already moved on.
                  if (!focused() || !focusVisit()?.fromMenu || currentSession() !== id || !chatPageVisible()) return
                  event.preventDefault()
                  if (document.activeElement === document.body || document.activeElement?.closest('[role="menu"]')) {
                    shell.querySelector<HTMLElement>("[data-exit-focus]")?.focus({ preventScroll: true })
                  }
                }}>
                  <Show when={environment.preference() !== "auto"}>
                    <DropdownMenuItem onSelect={() => { if (currentSession() === id) environment.restoreAutomaticLayout() }}>
                      <Monitor />{text("environment_restore_automatic_layout")}
                    </DropdownMenuItem>
                  </Show>
                  <Show when={compactHeader()}>
                    <DropdownMenuItem title={displayWorkspace() ?? undefined} onSelect={openWorkspacePicker}>
                      <FolderClosed />{text("select_working_directory_18240aa3")}
                    </DropdownMenuItem>
                    <Show when={!projectWork()}>
                      <DropdownMenuItem onSelect={() => setFocusVisit({ session: sessionView(), fromMenu: true })}>
                        <Maximize />{text("conversation_focus")}
                      </DropdownMenuItem>
                    </Show>
                  </Show>
                  <Show when={taskList().length > 0}>
                    <DropdownMenuItem onSelect={() => openWorkbenchTab("task-dag")}>
                      <Workflow />{text("session_task_dag_open")}
                    </DropdownMenuItem>
                  </Show>
                  <Show when={agentsInMenu()}>
                    <DropdownMenuItem onSelect={openSubagentTree}>
                      <Bot />{text("open_subagent_tree")}
                    </DropdownMenuItem>
                  </Show>
                  <DropdownMenuItem onSelect={() => openWorkbenchTab("results")}>
                    <ChartColumn />{text("workbench_results")}
                  </DropdownMenuItem>
                  <Show when={compactHeader() || taskList().length || agentsInMenu()}><DropdownMenuSeparator /></Show>
                  <Show when={workExecutionSession()}>
                    <DropdownMenuItem onSelect={() => {
                      const target = workExecutionSession()
                      if (target?.id === id) openProjectWork(target.projectId, { executionSession: target })
                    }}>
                      <ListChecks />{text("project_work_bind_session")}
                    </DropdownMenuItem>
                  </Show>
                  <Show when={!chat.currentChat?.localTextChat}>
                    <DropdownMenuItem onSelect={() => { if (chat.currentChat?.id === id) setSessionToClear(chat.currentChat) }}>
                      <RotateCcw />{text("conversation_clear_action")}
                    </DropdownMenuItem>
                  </Show>
                  <Show when={projectDream.sessionId === id}>
                    <DropdownMenuItem disabled={projectDream.running} onSelect={() => { void projectDream.run(id) }}>
                      <Sparkles />{text(projectDream.running ? "project_dream_running" : "project_dream_run")}
                    </DropdownMenuItem>
                  </Show>
                  <Show when={!chat.currentChat?.localTextChat}>
                    <DropdownMenuItem onSelect={() => { if (currentSession() === id) setWorkflowSession({ id }) }}>
                      <BookText />{text("workflow_run_title")}
                    </DropdownMenuItem>
                  </Show>
                  <Show when={chat.messages.length !== 0}>
                    <DropdownMenuItem disabled={conversationExport.busy()} onSelect={() => exportConversation("markdown")}>
                      <Download />{text("export_as_markdown_ac8b027c")}
                    </DropdownMenuItem>
                    <DropdownMenuItem disabled={conversationExport.busy()} onSelect={() => exportConversation("pdf")}>
                      <FileDown />{text("export_as_pdf_e42c8735")}
                    </DropdownMenuItem>
                  </Show>
                </DropdownMenuContent>
              </DropdownMenu>
            )}</Show>
            <Show when={currentSession() || workbenchState().open}>
              <Button ref={(element) => { workbenchLauncher = element }} size="icon" variant="ghost"
                aria-label={workbenchLauncherLabel()} title={workbenchLauncherLabel()}
                aria-expanded={workbenchVisible() ? "true" : "false"} aria-controls="right-workbench"
                onClick={() => {
                  if (environmentFromWorkbench()) { returnToWorkbench(); return }
                  const open = !workbenchVisible()
                  setEnvironmentHandoff(undefined)
                  setProjectWork(null)
                  setPaneOpen(open)
                }}>
                <Show when={workbenchVisible()} fallback={<PanelRightOpen />}><PanelRightClose /></Show>
              </Button>
            </Show>
          </header>
          <Show when={chat.currentChat?.id === currentSession() && chat.currentChat?.parentSessionId} keyed>
            {(parentId) => <button type="button" onClick={() => {
              const child = chat.currentChat
              if (child?.id === appStore.getState().currentSessionId && child?.parentSessionId === parentId) {
                void select(parentId).catch(openError)
              }
            }} class="flex w-full shrink-0 items-center gap-1.5 border-b bg-muted/40 px-3 py-1.5 text-xs font-medium text-muted-foreground hover:text-foreground">
              <ChevronLeft class="size-3.5" aria-hidden="true" />{text("subagent_back_to_parent_session_5f5fc758")}
            </button>}
          </Show>
          <div data-chat-layout="" ref={environment.bindLayout} class="@container/chat relative flex min-h-0 min-w-0 flex-1 flex-col">
          <div data-chat-body="true" data-session-drop-target="main" ref={sessionDrop.bindTarget} class="flex min-h-0 min-w-0 flex-1 flex-col"
            style={{
              "--chat-environment-inset": `${environment.reservedWidth()}px`,
              "padding-inline-end": "var(--chat-environment-inset)",
              transition: environment.sideBySide() ? "--chat-environment-inset 200ms ease-out" : undefined,
            }}>
          <Show when={!showHome()} fallback={
            <Show when={chat.booted && !reviewingImages()} fallback={
              <div class="flex flex-1 items-center justify-center text-sm text-muted-foreground">
                <Show when={reviewingImages()}>{text("handoff_unsent")}</Show>
              </div>
            }>
              <Loading fallback={null}>
                <HomeDashboard registerActions={setHomeActions} chats={chat.chats} hasDraft={hasNewChatText()}
                  pauseSuggestions={!chatPageVisible() || sidebarOpen() || paletteOpen() || projectsOpen() || !!visibleOnboardingStep() || hasDraftImages()}
                  onOpenSession={(id) => { void select(id).catch(openError) }}
                  onPickTemplate={(prefill) => { appStore.getState().setInputContent("", prefill); focusComposer() }} onDescribeTask={focusComposer} />
              </Loading>
            </Show>
          }>
          {/* Anchor the narrow overlay to the transcript so a growing draft stays accessible. */}
          <div class={environment.sideBySide() ? "contents" : "relative flex min-h-0 min-w-0 flex-1 flex-col"}>
          <Show when={currentSession()}>
            <EnvironmentCard environment={environment} workspace={displayWorkspace()}
              projectName={projects()[chat.currentChat?.config?.projectId ?? ""]?.name} placement={chat.currentChat?.placement}
              changes={fileChangeSummary()} sources={environmentSources()} hasUnreadEarlier={prefix().hasUnreadEarlier}
              historyStatus={historyStatus()} onRetryHistory={prefix().retry}
              subagentStatus={subagentFileStatus()} onOpenReview={openEnvironmentReview} onPreviewImage={openImagePreview}
              onReturnToWorkbench={environmentFromWorkbench() ? returnToWorkbench : undefined} />
          </Show>
          <Show when={sessionView()} keyed>{(session) => (
            <FilePreviewContext value={path => showFile(session, path)}>
            <FileReviewContext value={(payload) => {
              if (session.id && sessionView() === session) openReview(sessionFileLocation(payload, displayWorkspace() ?? undefined).id)
            }}>
            <TaskSource value={{
              items: () => session.id && sessionView() === session && dagSession() === session.id ? taskList() : undefined,
              review: taskReview, requests: taskRequests,
              sessionId: () => sessionView() === session && chat.currentSessionId === session.id ? session.id ?? undefined : undefined,
              onDraft: (content) => {
                const id = session.id
                const store = appStore.getState()
                if (!id || sessionView() !== session || !chatPageVisible() || store.currentSessionId !== id || !content.trim()) return
                const draft = store.getInputState(id)
                const value = draft.content ? draft.content + "\n\n" + content : content
                if (store.setInputContentIfRevision(id, draft.contentRevision, value)) focusComposer()
              },
            }}>
            <Loading fallback={<div class="min-h-0 flex-1" aria-busy="true" />}>
            <ChatViewport chat={chat} outgoing={ingress.outbox.visible()} guidanceQueue={guidanceQueue} workspace={displayWorkspace()}
              emptyContent={personalBot() && <Show when={!runTimeline().length && !supervisorApprovals.entries().length && personalBot()}>
                {actions => <Errored fallback={() => null}>
                  <Loading fallback={null}><PersonalBotHome actions={actions()} /></Loading>
                </Errored>}
              </Show>}
              activityMount={chatPageVisible() ? composerMounts()?.activity : undefined}
              followMount={sessionFeatures()?.sessionId && wideHeader() && !focused() ? followMount() : undefined}
              workSummary={actors => <Show when={session.id && chat.currentChat?.id === session.id &&
                (hasWork() || actors.hasChildren())}>
                <Loading fallback={null}>
                  <ConversationWork progressMount={chatPageVisible() ? composerMounts()?.progress : undefined}
                    tasks={taskList()} changes={fileChangeSummary()} agents={agentCount()}
                    snapshot={actors.progressSnapshot()} agentsUnconfirmed={actors.unconfirmed()} agentsMotionReady={actors.motionReady()}
                    sideChat={sideStatus()} pressure={pressure()} workflow={workflow()}
                    watchWorkflow={chatPageVisible() && !workflowSession()}
                    onWorkflowUpdate={(id, run) => {
                      if (sessionView() === session && !workflowSession() && workflow()?.run_id === id) setObservedRun(run)
                    }}
                    onActivity={(kind, event) => {
                      if (sessionView() !== session) return
                      if (event.detail === 0) measureContainerWidth()
                      if (kind === "side-chat" && sideStatus()) openSideChat()
                      if (kind === "usage" && pressure() !== null) openInspectorSection("usage")
                      const run = workflow()
                      if (kind === "workflow" && run) setWorkflowSession({ id: run.session_id, runId: run.run_id })
                    }}
                    goal={inlineGoal()} work={featuredWork()} selectedWork={currentWorkSelection()?.id}
                    onOpenWork={id => {
                      if (sessionView() === session && featuredWork()?.ticket.id === id) openTicketWork(id)
                    }}
                    partial={fileChanges().some(group => group.truncated) || prefix().hasUnreadEarlier || subagentChanges().deferred || subagentChanges().loading ||
                      subagentChanges().unavailable || subagentChanges().truncated}
                    focused={focused()} activeTab={workbenchVisible() ? visibleWorkbenchTab() : null}
                    unconfirmed={activityUnconfirmed()} onOpen={(tab, event, id) => {
                      if (sessionView() !== session) return
                      if (event.detail === 0) measureContainerWidth()
                      if (tab === "review") openReview()
                      else if (tab === "subagents") {
                        if (!id) openSubagentTree()
                        else if (actors.progressSnapshot()?.nodes.some(node => node.role === "child" && node.actor_id === id)) selectWorkbenchActor(id)
                      } else if (tab === "inspector") openInspectorSection("goal")
                      else if (dagSession() === session.id && (!id || taskList().some(item => item.id === id))) {
                        setTaskRequest({ visit: session, id: id ?? null })
                        openWorkbenchTab(tab)
                      }
                    }} />
                </Loading>
              </Show>}
              activityUnconfirmed={activityUnconfirmed()}
              canWithdrawGuidance={!composerUsesSemanticIngress()} theme={theme().themeMode}
              canRetryAnswer={!composerUsesSemanticIngress() && !needsModelSetup() && !guidanceQueue.busy && !guidanceQueue.hasUnconfirmed}
              onAnswerRetryFocus={() => document.getElementById("lotus-message-input")?.focus({ preventScroll: true })}
              pageVisible={chatPageVisible()} onOpenActor={selectWorkbenchActor}
              onOpenLink={openLink} onPreviewImage={openImagePreview}
              rootAuthority={rootAuthority} onMessageNotice={reportMessageNotice}
              onForking={(active) => setForking((previous) => active ? session : previous === session ? null : previous)}
              attachments={[...runTimeline(), ...(supervisorWorkEnabled() ? supervisorApprovals.entries().map((entry) => ({
                key: entry.key, afterMessageId: entry.afterMessageId,
                render: () => {
                  const latest = () => supervisorApprovals.entries().find((item) => item.key === entry.key) ?? entry
                  return <SupervisorApprovalEntry entry={latest()} onRefresh={supervisorApprovals.refresh}
                    onDecide={(choice) => supervisorApprovals.decide(latest(), choice)} onOpenSession={openRecordedSession} />
                },
              })) : [])]}
              onAskSideChat={sideChatScope() ? (quote) => openSideChat({ quote }) : undefined}
              revealMessage={currentHistoryReveal()}
              onMissingRevealedMessage={() => reportNotice({
                text: text(currentHistoryReveal()?.source === "search"
                  ? "session_content_search_message_unavailable" : "side_chat_source_unavailable"),
                error: false,
              })}
              followRequest={followRequest()?.view === session ? followRequest() : null}
              initialReadingAnchor={session.id ? readingAnchors.get(session.id) : undefined}
              onReadingAnchor={(anchor) => {
                if (!session.id) return
                if (anchor) readingAnchors.set(session.id, anchor)
                else readingAnchors.delete(session.id)
              }} />
            </Loading>
            </TaskSource>
            </FileReviewContext>
            </FilePreviewContext>
          )}</Show>
          </div>
          </Show>
          <Show when={currentSession()} keyed>
            {(sessionId) => <SessionVersionMigrationGate sessionId={sessionId} state={chat.executionCompatibility} />}
          </Show>
          <Show when={showHome() && needsFirstModel() && visibleOnboardingStep() !== "conversation"}>
            <div class="chat-column flex shrink-0 items-center justify-between gap-3 border-t py-2">
              <p class="text-sm text-muted-foreground">
                {text(verification.pending() && providerSettings()?.defaults?.chat
                  ? "model_probe_unconfirmed" : "model_setup_for_first_message")}
              </p>
              <Button size="sm" onClick={openModelSetup}>{text("model_setup_open")}</Button>
            </div>
          </Show>
          <Show when={visibleOnboardingStep()}>
            {(step) => <Onboarding step={step()} composerReady={composerReady()} hasSession={Boolean(currentSession())}
              needsModelSetup={Boolean(needsFirstModel())} onConfigureModel={openModelSetup}
              onShowComposer={() => {
                setOnboardingStep("conversation")
                focusComposer()
              }}
              onShowNewSession={() => focusSessionNavigation("sidebar-new-session")}
              onNext={() => showOnboardingStep("sessions")}
              onShowSessions={() => {
                dismissOnboarding()
                focusSessionNavigation("sidebar-navigation")
              }}
              onSkip={() => {
                dismissOnboarding()
                sessionHeading.focus({ preventScroll: true })
              }} />}
          </Show>
          <Show when={!currentSession() && !selectedWorktreePath() && draftProject()?.project_path}>{(path) =>
            <div class="chat-column px-2 pb-1 text-xs text-muted-foreground">
              <Show when={path().length > 36} fallback={<p class="break-all">{text("project_creation_directory", { path: path() })}</p>}>
                <details class="max-w-full">
                  <summary title={path()} class="flex w-fit max-w-full cursor-pointer items-center gap-1 rounded-md py-1">
                    <FolderClosed aria-hidden="true" class="size-3.5 shrink-0" />
                    <span class="truncate">{text("project_creation_directory", { path: "…/" + path().split(/[\\/]/).filter(Boolean).slice(-2).join("/") })}</span>
                  </summary>
                  <code class="block max-h-16 select-text overflow-y-auto break-all">{path()}</code>
                </details>
              </Show>
            </div>
          }</Show>
          <Show when={conversationExport.state()} keyed>{(job) => (
            <div data-conversation-export="" class="pointer-events-none absolute inset-x-0 top-3 z-20 flex justify-center px-3"
              style={{ "inset-inline-end": "var(--chat-environment-inset)" }}>
              <Show when={job.notice} fallback={
                <div class="pointer-events-auto flex items-center gap-2 rounded-2xl border bg-card px-3 py-2 text-sm shadow-sm">
                  <Loader2 aria-hidden="true" class="size-4 shrink-0 animate-spin text-primary" />
                  <span role="status" aria-atomic="true">{text("conversation_export_busy", { format: job.format })}</span>
                  <Button size="sm" variant="ghost" onClick={() => { conversationExport.dismiss(); restoreNoticeFocus() }}>
                    {text("conversation_export_cancel")}
                  </Button>
                </div>
              }>{(notice) => <ToastCard notice={notice()} onDismiss={conversationExport.dismiss} onRestoreFocus={restoreNoticeFocus} />}</Show>
            </div>
          )}</Show>
          <Show when={recoveryNotice()} keyed>{(recovery) => (
            <div class="chat-column flex shrink-0 justify-center">
              <ToastCard notice={recovery} onDismiss={dismissNotice} onRestoreFocus={restoreNoticeFocus} />
            </div>
          )}</Show>
          <Show when={ticketWork.failed()}>
            <div role="alert" class="chat-column flex shrink-0 items-center justify-center gap-2 text-sm">
              {text("supervisor_work_error")}
              <Button size="sm" variant="outline" data-testid="chat-ticket-retry" onClick={ticketWork.retry}>
                {text("retry_b8784c8d")}
              </Button>
            </div>
          </Show>
          <ComposerPanel previewSupported={props.ownerAccess && capabilities.includes("sessions.file_preview.v1")}
            desktopDrafts={desktopDrafts} onRecoveredMessage={(id, message) => { void select(id, message).catch(openError) }}
            imageHandoff={imageHandoff()} onMoveImages={moveImages} onReturnImages={returnImages}
            home={showHome() && !reviewingImages() ? homeActions() : undefined} chat={chat} running={composerRunning()} guidanceQueue={guidanceQueue}
            inputId="lotus-message-input" workspacePath={displayWorkspace()} worktreeRootRevision={worktreeRootRevision()}
            setupNeedsModel={!currentSession() && Boolean(needsFirstModel())}
            projectId={!currentSession() && !imageHandoff() ? newSession()?.projectId ?? null : null} onSelectProject={selectDraftProject}
            quick={!currentSession() && !imageHandoff() && quickSupported && newSession()?.quick && !quick.deliveryPending ? quick : undefined}
            onQuickBusy={setQuickBusy} registerQuick={(send) => { submitQuick = send }}
            onOpenWorkspacePicker={openWorkspacePicker}
            pageVisible={chatPageVisible()}
            selectedWorktreePath={reviewingImages() ? null : selectedWorktreePath()} draftEpoch={draftEpoch()} navigationVersion={() => navigationVersion}
            rootAuthority={rootAuthority} ingress={ingress} semantic={composerUsesSemanticIngress()}
            draftRecoveryMode={supervisorWorkEnabled() || ingress.pending || ticketScope() ? "work" : !ticketWork.negotiated() ? "unresolved" : "ordinary"}
            reference={ticketReference()} onClearReference={() => setWorkReference(null)} canSendIngress={tickets()?.canSendIngress ?? false}
            onOpenGoal={(id) => { if (id === currentSession()) openInspectorSection("goal") }}
            registerFeatures={setSessionFeatures} registerProgress={setComposerMounts}
            onOpenFeature={(id, page) => { if (id === currentSession()) openInspectorSection(page) }}
            onOpenUsage={(id) => { if (id === currentSession()) openInspectorSection("usage") }}
            onOpenWorkflowRuns={(id) => { if (id === currentSession()) setWorkflowSession({ id }) }}
            onOpenSideChat={sideChatScope() ? openSideChat : undefined}
            registerImageDrop={(handler) => { addDroppedImages = handler }}
            onEditorChange={setComposerEditor}
            onSubmitMessage={() => {
              if (!settingsOpen()) setFollowRequest({ view: sessionView() })
            }}
            onModelFailureChange={(active) => { modelFailureScope = active ? sessionView() : null }}
            onPreviewImage={openImagePreview} onAttachmentsChange={setDraftAttachments} captureSessionCreated={() => {
              const intent = currentSession() ? null : newSession()
              const revision = appStore.getState().getInputState("").contentRevision
              const guideAtSubmission = visibleOnboardingStep() && guideNeedsFirstMessage() ? onboardingVisit() : null
              return (id, keepDraft, preparedPath) => {
                const state = appStore.getState()
                const edited = state.getInputState("").contentRevision !== revision
                sessionCreated(id, intent, keepDraft ?? (edited && state.currentSessionId !== id))
                if (preparedPath && state.currentSessionId === id) {
                  reportMessageNotice({ text: text("chat_worktree_created", { path: preparedPath }), error: false, ifVacant: true })
                }
                if (guideAtSubmission === onboardingVisit() && guideNeedsFirstMessage() && currentSession() === id) {
                  setOnboardingStep("sessions")
                }
              }
            }} />
          </div>
          </div>
        </main>
        </ResizableLayout>
      </div>
      <Show when={settingsOpen()}>
        <SettingsFrame onClose={closeSettings}>
          <Errored fallback={() => (
            <div role="alert" class="flex min-h-0 flex-1 flex-col items-center justify-center gap-3 p-6 text-center">
              <h2>{text("could_not_load_settings_05a4babd")}</h2>
              <p class="text-sm text-muted-foreground">{text("settings_code_could_not_be_loaded_chat_is_still_availab_05bc021f")}</p>
            </div>
          )}>
            <Loading fallback={<p role="status" class="px-4 py-3">{text("loading_settings_69ede7ee")}</p>}>
              <SettingsLeaveContext value={settingsLeave}>
                <MagpieStatus value={magpieStatus}>
                  <ModelVerificationContext value={verification}>
                    <SkillDraftContext value={skillDraft}>
                      <SettingsPage ownerAccess={props.ownerAccess} tab={settingsTab()} onTabChange={selectSettingsTab}
                        onModelReady={() => { if (openedForModelSetup) closeSettings() }} />
                    </SkillDraftContext>
                  </ModelVerificationContext>
                </MagpieStatus>
              </SettingsLeaveContext>
            </Loading>
          </Errored>
        </SettingsFrame>
      </Show>
      <Show when={!settingsOpen() && workflowSession()?.id === currentSession() && workflowSession()} keyed>
        {(intent) => <Loading fallback={null}>
          <WorkflowRunsDialog sessionId={intent.id} sessionTitle={displayTitle(chat.currentChat) ?? intent.id}
            initialRunId={intent.runId}
            onProgress={run => {
              if (workflowSession() !== intent || currentSession() !== intent.id) return
              const previous = workflow()
              if (previous && run?.run_id === previous.run_id && run.last_sequence < previous.last_sequence) return
              setObservedRun(run)
            }}
            projectId={chat.currentChat?.config?.projectId}
            projectName={projects()[chat.currentChat?.config?.projectId ?? ""]?.name}
            onClose={() => setWorkflowSession(null)} />
        </Loading>}
      </Show>
      <Show when={workspaceOpen()}>
        <Errored fallback={() => workspacePlaceholder(true)}>
          <Loading fallback={workspacePlaceholder(false)}>
            <WorkspacePicker current={displayWorkspace()} locked={Boolean(chat.currentChat?.config?.workspacePath)}
              onClose={() => setWorkspacePickerNavigation(null)}
              onSelect={(path) => {
                if (workspacePickerNavigation() !== navigationVersion) return false
                navigationVersion += 1
                setPickedWorktree(null)
                setPickedWorkspace(path)
                if (path && !newSession()?.quick) setNewSession(null)
                return true
              }} />
          </Loading>
        </Errored>
      </Show>
      <Show when={worktreeManager() !== "unopened"}>
        <Loading fallback={null}>
          <WorktreeManager open={worktreeManager() === "open"} onClose={() => setWorktreeManager("closed")}
            onRootSaved={() => setWorktreeRootRevision(value => value + 1)}
            onOpen={(projectId, path) => {
              newChat(projectId)
              setPickedWorktree({ projectId, path })
              setWorktreeManager("closed")
            }}
            onSession={(id) => {
              void select(id).catch(openError)
              setWorktreeManager("closed")
            }} />
        </Loading>
      </Show>
      <Show when={projectManager() !== "unopened"}>
        <Errored fallback={() => projectManagerPlaceholder(true)}>
          <Loading fallback={projectManagerPlaceholder(false)}>
            <ProjectManagerModal open={projectsOpen()} hasNewChatDraft={hasNewChatText() || draftAttachments().length > 0}
              onClose={() => setProjectManager("closed")} onStartChat={(id) => {
                newChat(id)
                return true
              }} onRestoreFocus={restoreProjectManagerFocus} />
          </Loading>
        </Errored>
      </Show>
      <Show when={supportsDiscussions() && supportsManagement() && discussionRequest()} keyed>{request => (
        <Loading fallback={null}>
          <DiscussionManagementDialog request={request} project={discussionProject} refreshProjects={() => appStore.getState().loadProjects()}
            onResult={applyDiscussionChange} onClose={() => setDiscussionRequest(null)} />
        </Loading>
      )}</Show>
      <Show when={discussionSetup()} keyed>{setup => (
        <Loading fallback={null}>
          <DiscussionDialog binding={setup.binding} member={setup.member}
            sessions={chat.chats}
            autoParticipation={supportsDiscussionParticipation()}
            projects={projects()} sectionPreferences={sections.preferences()}
            currentSession={currentSession() ?? undefined} onClose={() => setDiscussionSetup(null)} onSave={binding => {
              saveDiscussionBinding(binding, !setup.binding)
              setDiscussionSetup(null)
              if (discussionId() !== binding.group_id) openDiscussion(binding)
            }} />
        </Loading>
      )}</Show>
      <Show when={props.ownerAccess && projectToEdit()} keyed>{(id) => (
        <Loading fallback={null}>
          <ProjectEditDialog projectId={id} onClose={() => setProjectToEdit(null)} />
        </Loading>
      )}</Show>
      <Show when={sessionToClear()} keyed>{(session) => (
        <ConversationClearDialog sessionId={session.id} title={displayTitle(session) || session.id} onClose={() => setSessionToClear(null)} />
      )}</Show>
      <SessionDeletionDialog deletion={deletion} />
      <Show when={link()} keyed>{(origin) => <ExternalLinkDialog url={origin.url}
        onClose={() => { if (link() === origin) setLink(null) }}
        onOpenInApp={browserEnabled() && currentSession() ? openLinkInBrowser : undefined} />}</Show>
      <Show when={image() !== undefined}>
        <Errored fallback={() => imagePreviewPlaceholder(true)}>
          <Loading fallback={imagePreviewPlaceholder(false)}>
            <ImagePreviewDialog src={image() ?? null} onClose={() => setImage(null)} onRestoreFocus={restoreImageFocus} />
          </Loading>
        </Errored>
      </Show>
      <Show when={paletteOpen()}>
        <Loading fallback={<Dialog open onOpenChange={(open) => { if (!open) closePalette() }}>
          <DialogContent data-command-palette="" showCloseButton={false}
            class="top-[12vh] w-full max-w-[calc(100%-2rem)] translate-y-0 rounded-2xl bg-popover p-0 shadow-2xl sm:max-w-lg"
            onEscapeKeyDown={(event: KeyboardEvent) => { if (isCommandComposing(event)) event.preventDefault() }}
            onCloseAutoFocus={(event: Event) => event.preventDefault()}>
            <DialogTitle class="sr-only">{text("search_sessions_or_actions_b2a0f9e8")}</DialogTitle>
            <p role="status" class="px-3 py-6 text-center text-sm text-muted-foreground">{text("loading_4927a53b")}</p>
          </DialogContent>
        </Dialog>}>
          <CommandPalette chats={chat.chats} onClose={closePalette}
            discussions={supportsDiscussions() ? {
              bindings: discussionBindings(),
              projectName: id => projects()[id]?.name,
              onSelect: id => runChatCommand(() => {
                const binding = discussionBindings().find(entry => entry.group_id === id)
                if (binding) openDiscussion(binding)
              }),
            } : undefined}
            onNewChat={() => runChatCommand(() => { dismissSidebar(); newGlobalChat() })}
            onSelect={(id) => runChatCommand(() => { setSidebarOpen(false); void select(id).catch(openError) })}
            onSettings={openSettings}
            onFocusComposer={chatPageVisible() && composerReady() && !(mobileSidebar() && sidebarOpen())
              ? () => { paletteReturnFocus = () => document.getElementById("lotus-message-input") }
              : undefined}
            getReturnFocusTarget={() => !settingsOpen() && paletteNavigationVersion === navigationVersion ? paletteReturnFocus() : null} />
        </Loading>
      </Show>
      <Toasts toast={recoveryNotice() ? null : currentNotice()} forking={forking() === sessionView()}
        onDismiss={dismissNotice} onRestoreFocus={restoreNoticeFocus} />
    </div>
  )
}
