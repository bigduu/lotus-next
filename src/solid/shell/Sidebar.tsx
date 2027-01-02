import { Activity, NotebookTabs, Archive, ArchiveRestore, Clock3, CheckCheck, ChevronRight, CircleHelp, Cog, FolderClosed, FolderOpen, GitBranch, GripVertical, Hash, Kanban, List, ListChecks, MessageSquarePlus, Moon, MoreHorizontal, PanelLeftClose, Pencil, Pin, PinOff, Plus, Search, SquarePen, Sun, X } from "@lucide/solid"
import { createEffect, createMemo, createSignal, createUniqueId, For, lazy, Loading, omit, onSettled, Show, untrack } from "solid-js"
import type { JSX } from "@solidjs/web"
import { LazyQuickTask } from "../chat/LazyQuickTask"
import type { QuickEntry } from "../chat/quickTaskChoice"
import type { CategoryDrop } from "./project-drag/categoryDrag"
import type { ProjectManifest } from "@services/project"
import { getBackendStorageScope, getErrorMessage } from "@services/api"
import { revealSidebarChange } from "./sidebarMotion"
import { DiscussionLinks } from "./DiscussionLinks"
import { DiscussionMenu, type DiscussionActions } from "./DiscussionActions"
import { createDiscussionDrag } from "./project-drag/createDiscussionDrag"
import type { DiscussionBinding } from "@services/discussions"
import type { ChatItem } from "@shared/types/chatMessages"
import { appStore } from "@shared/store/appStore/state"
import { confirmedProjectRevision } from "@shared/store/appStore/slices/projectSlice"
import { openLocalFolder } from "@shared/utils/openExternalLink"
import { restoreCommandFocus } from "@/lib/commandFocusReturn"
import { isCommandComposing } from "@/lib/commandComposition"
import { discussionProjectId } from "@/lib/discussionProject"
import { groupChats, groupChatsByProject, type ChatGroup } from "@/lib/groupChats"
import {
  createProjectSection, getProjectSections, getSessionSection, LEGACY_PROJECT_SECTION_ID, readPinnedProjectIds, readProjectDisclosures,
  removeProjectSection, writePinnedProjectIds, writeProjectDisclosure,
  type ProjectSidebarSection,
} from "@/lib/projectSidebarPreferences"
import { isSessionUnread, markSessionsRead, sessionReadMarkersSnapshot, subscribeSessionReadMarkers } from "@/lib/sessionReadMarkers"
import { sessionOrderSnapshot, sessionSortTime, subscribeSessionOrder } from "@/lib/sidebarSessionOrderState"
import { DEFAULT_SUPERVISOR_SESSION_ID, isDefaultSupervisor } from "@/lib/supervisor"
import { cn } from "@/lib/utils"
import { mergeStateFor } from "@/lib/worktreeMergeState"
import { BrandMark } from "../ui/brand-mark"
import { Button } from "../ui/button"
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "../ui/dropdown-menu"
import { Input } from "../ui/input"
import { ConfirmActionDialog } from "../ui/confirm-action-dialog"
import { createSidebarContextMenu } from "./createSidebarContextMenu"
import { createWorktreeMergeStates } from "./createWorktreeMergeStates"
import type { createProjectSections } from "./createProjectSections"
import { ProjectManagerEntry } from "./ProjectManagerEntry"
import { ProjectSectionDialog, sectionWriteErrorText } from "./ProjectSectionDialog"
import { createSidebarProjectDragMoves } from "./project-drag/createSidebarProjectDragMoves"
import { SidebarProjectTree } from "./project-drag/SidebarProjectTree"
import type { SidebarDragParts } from "./project-drag/SidebarProjectDrag"
import { themeStore } from "@shared/store/themeState"
import { createStoreSelector } from "../state/createStoreSelector"
import "./sidebar-motion.css"
import "./sidebar-navigation.css"
import { SessionRow, SidebarUnreadDot } from "./SessionRow"
import { failedSchedule, quietSchedule, scheduleSidebar } from "./scheduleSidebar"
import { LazySessionContentSearch } from "./LazySessionContentSearch"
import { SupervisorEntry } from "./SupervisorEntry"
import { createUiLocale, createUiText } from "./uiText"
import type { SessionDeletion } from "./createSessionDeletion"

const GROUPING_KEY = "lotus.sidebar.grouping-mode.v1"
const PRIORITY_KEY = "lotus.sidebar.priority.v1"
const PROJECT_PREVIEW_COUNT = 7
/** Rows a single preview expand adds, so one click never mounts a whole Project bucket. */
const PROJECT_PREVIEW_STEP = 50
const TITLE_SEARCH_STEP = 50
/** Older calendar days a single 更早 expand opens. */
const OLDER_DAY_STEP = 5
const FIRST_DATE_GROUP_ROWS = 32
const DATE_GROUP_ROWS_PER_FRAME = 64
const SessionCategoryDialog = lazy(() => import("./SessionCategoryDialog"), { export: "SessionCategoryDialog" })
const ProjectCategoryBrowser = lazy(() => import("./ProjectCategoryBrowser"), { export: "ProjectCategoryBrowser" })
type Grouping = "date" | "project"

const StaticDropTarget: SidebarDragParts["Target"] = (props) => <div {...omit(props, "target", "disabled")} />

type Props = {
  open: boolean
  mobile: boolean
  collapsed: boolean
  width: number | string
  compactHeaders?: boolean
  booted: boolean
  messageSearchEnabled?: boolean
  categoryBrowsing?: boolean
  quick?: QuickEntry
  onCategoryTask?: (projectId: string, category: string | null) => void
  chats: ChatItem[]
  currentSessionId: string | null
  viewingSessionId: string | null
  projects: Record<string, ProjectManifest>
  sections: ReturnType<typeof createProjectSections>
  ownerAccess: boolean
  suspended?: boolean
  isRunning: (chat: ChatItem) => boolean
  activityUnconfirmed?: boolean
  approvalBirths?: ReadonlyMap<string, string>
  onClose: () => void
  onDismiss: () => void
  onToggleCollapse: () => void
  onSelect: (id: string, messageId?: string, categoryProjectId?: string) => void | Promise<void>
  discussions?: {
    bindings: readonly DiscussionBinding[]
    selected: string | null
    actions?: DiscussionActions
    onMembers?: (binding: DiscussionBinding) => void
    isUnread?: (binding: DiscussionBinding) => boolean
    onSelect: (binding: DiscussionBinding) => void
    onCreate: () => void
  }
  onNewChat: () => void
  onNewProjectChat: (projectId: string, sectionId?: string | null) => void
  onMoveToSection: (projectId: string, sessionId: string, sectionId: string | null) => Promise<boolean>
  onTogglePin: (chat: ChatItem, onPersisted: () => void) => void
  onRename: (id: string, title: string) => void | Promise<void>
  onRegenerateTitle: (id: string) => void
  titleGenerating?: (id: string) => boolean
  onCopySessionId: (id: string) => void
  onClear: (chat: ChatItem) => void
  onDelete: (chat: ChatItem) => void
  deletion?: SessionDeletion
  onOpenProjectManager: (opener: HTMLButtonElement) => void
  onOpenProjectManagerChat: (projectId: string) => Promise<void>
  activeProjectWorkId?: string
  onOpenProjectWork: (projectId: string) => void
  onEditProject?: (projectId: string) => void
  onOpenOnboarding?: () => void
  ledger?: { active: boolean; pending: number; open: () => void }
  personalBotEnabled?: boolean
  onOpenSettings: (opener: HTMLButtonElement) => void
  onOpenPalette?: (opener: HTMLElement) => void
  onOpenWorktrees?: () => void
  onError: (error: unknown) => void
}

function readGrouping(): Grouping {
  try { return localStorage.getItem(GROUPING_KEY) === "project" ? "project" : "date" }
  catch { return "date" }
}

function readPriorityShortcuts(prefix: string): Map<string, string> {
  const shortcuts = new Map<string, string>()
  try {
    for (let index = 0; index < localStorage.length; index++) {
      const key = localStorage.key(index)
      if (!key?.startsWith(prefix)) continue
      const birth = localStorage.getItem(key)
      if (birth !== null) shortcuts.set(key.slice(prefix.length), birth)
    }
  } catch { /* Priority still works for this page. */ }
  return shortcuts
}

const sessionBirth = (chat: ChatItem) => chat.createdAtExact ?? String(chat.createdAt)

function Disclosure(props: {
  expanded: boolean
  onToggle: () => void
  label: string
  detail?: string
  stackedDetail?: boolean
  compact?: boolean
  dateCount?: number
  disabled?: boolean
  actions?: JSX.Element
  wrapHeader?: (header: JSX.Element) => JSX.Element
  sectionHeader?: boolean
  projectId?: string
  projectBusy?: boolean
  pinnedGroup?: boolean
  projectCount?: number
  contextMenu?: ReturnType<typeof createSidebarContextMenu>
  children: JSX.Element
}) {
  const id = createUniqueId()
  const header = () => (
      <div class="sidebar-group-header flex items-center" onContextMenu={props.contextMenu?.onContextMenu}
        onKeyDown={props.contextMenu?.onKeyDown}>
        <button type="button" aria-expanded={props.expanded ? "true" : "false"} aria-controls={id}
          data-project-disclosure={props.projectId || props.sectionHeader ? "" : undefined}
          data-sidebar-section-header={props.sectionHeader ? "" : undefined}
          disabled={props.disabled} onClick={props.onToggle}
          aria-label={props.dateCount != null ? `${props.label} ${props.detail}` : undefined}
          class={cn("sidebar-disclosure flex min-h-8 select-none min-w-0 flex-1 items-center gap-1.5 rounded-md px-2 text-left text-xs font-semibold outline-none hover:bg-sidebar-accent disabled:cursor-default",
            props.projectId ? "text-sidebar-foreground" : "text-muted-foreground hover:text-foreground")}>
          <ChevronRight aria-hidden="true" class="size-3 shrink-0" />
          <Show when={props.projectId}>
            <Show when={props.expanded} fallback={<FolderClosed aria-hidden="true" class="sidebar-folder" />}>
              <FolderOpen aria-hidden="true" class="sidebar-folder" />
            </Show>
          </Show>
          <Show when={props.stackedDetail} fallback={<>
            <span title={props.label} class="truncate">{props.label}</span>
            <Show when={props.detail}>
              <span class={props.projectId || props.compact ? "sr-only" : "sidebar-count ml-auto whitespace-nowrap pl-2 font-normal tabular-nums text-muted-foreground"}>
                {props.dateCount ?? props.detail}
              </span>
            </Show>
          </>}>
            <span class="flex min-w-0 flex-col">
              <span title={props.label} class="truncate">{props.label}</span>
              <span class="font-normal">{props.detail}</span>
            </span>
          </Show>
          <Show when={!props.compact && props.projectCount !== undefined && !props.stackedDetail}>
            <small aria-hidden="true" class="sidebar-project-count" data-count={props.projectCount} />
          </Show>
        </button>
        {props.actions}
      </div>
  )
  return (
    <div class="sidebar-group rounded-md" data-sidebar-project={props.projectId}
      data-pinned-group={props.pinnedGroup ? "" : undefined}
      aria-busy={props.projectId ? (props.projectBusy ? "true" : "false") : undefined}>
      {props.wrapHeader ? props.wrapHeader(header()) : header()}
      <div id={id} class="sidebar-branches" hidden={!props.expanded}><Show when={props.expanded}>{props.children}</Show></div>
    </div>
  )
}

const viewButton = "flex h-9 min-w-0 flex-1 cursor-pointer items-center justify-center gap-1.5 px-1 text-xs text-muted-foreground hover:text-foreground"

export function Sidebar(props: Props) {
  const text = createUiText()
  const locale = createUiLocale()
  const dark = createStoreSelector(themeStore, state => state.themeMode === "dark")
  const themeLabel = () => text(dark() ? "light_aa0819df" : "dark_a6b75d06")
  const selecting = () => props.deletion?.selection() != null
  let drawer: HTMLElement | undefined
  const drawerOpen = () => props.mobile && props.open
  const sidebarHidden = () => props.mobile ? !props.open : props.collapsed
  const dismissOnEscape = (event: KeyboardEvent) => {
    if (event.key !== "Escape" || event.defaultPrevented || isCommandComposing(event)
      || !drawerOpen() || props.suspended) return
    event.preventDefault()
    event.stopPropagation()
    props.onDismiss()
  }
  createEffect(drawerOpen, (open) => {
    if (!open) return
    requestAnimationFrame(() => {
      if (drawerOpen() && !props.suspended && drawer?.isConnected && !drawer.contains(document.activeElement)) {
        drawer.focus({ preventScroll: true })
      }
    })
  })
  const priorityPrefix = `${PRIORITY_KEY}.${encodeURIComponent(getBackendStorageScope())}:`
  const [search, setSearchText] = createSignal("")
  const [searchLimit, setSearchLimit] = createSignal(TITLE_SEARCH_STEP)
  const setSearch = (value: string) => {
    setSearchLimit(TITLE_SEARCH_STEP)
    setSearchText(value)
  }
  let searchInput: HTMLInputElement | undefined
  const restoreRowFocus = (id: string) => {
    requestAnimationFrame(() => {
      if (document.activeElement !== document.body || sidebarHidden() || props.suspended) return
      const row = Array.from(drawer?.querySelectorAll<HTMLElement>("[data-sidebar-session]") ?? [])
        .find(node => node.dataset.sidebarSession === id)
      const trigger = row?.querySelector<HTMLButtonElement>('[data-slot="dropdown-menu-trigger"]')
      if (trigger) trigger.focus()
      else searchInput?.focus({ preventScroll: true })
    })
  }
  let searchComposing = false
  const clearSearch = () => {
    setSearch("")
    searchInput?.focus({ preventScroll: true })
  }
  const onSearchKeyDown = (event: KeyboardEvent) => {
    if (event.key !== "Escape" || event.defaultPrevented || !search() || props.mobile
      || props.suspended || searchComposing || isCommandComposing(event)) return
    event.preventDefault()
    event.stopPropagation()
    clearSearch()
  }
  const [grouping, setGrouping] = createSignal(readGrouping())
  const [order, setOrder] = createSignal(sessionOrderSnapshot())
  const [readMarkers, setReadMarkers] = createSignal(sessionReadMarkersSnapshot())
  const [pendingPriority, setPendingPriority] = createSignal(readPriorityShortcuts(priorityPrefix))
  const [pageVisible, setPageVisible] = createSignal(document.visibilityState !== "hidden")
  const [disclosures, setDisclosures] = createSignal(readProjectDisclosures())
  const [closedDates, setClosedDates] = createSignal(new Set<string>())
  const [olderOpen, setOlderOpen] = createSignal(false)
  const [olderReveal, setOlderReveal] = createSignal(0)
  // Rows a Project preview has revealed beyond PROJECT_PREVIEW_COUNT. Kept in
  // memory on purpose: a reload restores the fold, not a whole mounted bucket.
  const [previewReveal, setPreviewReveal] = createSignal(new Map<string, number>())
  const [pendingRowDrops, setPendingRowDrops] = createSignal<string[]>([])
  const [supervisorOpening, setSupervisorOpening] = createSignal(false)
  const [supervisorError, setSupervisorError] = createSignal<string | null>(null)
  let supervisorInFlight = false
  const [pinnedProjects, setPinnedProjects] = createSignal(readPinnedProjectIds())
  const [categoryProject, setCategoryProject] = createSignal<{ id: string; category?: string | null } | null>(null)
  const [categoryTarget, setCategoryTarget] = createSignal<{ id: string; projectId: string | null; createdAt: string; title: string; drop?: CategoryDrop } | null>(null)
  const categoryMembership = createMemo(() => {
    const id = categoryProject()?.id
    if (!id) return ""
    return JSON.stringify(rootChats().filter((chat) => chat.config.projectId === id)
      .map((chat) => [chat.id, chat.category]).sort(([a], [b]) => (a ?? "").localeCompare(b ?? "")))
  })
  const [sectionDialog, setSectionDialog] = createSignal<{ id: string; mode: "create" | "manage"; fromNewActions?: boolean } | null>(null)
  const [pendingArchive, setPendingArchive] = createSignal<string | null>(null)
  const [archiveBusy, setArchiveBusy] = createSignal(false)
  const [archiveError, setArchiveError] = createSignal<string | null>(null)
  const archiveProject = () => { const id = pendingArchive(); return id ? props.projects[id] : undefined }

  // Resolve the destination after keyed rows move, never during a list render.
  const sidebarVisible = () => !props.suspended && !sidebarHidden()
  const revealProject = (id: string) => requestAnimationFrame(() => {
    if (!drawer?.isConnected || !sidebarVisible()) return
    revealSidebarChange(drawer.querySelector<HTMLElement>(`[data-sidebar-project="${CSS.escape(id)}"] .sidebar-disclosure > span:first-of-type`))
  })
  let pinVersion = 0
  const toggleSessionPin = (chat: ChatItem) => {
    const version = ++pinVersion
    const pinned = !chat.pinned
    props.onTogglePin(chat, () => requestAnimationFrame(() => {
      if (version !== pinVersion || !drawer?.isConnected || !sidebarVisible()) return
      const current = appStore.getState().chats.find(item => item.id === chat.id)
      if (!current || current.pinned !== pinned || sessionBirth(current) !== sessionBirth(chat)) return
      const id = CSS.escape(chat.id)
      const shortcut = pinned && drawer.querySelector<HTMLElement>(`[data-sidebar-pinned-session="${id}"] [data-session-title]`)
      revealSidebarChange(shortcut || drawer.querySelector<HTMLElement>(`[data-sidebar-session="${id}"] [data-session-title]`))
    }))
  }

  const toggleProjectPin = (projectId: string) => {
    const next = new Set(pinnedProjects())
    if (next.has(projectId)) next.delete(projectId)
    else next.add(projectId)
    const saved = writePinnedProjectIds(next)
    setPinnedProjects(next)
    if (saved) revealProject(projectId)
  }
  const changeArchive = async (id: string, archive: boolean) => {
    if (!props.ownerAccess || archiveBusy()) return
    const state = appStore.getState()
    const project = state.projects[id]
    if (!project || (project.status === "archived") === archive) return
    setArchiveBusy(true)
    setArchiveError(null)
    try {
      const write = archive ? state.archiveProject : state.unarchiveProject
      await write(id, confirmedProjectRevision(project))
      if (archive) setPendingArchive(null)
      if (appStore.getState().projects[id]?.status === (archive ? "archived" : "active")) revealProject(id)
    } catch (error) {
      if (archive) setArchiveError(getErrorMessage(error))
      else props.onError(error)
    } finally { setArchiveBusy(false) }
  }

  onSettled(() => {
    const updateOrder = () => { setOrder(sessionOrderSnapshot()) }
    const updateRead = () => { setReadMarkers(sessionReadMarkersSnapshot()) }
    const updateVisibility = () => { setPageVisible(document.visibilityState !== "hidden") }
    const updatePriority = (event: StorageEvent) => {
      if (event.key === null) {
        setPendingPriority(readPriorityShortcuts(priorityPrefix))
        return
      }
      if (!event.key.startsWith(priorityPrefix)) return
      const id = event.key.slice(priorityPrefix.length)
      const birth = event.newValue
      if (birth === null && runningIds().has(id)) return
      setPendingPriority((previous) => {
        const next = new Map(previous)
        if (birth === null) next.delete(id)
        else next.set(id, birth)
        return next
      })
    }
    const disposeOrder = subscribeSessionOrder(updateOrder)
    const disposeRead = subscribeSessionReadMarkers(updateRead)
    document.addEventListener("visibilitychange", updateVisibility)
    window.addEventListener("storage", updatePriority)
    updateOrder()
    updateRead()
    updateVisibility()
    return () => {
      document.removeEventListener("visibilitychange", updateVisibility)
      window.removeEventListener("storage", updatePriority)
      disposeRead()
      disposeOrder()
    }
  })

  const searchText = createMemo(() => search().trim())
  const query = createMemo(() => searchText().toLowerCase())
  const searchActive = () => props.booted && sidebarVisible() && !selecting() && Boolean(query())
  const matchesQuery = (chat: ChatItem) => {
    const value = query()
    return !value || chat.title.toLowerCase().includes(value) || chat.id.toLowerCase().includes(value)
      || !!props.projects[chat.config?.projectId?.trim() ?? ""]?.name.toLowerCase().includes(value)
  }
  const projectMode = () => grouping() === "project"
  const boardProjects = createMemo(() => Object.values(props.projects))
  const projectDragAvailable = () => projectMode() && props.ownerAccess && boardProjects().some((project) => project.status === "active")
  let boardMenuTrigger: HTMLButtonElement | undefined
  let selectedBoardProject: string | undefined
  const openBoardAfterProjectChoice = (event: Event) => {
    const id = selectedBoardProject
    selectedBoardProject = undefined
    if (!id || !props.projects[id]) return
    event.preventDefault()
    boardMenuTrigger?.focus({ preventScroll: true })
    queueMicrotask(() => props.onOpenProjectWork(id))
  }
  const rootChats = createMemo(() => props.chats.filter((chat) => !chat.parentSessionId && !isDefaultSupervisor(chat)))
  const discussionSessions = createMemo(() => new Map(rootChats().map(chat => [chat.id, chat])))
  const discussionsByProject = createMemo((): Map<string | null, DiscussionBinding[]> => {
    const bindings = props.discussions?.bindings ?? []
    if (!projectMode() || !bindings.length) return new Map([[null, [...bindings]]])

    const sessions = discussionSessions()
    const groups = new Map<string | null, DiscussionBinding[]>()
    for (const binding of bindings) {
      const projectId = discussionProjectId(binding, (id) => sessions.get(id))
      const key = projectId && props.projects[projectId] ? projectId : null
      const group = groups.get(key)
      if (group) group.push(binding)
      else groups.set(key, [binding])
    }
    return groups
  })
  const shownDiscussions = (projectId: string | null) => (discussionsByProject().get(projectId) ?? [])
    .filter((binding) => binding.title.toLowerCase().includes(query()))
  // Undefined keeps legacy rooms in their original project-level list.
  // A removed section falls back to Unsectioned, without changing the room.
  const discussionSection = (binding: DiscussionBinding, projectId: string) => {
    const target = binding.placement
    const sections = props.projects[projectId]?.sidebar?.sections
    if (!sections?.length || target?.project_id !== projectId) return undefined
    return sections.some(section => section.id === target.section_id) ? target.section_id : null
  }
  const roomsIn = (id: string | null, section?: string | null) => shownDiscussions(id)
    .filter(binding => !id || discussionSection(binding, id) === section)
  const hasManagerEntry = (project: ProjectManifest | undefined) => props.ownerAccess && project?.status === "active"
  const managerProjects = createMemo(() => {
    const bySession = new Map<string, string>()
    for (const project of Object.values(props.projects)) {
      if (hasManagerEntry(project) && project.project_manager_session_id) {
        bySession.set(project.project_manager_session_id, project.id)
      }
    }
    return bySession
  })
  const runningIds = createMemo(() => {
    const ids = new Map<string, string>()
    for (const chat of rootChats()) {
      if (props.isRunning(chat)) ids.set(chat.id, sessionBirth(chat))
    }
    return ids
  }, { equals: (previous, next) => previous?.size === next.size && [...previous].every(([id, birth]) => next.get(id) === birth) })
  const needsApproval = (chat: ChatItem) => !props.mobile && props.ownerAccess && !props.activityUnconfirmed
    && !!chat.createdAtExact && props.approvalBirths?.get(chat.id) === chat.createdAtExact
  const scheduleRank = (chat: ChatItem) => needsApproval(chat) ? 0 : chat.activity === "waiting_user" ? 1
    : runningIds().has(chat.id) ? 2 : 3
  const schedules = createMemo(() => scheduleSidebar(rootChats(), scheduleRank))
  const projectSessionCounts = createMemo(() => {
    const counts = new Map<string, number>()
    if (!projectMode()) return counts
    const managers = managerProjects()
    // Bound managers already have a row even before their summary is loaded.
    for (const projectId of managers.values()) counts.set(projectId, 1)
    // Count each schedule once, including its pinned shortcuts.
    for (const chat of rootChats()) {
      if (managers.has(chat.id) || schedules().parent.has(chat.id)) continue
      const projectId = chat.config?.projectId?.trim()
      if (projectId) counts.set(projectId, (counts.get(projectId) ?? 0) + 1)
    }
    return counts
  })
  const managerChat = (project: ProjectManifest) =>
    project.project_manager_session_id
      ? rootChats().find((chat) => chat.id === project.project_manager_session_id)
      : undefined
  const matchesManager = (project: ProjectManifest | undefined) => {
    if (!project || !hasManagerEntry(project) || !project.project_manager_session_id) return false
    const chat = managerChat(project)
    return text("project_manager_chat").toLowerCase().includes(query())
      || project.project_manager_session_id.toLowerCase().includes(query()) || !!chat && matchesQuery(chat)
  }
  const mergeStates = createWorktreeMergeStates(rootChats)
  const supervisor = createMemo(() => props.chats.find(isDefaultSupervisor))
  function clearShortcut(next: Map<string, string>, id: string, birth: string) {
    if (next.get(id) !== birth) return
    next.delete(id)
    try {
      const key = priorityPrefix + id
      if (localStorage.getItem(key) === birth) localStorage.removeItem(key)
    } catch { /* The shortcut can still be cleared for this page. */ }
  }
  let observedRunning = new Map<string, string>()
  let knownBirths = new Map<string, string>()
  createEffect(
    () => [rootChats(), runningIds(), pendingPriority(), props.booted, pageVisible() ? props.viewingSessionId : null] as const,
    ([chats, running, previous, booted, viewed]) => {
      const next = new Map(previous)
      let changed = false
      if (booted) {
        const births = new Map(chats.map((chat) => [chat.id, sessionBirth(chat)]))
        const quiet = new Set(chats.filter(quietSchedule).map(chat => chat.id))
        for (const [id, birth] of previous) {
          const current = births.get(id) === birth
          const removed = !current && knownBirths.get(id) === birth
          const seen = current && (id === viewed || quiet.has(id)) && !running.has(id)
          if (!removed && !seen) continue
          clearShortcut(next, id, birth)
          changed = true
        }
        knownBirths = births
      }
      // Remember each live shortcut until the finished conversation is read.
      // The terminal event can arrive before the transcript summary is updated.
      for (const [id, birth] of running) {
        if (observedRunning.get(id) === birth) continue
        next.set(id, birth)
        changed = true
        try { localStorage.setItem(priorityPrefix + id, birth) }
        catch { /* Keep pending shortcuts for this page. */ }
      }
      observedRunning = running
      if (changed) setPendingPriority(next)
    },
  )
  const ungrouped = () => !!query() || selecting()
  const homeId = () => {
    const id = props.currentSessionId
    return !id || ungrouped() ? id : schedules().parent.get(id) ?? id
  }
  // Section moves and schedule history need a row in the original group.
  // For other sessions the pin itself is the selectable, draggable row.
  const pinIsHome = (chat: ChatItem) => {
    if (!chat.pinned || chat.createdByScheduleId) return false
    const project = props.projects[chat.config?.projectId?.trim() ?? ""]
    return !project || !getProjectSections(props.sections.preferences(), project.id, project.section).length
  }
  const homeRow = (chat: ChatItem) => !pinIsHome(chat) && (ungrouped() || !schedules().parent.has(chat.id))
  const actionableSchedule = (chat: ChatItem) => !!chat.createdByScheduleId && (chat.activity === "waiting_user"
    || (failedSchedule(chat) && props.viewingSessionId !== chat.id && isSessionUnread(chat, readMarkers())))
  const priorityCandidates = createMemo(() => {
    const ids = runningIds()
    const pending = pendingPriority()
    if (ungrouped()) return []
    return rootChats().filter((chat) =>
      (needsApproval(chat) || ids.has(chat.id) || actionableSchedule(chat)
        || (pending.get(chat.id) === sessionBirth(chat) && !quietSchedule(chat)))
      && !(projectMode() && managerProjects().has(chat.id)))
  })
  const priorityChats = createMemo(() => {
    const candidates = priorityCandidates()
    const sessionOrder = order()
    const rank = (chat: ChatItem) => props.mobile ? 0 : scheduleRank(chat)
    // A failed isolated run still needs a shortcut after a newer run succeeds.
    const { parent } = scheduleSidebar(candidates, scheduleRank)
    return candidates.filter(chat => !parent.has(chat.id))
      .sort((left, right) => rank(left) - rank(right) || sessionSortTime(right, sessionOrder) - sessionSortTime(left, sessionOrder))
  })
  const approvalCount = createMemo(() => priorityChats().filter(needsApproval).length)
  const runningCount = createMemo(() => priorityChats().filter(chat => !needsApproval(chat) && runningIds().has(chat.id)).length)
  const inactive = (chat: ChatItem) => !needsApproval(chat) && !runningIds().has(chat.id)
  const questionCount = createMemo(() => priorityChats().filter(chat => inactive(chat) && chat.activity === "waiting_user").length)
  // Read all finished members, including older failures behind the same shortcut.
  // Never dismiss questions, approvals or live work.
  const pendingChats = createMemo(() => priorityCandidates().filter(chat => inactive(chat) && chat.activity !== "waiting_user"))
  const pendingCount = createMemo(() => new Set(pendingChats().map(chat => schedules().parent.get(chat.id) ?? chat.id)).size)
  function markAllRead() {
    const chats = pendingChats()
    const next = new Map(pendingPriority())
    for (const chat of chats) clearShortcut(next, chat.id, sessionBirth(chat))
    setPendingPriority(next)
    markSessionsRead(chats)
  }
  const groups = createMemo(() => {
    locale()
    if (!projectMode()) return groupChats(rootChats(), new Date(), order())
      .map(group => group.key === "__pinned" ? group : { ...group, chats: group.chats.filter(homeRow) })
      .filter(group => group.chats.length > 0)
    const projects = props.projects
    const projectLabel = (project: ProjectManifest) =>
      project.status === "archived" ? text("archived_01a84e81", { v0: project.name }) : project.name
    const grouped = groupChatsByProject(rootChats(), (id) => {
      if (!id) return text("unassigned_52496e5a")
      const project = projects[id]
      if (!project) return text("unknown_project_9714067d")
      return projectLabel(project)
    }, order()).map((group) => ({
      ...group,
      chats: group.chats.filter((chat) => !managerProjects().has(chat.id) && (group.key === "__pinned" || homeRow(chat))),
    }))
    const pinnedSessions = grouped.find((group) => group.key === "__pinned" && group.chats.length > 0)
    const projectGroups = grouped.filter((group) => group.key !== "__pinned")
    const seen = new Set(projectGroups.map((group) => group.key))
    for (const project of Object.values(projects)) {
      if (!seen.has(project.id) && (project.status === "active" || discussionsByProject().has(project.id))) {
        projectGroups.push({ key: project.id, label: projectLabel(project), chats: [] })
      }
    }
    const pinned = pinnedProjects()
    projectGroups.sort((left, right) => Number(pinned.has(right.key)) - Number(pinned.has(left.key)))
    return pinnedSessions ? [pinnedSessions, ...projectGroups] : projectGroups
  })
  const activeManagerProject = () => projectMode() ? managerProjects().get(props.currentSessionId ?? "") : undefined
  const activeGroup = createMemo(() => {
    const discussion = props.discussions?.selected
    const discussionProject = discussion && [...discussionsByProject()].find(([, bindings]) =>
      bindings.some((binding) => binding.group_id === discussion))?.[0]
    const project = activeManagerProject() ?? discussionProject
    return groups().find(group => group.key === project || group.chats.some(chat =>
      chat.id === homeId() && (group.key !== "__pinned" || pinIsHome(chat))))
  })
  // Pinned sessions, when present, precede the five most recent dates.
  const recentGroupCount = () => groups()[0]?.key === "__pinned" ? 6 : 5
  const older = createMemo(() => projectMode() ? [] : groups().slice(recentGroupCount()))
  const olderCount = createMemo(() => older().reduce((count, group) => count + group.chats.length, 0))
  // 更早 opens a few days at a time; every older day mounts its own rows.
  const olderShown = createMemo(() => older().slice(0, OLDER_DAY_STEP + olderReveal()))
  const olderHidden = createMemo(() => older().length - olderShown().length)
  // Reserve space for exact matches anywhere in the index. Use one budget
  // across dates, Projects and pinned shortcuts, preserving their display order.
  const searchResults = createMemo(() => {
    const value = query()
    if (!value) return
    const exact = (chat: ChatItem) => chat.title.toLowerCase() === value || chat.id.toLowerCase() === value
    let exactCount = 0
    for (const group of groups()) {
      for (const chat of group.chats) if (exact(chat)) exactCount++
    }
    const limit = searchLimit()
    const remaining = { exact: Math.min(limit, exactCount), partial: Math.max(0, limit - exactCount) }
    let hasMore = false
    const visible = groups().map(group => ({
      ...group,
      chats: group.chats.filter(chat => {
        if (hasMore && !remaining.exact && !remaining.partial) return false
        if (!matchesQuery(chat)) return false
        const kind = exact(chat) ? "exact" : "partial"
        if (!remaining[kind]) {
          hasMore = true
          return false
        }
        remaining[kind]--
        return true
      }),
    })).filter(group => group.chats.length > 0 ||
      projectMode() && (matchesManager(props.projects[group.key]) || shownDiscussions(group.key).length > 0))
    return { visible, hasMore }
  })
  const shownGroups = createMemo(() => searchResults()?.visible ?? (projectMode() ? groups() : groups().slice(0, recentGroupCount())))
  const revealSearchResults = () => {
    const selector = "[data-sidebar-session], [data-sidebar-pinned-session]"
    const previous = new Set(drawer?.querySelectorAll(selector))
    setSearchLimit(limit => limit + TITLE_SEARCH_STEP)
    queueMicrotask(() => {
      const next = Array.from(drawer?.querySelectorAll(selector) ?? []).find(row => !previous.has(row))
      const target = next?.querySelector<HTMLButtonElement>("button:not(:disabled)")
      ;(target ?? searchInput)?.focus()
    })
  }
  const emptySearch = () => (
    <Show when={searchActive() && !shownGroups().length && !shownDiscussions(null).length}>
      <div class="sidebar-search-result space-y-2 px-2 py-4">
        <p role="status" class="break-words text-sm text-muted-foreground">
          {text("sidebar_search_no_conversations", { query: searchText() })}
        </p>
        <Button type="button" variant="outline" size="sm" onClick={clearSearch}>{text("clear_search_b6f00afa")}</Button>
      </div>
    </Show>
  )
  const projectKey = (id: string) => `project:${id}`
  const sectionKey = (projectId: string, sectionId: string | null) => `section:${JSON.stringify([projectId, sectionId])}`

  // Reveal a confirmed destination even if a different conversation is
  // selected. Do not rewrite saved folds or expand rooms on initial load.
  let previousRooms = new Map<string, DiscussionBinding>()
  createEffect(() => props.discussions?.bindings, bindings => {
    const next = new Map<string, DiscussionBinding>()
    for (const room of bindings ?? []) {
      next.set(room.group_id, room)
      const previous = previousRooms.get(room.group_id)
      const target = room.placement
      if (!previous || !target || (target.project_id === previous.placement?.project_id
        && target.section_id === previous.placement?.section_id)) continue
      setDisclosures(state => new Map(state).set(projectKey(target.project_id), true)
        .set(sectionKey(target.project_id, target.section_id), true))
    }
    previousRooms = next
  })

  const activePath = createMemo(() => {
    const group = activeGroup()
    const id = homeId()
    const inProject = projectMode()
    const project = group && inProject ? props.projects[group.key] : undefined
    const preferences = props.sections.preferences()
    const manager = !!activeManagerProject()
    const room = project && discussionsByProject().get(project.id)?.find(binding => binding.group_id === props.discussions?.selected)
    const location = project && room ? discussionSection(room, project.id) : undefined
    const section = project && id && !manager ? getSessionSection(preferences, project.id, id, project.section) : location ?? null
    const hasSections = !!project && getProjectSections(preferences, project.id, project.section).length > 0
    const bucket = project && hasSections ? group?.chats.filter((chat) =>
      getSessionSection(preferences, project.id, chat.id, project.section) === section) : group?.chats
    const bucketKey = project ? (hasSections ? sectionKey(project.id, section) : projectKey(project.id)) : group?.key
    const bucketIndex = bucket && id ? bucket.findIndex((chat) => chat.id === id) : -1
    // A section write can publish the active row at its old recency rank before
    // the placement is committed. Only reveal the final position.
    const preview = inProject && group?.key !== "__pinned" && bucketKey
        && bucketIndex >= PROJECT_PREVIEW_COUNT && id && !pendingRowDrops().includes(id)
      ? `preview:${bucketKey}` : null
    // Rows the preview must reveal so the selected session stays mounted.
    const previewRows = preview ? bucketIndex + 1 - PROJECT_PREVIEW_COUNT : 0
    const olderIndex = older().findIndex((item) => item.key === group?.key)
    const selection = props.booted ? JSON.stringify([props.currentSessionId, props.discussions?.selected]) : null
    return [group?.key, project?.id, section, olderIndex, selection, inProject, preview, previewRows, (!!id && !manager) || location !== undefined] as const
  }, { equals: (previous, next) => previous?.every((value, index) => value === next[index]) ?? false })
  let previousSelection: string | null = null
  let navigated = false
  createEffect(activePath, ([group, project, section, olderIndex, selection, inProject, preview, previewRows, openSessionSection]) => {
    if (previousSelection !== null && selection !== null && previousSelection !== selection) navigated = true
    previousSelection = selection
    if (olderIndex >= 0) {
      setOlderOpen(true)
      setOlderReveal((current) => Math.max(current, olderIndex + 1 - OLDER_DAY_STEP, 0))
    }
    if (group && !inProject) {
      setClosedDates((state) => {
        if (!state.has(group)) return state
        const next = new Set(state)
        next.delete(group)
        return next
      })
    }
    // Keep saved folds through restoration. Later selection, including through
    // search, reveals the newly selected session's path without rewriting storage.
    if (project || preview || inProject && group === "__pinned") {
      setDisclosures((state) => {
        const next = new Map(state)
        if (inProject && group === "__pinned" && navigated) next.set(projectKey(group), true)
        if (project) {
          const parent = projectKey(project)
          const child = sectionKey(project, section)
          if (navigated || !next.has(parent)) next.set(parent, true)
          if (openSessionSection && (navigated || !next.has(child))) next.set(child, true)
        }
        if (preview && (navigated || !next.has(preview))) next.set(preview, true)
        return next
      })
      if (preview && previewRows > 0) {
        // Reveal exactly enough for the selected row, never the rest of the bucket.
        setPreviewReveal((current) => {
          const key = preview
          const needed = Math.max(previewRows, PROJECT_PREVIEW_STEP)
          if ((current.get(key) ?? 0) >= needed) return current
          return new Map(current).set(key, needed)
        })
      }
    }
  })

  const setDisclosure = (key: string, expanded: boolean) => {
    writeProjectDisclosure(key, expanded)
    setDisclosures((current) => new Map(current).set(key, expanded))
  }
  const changeGrouping = () => {
    const next: Grouping = projectMode() ? "date" : "project"
    setGrouping(next)
    try { localStorage.setItem(GROUPING_KEY, next) } catch { /* The current sidebar still changes. */ }
  }
  const select = async (...target: [id: string, messageId?: string, categoryProjectId?: string]) => {
    const openingMessage = target[1] !== undefined
    if (openingMessage) props.onClose()
    try {
      await props.onSelect(...target)
      if (!openingMessage) props.onClose()
    } catch (error) {
      props.onError(error)
    }
  }
  const openSupervisor = async () => {
    if (supervisorInFlight) return
    supervisorInFlight = true
    setSupervisorOpening(true)
    setSupervisorError(null)
    try {
      await props.onSelect(DEFAULT_SUPERVISOR_SESSION_ID)
      props.onClose()
    } catch (error) {
      setSupervisorError(getErrorMessage(error))
    } finally {
      supervisorInFlight = false
      setSupervisorOpening(false)
    }
  }
  const openNewProjectChat = (projectId: string, sectionId?: string | null) => {
    props.onNewProjectChat(projectId, sectionId)
    props.onClose()
  }
  const sectionUnavailable = (id: string) => props.projects[id]?.status !== "active"
    || props.projects[id]?.sidebar === undefined || props.sections.busy().has(id)
  let newActionsTrigger!: HTMLButtonElement
  const activeProjectForSection = () => {
    const group = activeGroup()
    const id = group?.key === "__pinned"
      ? group.chats.find(chat => chat.id === props.currentSessionId)?.config.projectId?.trim()
      : group?.key
    return projectMode() && id && !sectionMoveDisabled(id) ? id : undefined
  }
  const sectionMoveDisabled = (id: string) => selecting() || !props.ownerAccess || !!props.suspended || sectionUnavailable(id)
  const dragDisabled = (id: string) => !!query() || sectionMoveDisabled(id)
  const showDragHandle = (id: string) => !query() && props.projects[id]?.status === "active"
    && props.projects[id]?.sidebar !== undefined
  const bucketSessionIds = (id: string, section: string | null, movedId?: string) => {
    const group = groups().find((candidate) => candidate.key === id)
    // Include an acknowledged move even if the section refresh has not rendered yet.
    return group?.chats.filter((entry) => entry.id === movedId
      || getSessionSection(props.sections.preferences(), id, entry.id, props.projects[id]?.section) === section)
      .map((entry) => entry.id) ?? []
  }
  const revealDestination = (id: string, section: string | null, index: number) => {
    const group = section === null && !getProjectSections(props.sections.preferences(), id, props.projects[id]?.section).length
      ? projectKey(id) : sectionKey(id, section)
    setDisclosure(projectKey(id), true)
    setDisclosure(group, true)
    setDisclosure(`preview:${group}`, true)
    // Show the row that just landed, without opening the whole destination.
    // A refresh that has not applied the move yet cannot be located; reveal one
    // step so the destination still opens instead of staying at the preview.
    const needed = index >= PROJECT_PREVIEW_COUNT
      ? Math.max(index + 1 - PROJECT_PREVIEW_COUNT, PROJECT_PREVIEW_STEP)
      : index === -1 ? PROJECT_PREVIEW_STEP : 0
    if (needed) {
      setPreviewReveal((current) => {
        const key = `preview:${group}`
        if ((current.get(key) ?? 0) >= needed) return current
        return new Map(current).set(key, needed)
      })
    }
  }
  const moves = createSidebarProjectDragMoves({
    state: () => ({ projects: props.projects, chats: rootChats(), preferences: props.sections.preferences(), busy: props.sections.busy() }),
    bucketSessionIds,
    update: props.sections.update,
    onMovedSection: revealDestination,
  })

  const moveSession: typeof moves.moveSession = async (source, target, after) => {
    if (!target.sessionId) return moves.moveSession(source, target, after)
    setPendingRowDrops((ids) => [...ids, source.id])
    try {
      return await moves.moveSession(source, target, after)
    } finally {
      setPendingRowDrops((ids) => ids.filter((id) => id !== source.id))
    }
  }

  const SessionBucket = (bucket: {
    chats: ChatItem[]
    priority?: boolean
    disclosureKey?: string
    projectId?: string
    section?: ProjectSidebarSection | { id: null; name: string }
    sections?: readonly ProjectSidebarSection[]
    drag?: SidebarDragParts
  }): JSX.Element => {
    const drag = untrack(() => bucket.drag)
    const previewKey = () => `preview:${bucket.disclosureKey}`
    const expanded = () => disclosures().get(previewKey()) === true
    const hasPreview = () => projectMode() && bucket.disclosureKey !== undefined && bucket.disclosureKey !== "__pinned" && !query()
      && bucket.chats.length > PROJECT_PREVIEW_COUNT
    // `expanded` is the stored fold; how much of the bucket it has revealed lives
    // in memory so one action cannot mount every remaining row at once.
    const revealed = () => expanded() ? (previewReveal().get(previewKey()) ?? PROJECT_PREVIEW_STEP) : 0
    const windowCount = () => Math.min(bucket.chats.length, PROJECT_PREVIEW_COUNT + revealed())
    const visible = () => hasPreview() ? bucket.chats.slice(0, windowCount()) : bucket.chats
    const hiddenCount = () => hasPreview() ? bucket.chats.length - windowCount() : 0
    let collapseControl: HTMLButtonElement | undefined
    const revealMore = () => {
      if (!expanded()) {
        setDisclosure(previewKey(), true)
        setPreviewReveal((current) => new Map(current).set(previewKey(), PROJECT_PREVIEW_STEP))
      } else {
        setPreviewReveal((current) => new Map(current)
          .set(previewKey(), (current.get(previewKey()) ?? PROJECT_PREVIEW_STEP) + PROJECT_PREVIEW_STEP))
      }
      // The reveal control unmounts once the bucket is fully shown; keep a
      // keyboard user inside the bucket instead of dropping focus to the page.
      queueMicrotask(() => { if (hiddenCount() === 0) collapseControl?.focus() })
    }
    const foldPreview = () => {
      const key = previewKey()
      setDisclosure(key, false)
      setPreviewReveal((current) => {
        if (!current.has(key)) return current
        const next = new Map(current)
        next.delete(key)
        return next
      })
    }
    const [renderedCount, setRenderedCount] = createSignal(FIRST_DATE_GROUP_ROWS)
    const progressive = () => !projectMode() && !bucket.priority && !query()
    const rows = createMemo(() => {
      const chats = visible()
      return progressive() && chats.length > renderedCount() ? chats.slice(0, renderedCount()) : chats
    })
    createEffect(() => [visible().length, progressive(), props.suspended] as const, ([count, staged, suspended]) => {
      if (!staged || suspended || renderedCount() >= count) return
      const append = () => {
        const next = Math.min(count, renderedCount() + DATE_GROUP_ROWS_PER_FRAME)
        setRenderedCount(next)
        if (next < count) frame = requestAnimationFrame(append)
      }
      // Paint the first viewport before mounting the rest of a large date group.
      let frame = requestAnimationFrame(() => { frame = requestAnimationFrame(append) })
      return () => cancelAnimationFrame(frame)
    })
    return (
      <>
        <For each={rows()} keyed={(chat) => chat.id}>{(entry) => {
          const running = () => runningIds().has(entry().id)
          const history = () => !bucket.priority && bucket.disclosureKey !== "__pinned" && !ungrouped()
            ? schedules().history.get(entry().id) : undefined
          const [historyCount, setHistoryCount] = createSignal(0)
          const selectedHistory = () => homeId() === entry().id && props.currentSessionId !== entry().id
            ? props.currentSessionId : null
          createEffect(selectedHistory, (id) => {
            if (id) setHistoryCount(count => Math.max(count, PROJECT_PREVIEW_STEP))
          })
          const visibleHistory = () => {
            const members = history() ?? []
            const visible = members.slice(0, historyCount())
            // A deep link may target an older run. Reveal it without mounting
            // the entire intervening history.
            const active = selectedHistory()
            if (active && !visible.some(member => member.id === active)) {
              const selected = members.find(member => member.id === active)
              if (selected) visible.push(selected)
            }
            return visible
          }
          const sessionProjectId = () => entry().config?.projectId?.trim() || undefined
          const sessionProject = () => props.projects[sessionProjectId() ?? ""]
          const pinnedRow = () => bucket.disclosureKey !== "__pinned" ? undefined : pinIsHome(entry()) ? "home" : "shortcut"
          const dragProject = () => {
            const id = bucket.projectId ?? (pinnedRow() === "home" ? sessionProjectId() : undefined)
            return id && showDragHandle(id) ? id : undefined
          }
          const movableProjectId = () => {
            const project = sessionProject()
            return project && !sectionMoveDisabled(project.id) ? project.id : undefined
          }
          const sessionSections = () => {
            const current = sessionProject()
            return bucket.sections ?? (current ? getProjectSections(props.sections.preferences(), current.id, current.section) : undefined)
          }
          const sessionSection = () => {
            const current = sessionProject()
            return current ? getSessionSection(props.sections.preferences(), current.id, entry().id, current.section) : bucket.section?.id
          }
          const selection = () => {
            const deletion = props.deletion
            if (deletion?.selection()) {
              return { checked: deletion.isSelected(entry()), toggle: () => deletion.toggle(entry()) }
            }
          }
          return (
            <>
            <SessionRow
              chat={entry()}
              scheduleDisclosure={<Show when={history()}>{(members) => (
                <button type="button" data-schedule-history={entry().id}
                  aria-label={`${text("schedule_history")} · ${text("project_sessions", { count: members().length })}`}
                  aria-expanded={historyCount() > 0 ? "true" : "false"}
                  class="ml-1 shrink-0 rounded p-1 text-muted-foreground hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring"
                  onClick={() => setHistoryCount(count => count ? 0 : PROJECT_PREVIEW_STEP)}>
                  <ChevronRight aria-hidden="true" class={cn("size-3", historyCount() > 0 && "rotate-90")} />
                </button>
              )}</Show>}
              priority={bucket.priority}
              pinnedRow={pinnedRow()}
              mergeState={mergeStateFor(mergeStates(), sessionProjectId(), entry().config?.workspacePath)}
              active={!bucket.priority && pinnedRow() !== "shortcut" && props.currentSessionId === entry().id}
              shortcutProject={bucket.priority && !props.mobile ? sessionProject()?.name || text("no_project_4fdaa950") : undefined}
              approval={needsApproval(entry())}
              unread={!needsApproval(entry()) && !quietSchedule(entry()) && (bucket.priority ? !running() : props.currentSessionId !== entry().id && isSessionUnread(entry(), readMarkers()))}
              running={running() && !needsApproval(entry())}
              activityUnconfirmed={props.activityUnconfirmed}
              projectId={sessionProjectId()}
              sectionId={sessionSection()}
              sections={sessionSections()}
              actionsPending={drag?.pending()}
              projectDragBound={drag?.bound() && !!dragProject()}
              dragHandle={drag && <Show when={dragProject()}>{id =>
                <drag.Handle source={{ kind: "session", projectId: id(), id: entry().id }} disabled={dragDisabled(id())}
                  label={`${text("sidebar_session_drag_hint")} · ${entry().title || text("new_session_c57c30bc")}`} />
              }</Show>}
              onMoveToCategory={props.categoryBrowsing && entry().kind === "root" && !entry().localTextChat && entry().createdAtExact
                ? () => setCategoryTarget({ id: entry().id, projectId: entry().config.projectId ?? null,
                  createdAt: entry().createdAtExact!, title: entry().title }) : undefined}
              onMoveToSection={movableProjectId() ? (id) => {
                const projectId = movableProjectId()
                if (!projectId) return
                const sessionId = entry().id
                const visit = props.currentSessionId
                const reveal = projectMode() && !query()
                void props.onMoveToSection(projectId, sessionId, id).then(saved => {
                  if (!saved || visit !== props.currentSessionId) return
                  if (reveal && projectMode() && !query()) {
                    revealDestination(projectId, id, bucketSessionIds(projectId, id, sessionId).indexOf(sessionId))
                  }
                  restoreRowFocus(sessionId)
                }).catch(props.onError)
              } : undefined}
              onSelect={() => { void select(entry().id) }}
              onRename={(title) => {
                try { void Promise.resolve(props.onRename(entry().id, title)).catch(props.onError) }
                catch (error) { props.onError(error) }
              }}
              onTogglePin={() => {
                const chat = entry()
                // The shortcut and its menu disappear together on unpin.
                if (pinnedRow() || !chat.pinned) restoreRowFocus(chat.id)
                toggleSessionPin(chat)
              }}
              onRegenerateTitle={() => props.onRegenerateTitle(entry().id)}
              titleGenerating={props.titleGenerating?.(entry().id)}
              onCopySessionId={() => props.onCopySessionId(entry().id)}
              onClear={() => props.onClear(entry())}
              onDelete={() => props.onDelete(entry())}
              selection={selection()}
            />
            <Show when={history() && historyCount() > 0}>
              <div class="ml-2 border-l border-sidebar-border pl-2">
                <SessionBucket chats={visibleHistory()} />
                <Show when={historyCount() < (history()?.length ?? 0)}>
                  <button type="button" class="w-full rounded px-2 py-1.5 text-left text-xs text-muted-foreground hover:bg-sidebar-accent"
                    onClick={() => setHistoryCount(count => count + PROJECT_PREVIEW_STEP)}>
                    {text("ui_review_show_more")}
                  </button>
                </Show>
              </div>
            </Show>
            </>
          )
        }}</For>
        <Show when={hasPreview() && hiddenCount() > 0}>
          <button type="button" class="flex w-full items-center gap-1 rounded-md px-2 py-1.5 text-left text-xs text-muted-foreground hover:bg-sidebar-accent"
            onClick={revealMore}>
            <ChevronRight class="size-3 shrink-0" aria-hidden="true" />
            {hiddenCount() > PROJECT_PREVIEW_STEP
              ? text("sidebar_reveal_more", { step: PROJECT_PREVIEW_STEP, remaining: hiddenCount() })
              : `${text("expand_00bd3960")} ${text("count_items", { count: hiddenCount() })}`}
          </button>
        </Show>
        <Show when={hasPreview() && expanded()}>
          <button type="button" ref={(element) => { collapseControl = element }}
            class="flex w-full items-center gap-1 rounded-md px-2 py-1.5 text-left text-xs text-muted-foreground hover:bg-sidebar-accent"
            onClick={foldPreview}>
            <ChevronRight class="size-3 shrink-0 rotate-90" aria-hidden="true" />
            {text("collapse_afd4b783")}
          </button>
        </Show>
      </>
    )
  }

  const movableRoom = (binding: DiscussionBinding, projectId: string) =>
    !props.mobile && !dragDisabled(projectId) && !!props.discussions?.actions?.canMove(binding)
      && !!discussionsByProject().get(projectId)?.some(entry => entry.group_id === binding.group_id && entry.revision === binding.revision)
  const roomDrag = createDiscussionDrag({
    enabled: movableRoom,
    sections: id => props.projects[id]?.sidebar?.sections ?? [],
    manage: request => props.discussions?.actions?.manage(request),
  })
  const DiscussionRows = (rowProps: { projectId: string | null; sectionId?: string | null; pending?: boolean }) => (
    <Show when={props.discussions}>{(navigation) => (
      <For each={roomsIn(rowProps.projectId, rowProps.sectionId)} keyed={(binding) => binding.group_id}>
        {binding => {
          const unreadId = createUniqueId()
          const unread = () => navigation().isUnread?.(binding())
          const context = createSidebarContextMenu(() => !rowProps.pending && props.ownerAccess && !selecting() && !!navigation().onMembers)
          const draggable = () => !!rowProps.projectId && movableRoom(binding(), rowProps.projectId)
          return <DiscussionLinks room={binding()} sessions={discussionSessions()} current={navigation().selected ? null : props.currentSessionId}
            disabled={selecting() || !!rowProps.pending} onSelect={id => { void select(id) }}>
            <div data-sidebar-discussion="" role="group" aria-label={text("discussion_title")} class="flex min-w-0 flex-1 items-center rounded-md hover:bg-sidebar-accent"
              onContextMenu={context.onContextMenu} onKeyDown={context.onKeyDown}>
              <button type="button" data-discussion-row={binding().group_id} title={binding().title}
              onPointerDown={event => { if (!rowProps.pending) roomDrag.start(event, binding(), rowProps.projectId) }}
              aria-current={navigation().selected === binding().group_id ? "page" : undefined}
              aria-describedby={unread() ? unreadId : undefined}
              onClick={event => { if (!roomDrag.suppress(event)) navigation().onSelect(binding()) }}
              style={navigation().selected === binding().group_id
                ? { "background-image": "linear-gradient(to right, var(--sidebar-primary) 3px, transparent 3px)" }
                : undefined}
              class={cn("mb-0.5 flex min-w-0 flex-1 items-center gap-1 rounded-md px-2 py-2 text-left text-sm outline-none hover:bg-sidebar-accent focus-visible:ring-2 focus-visible:ring-sidebar-ring",
                navigation().selected === binding().group_id && "bg-sidebar-accent text-sidebar-accent-foreground",
                (navigation().selected === binding().group_id || unread()) && "font-medium")}>
              <Show when={draggable()}>
                <GripVertical class={cn("size-3.5 shrink-0 text-muted-foreground", rowProps.pending && "invisible")} aria-hidden="true" />
              </Show>
              <span class="relative flex size-3.5 shrink-0 items-center justify-center">
                <Hash aria-hidden="true" class="size-3.5 shrink-0 text-muted-foreground" />
                <Show when={unread()}><SidebarUnreadDot besideIcon /></Show>
              </span>
              <span class="min-w-0 flex-1 truncate">{binding().title}</span>
              <Show when={unread()}>
                <span id={unreadId} hidden>{text("unread_messages_519491f4")}</span>
              </Show>
              </button>
              <Show when={props.ownerAccess && navigation().onMembers}>{open =>
                <DiscussionMenu binding={binding()} context={context} disabled={selecting() || rowProps.pending}
                  actions={navigation().actions} onMembers={() => open()(binding())} />
              }</Show>
            </div>
          </DiscussionLinks>
        }}
      </For>
    )}</Show>
  )

  const renderGroup = (group: () => ChatGroup, drag?: SidebarDragParts) => {
    const project = () => projectMode() ? props.projects[group().key] : undefined
    const manager = createMemo(() => {
      const current = project()
      return current && hasManagerEntry(current) ? managerChat(current) : undefined
    })
    const sessionCount = () => {
      const current = project()
      return current ? projectSessionCounts().get(current.id) ?? 0
        : groups().find((item) => item.key === group().key)?.chats.length ?? group().chats.length
    }
    const discussionCount = () => project() ? discussionsByProject().get(group().key)?.length ?? 0 : 0
    const countLabel = () => {
      const sessions = text("project_sessions", { count: sessionCount() })
      return discussionCount() ? text("project_sidebar_counts", {
        v0: sessions, v1: text("project_discussions", { count: discussionCount() }),
      }) : sessions
    }
    const DropTarget = drag?.Target ?? StaticDropTarget
    // A manifest update must not remount the focused Project actions.
    const hasProject = createMemo(() => Boolean(project()))
    const wrapProjectHeader = (header: JSX.Element) => (
      <DropTarget target={{ projectId: group().key, sectionId: null }}
        disabled={dragDisabled(group().key)} data-project-drop={drag?.pending() ? undefined : group().key} title={drag?.pending() ? undefined : text("sidebar_project_drop_hint")}
        class="rounded-md feedback-motion switch-feedback">{header}</DropTarget>
    )
    const context = createSidebarContextMenu(() => hasProject() && !drag?.pending())
    let openWorkAfterMenu: string | undefined
    const onProjectMenuClosed = () => {
      const id = openWorkAfterMenu
      openWorkAfterMenu = undefined
      context.restoreFocus()
      if (id) queueMicrotask(() => props.onOpenProjectWork(id))
    }
    const expanded = () => !!query() || (projectMode()
      ? disclosures().get(projectKey(group().key)) ?? !hasProject()
      : !closedDates().has(group().key))
    const toggle = () => {
      if (projectMode()) {
        setDisclosure(projectKey(group().key), !expanded())
        return
      }
      setClosedDates((previous) => {
        const next = new Set(previous)
        if (next.has(group().key)) next.delete(group().key)
        else next.add(group().key)
        return next
      })
    }
    return (
      <Disclosure label={group().label} expanded={expanded()} disabled={!!query()} onToggle={toggle}
        projectId={project()?.id} projectBusy={props.sections.busy().has(group().key)} contextMenu={context}
        pinnedGroup={group().key === "__pinned"} projectCount={hasProject() ? sessionCount() : undefined}
        compact={hasProject() && props.compactHeaders} detail={countLabel()} dateCount={projectMode() ? undefined : sessionCount()} stackedDetail={discussionCount() > 0}
        wrapHeader={hasProject() ? wrapProjectHeader : undefined}
        actions={<Show when={project()}>{(current) => <>
          <button type="button" aria-expanded={props.activeProjectWorkId === current().id ? "true" : "false"}
            aria-controls={props.activeProjectWorkId === current().id ? "project-work-pane" : undefined}
            aria-label={text("project_work_open_board", { project: current().name })}
            title={text("project_work_open_board", { project: current().name })}
            onClick={(event) => {
              event.currentTarget.focus({ preventScroll: true })
              props.onOpenProjectWork(current().id)
            }}
            class="shrink-0 whitespace-nowrap rounded px-1.5 py-1 text-xs text-muted-foreground outline-none hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring aria-expanded:bg-accent aria-expanded:text-foreground">
            <Kanban aria-hidden="true" class="size-3.5" /><span class="sr-only">{text("project_work_board")}</span>
          </button>
          <button type="button" aria-label={text("new_session_in_1e893198", { v0: current().name })}
            disabled={drag?.pending() || current().status !== "active"} onClick={() => openNewProjectChat(current().id)}
            class="shrink-0 rounded p-1 text-muted-foreground outline-none hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-default">
            <Plus class="size-4" />
          </button>
          <DropdownMenu open={context.open()} onOpenChange={context.setOpen}>
            <DropdownMenuTrigger ref={context.triggerRef} disabled={drag?.pending()} aria-haspopup="menu"
              aria-label={text("project_actions_4bc7fa27", { v0: current().name })}
              class="shrink-0 rounded p-1 text-muted-foreground outline-none hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring">
              <MoreHorizontal class="size-3.5" />
            </DropdownMenuTrigger>
            <DropdownMenuContent class="min-w-40 rounded-xl" onCloseAutoFocus={onProjectMenuClosed}>
              <DropdownMenuItem disabled={current().status === "archived"} onSelect={() => openNewProjectChat(current().id)}>
                <Plus />{text("new_session_58e21b87")}
              </DropdownMenuItem>
              <DropdownMenuItem onSelect={() => { openWorkAfterMenu = current().id }}>
                <List />{text("project_work_title")}
              </DropdownMenuItem>
              <DropdownMenuItem onSelect={() => setCategoryProject({ id: current().id })}>
                <List />{text("project_browse_categories")}
              </DropdownMenuItem>
              <DropdownMenuItem onSelect={() => toggleProjectPin(current().id)}>
                {pinnedProjects().has(current().id) ? <PinOff /> : <Pin />}
                {text(pinnedProjects().has(current().id) ? "unpin_c92179b7" : "pin_173f88d2")}
              </DropdownMenuItem>
              <Show when={props.ownerAccess}>
                <DropdownMenuItem onSelect={() => setSectionDialog({ id: current().id, mode: "create" })}>
                  <Plus />{text("sidebar_create_section")}
                </DropdownMenuItem>
                <DropdownMenuItem onSelect={() => setSectionDialog({ id: current().id, mode: "manage" })}>
                  <List />{text("sidebar_manage_sections")}
                </DropdownMenuItem>
                <Show when={props.onEditProject}>
                  <DropdownMenuItem disabled={current().status === "archived"} onSelect={() => props.onEditProject?.(current().id)}>
                    <Pencil />{text("edit_project_577feeef")}
                  </DropdownMenuItem>
                </Show>
              </Show>
              <DropdownMenuSeparator />
              <DropdownMenuItem disabled={!current().project_path} onSelect={() => {
                const path = current().project_path
                if (path) void openLocalFolder(path).catch(props.onError)
              }}>
                <FolderOpen />{text("show_in_file_manager_1280364b")}
              </DropdownMenuItem>
              <Show when={props.ownerAccess}>
                <DropdownMenuSeparator />
                <DropdownMenuItem disabled={archiveBusy()} onSelect={() => {
                  if (current().status === "archived") void changeArchive(current().id, false)
                  else { setArchiveError(null); setPendingArchive(current().id) }
                }}>
                  {current().status === "archived" ? <ArchiveRestore /> : <Archive />}
                  {text(current().status === "archived" ? "restore_project_52a1d56b" : "remove_local_project_e951cbd0")}
                </DropdownMenuItem>
              </Show>
            </DropdownMenuContent>
          </DropdownMenu>
        </>}</Show>}>
        <Show when={project()} fallback={<SessionBucket chats={group().chats} disclosureKey={group().key} drag={drag} />}>
          {(current) => {
            const sections = createMemo(() => getProjectSections(props.sections.preferences(), current().id, current().section))
            const managerId = () => current().project_manager_session_id
            const managerActive = () => !!managerId() && managerId() === props.currentSessionId
            const managerUnread = () => {
              const chat = manager()
              return !managerActive() && !!chat && isSessionUnread(chat, readMarkers())
            }
            return <>
              <Show when={hasManagerEntry(current()) && (!query() || matchesManager(current()))}>
                <ProjectManagerEntry projectId={current().id} sessionId={managerId()}
                  active={managerActive()} running={runningIds().has(managerId() ?? "")}
                  activityUnconfirmed={props.activityUnconfirmed}
                  unread={managerUnread()}
                  disabled={!props.booted || !!props.suspended || !!drag?.pending()}
                  onOpen={() => props.onOpenProjectManagerChat(current().id)} />
              </Show>
              <Show when={roomsIn(current().id).length > 0}>
                <div class="ms-3"><DiscussionRows pending={drag?.pending()} projectId={current().id} /></div>
              </Show>
              <Show when={sections().length > 0} fallback={<DropTarget target={{ projectId: current().id, sectionId: null }}
                disabled={dragDisabled(current().id)} data-project-section="" data-section-id="none" data-section-project={drag?.pending() ? undefined : current().id}
                aria-disabled={sectionUnavailable(current().id) ? "true" : "false"} class="mb-1 ms-3 rounded-md feedback-motion switch-feedback">
                <SessionBucket chats={group().chats} disclosureKey={projectKey(current().id)}
                  projectId={current().id} sections={sections()} drag={drag} />
              </DropTarget>}>
                <For each={[...sections(), { id: null, name: text("sidebar_no_section") }]} keyed={(section) => section.id}>
                  {(section) => {
                    const context = createSidebarContextMenu(() => props.ownerAccess && !drag?.pending())
                    const groupId = () => sectionKey(current().id, section().id)
                    const sectionOpen = () => disclosures().get(groupId()) === true
                    const selected = () => group().chats.filter((chat) =>
                      getSessionSection(props.sections.preferences(), current().id, chat.id, current().section) === section().id,
                    )
                    const rooms = () => roomsIn(current().id, section().id)
                    const detail = () => {
                      const sessions = text("project_sessions", { count: selected().length })
                      return rooms().length ? text("project_sidebar_counts", {
                        v0: sessions, v1: text("project_discussions", { count: rooms().length }),
                      }) : sessions
                    }
                    // The Project header remains the drop target for removing a section assignment.
                    return <Show when={(!query() && section().id !== null) || selected().length > 0 || rooms().length > 0}>
                      <DropTarget target={{ projectId: current().id, sectionId: section().id }} disabled={dragDisabled(current().id)}
                        data-project-section={section().name} data-section-id={section().id ?? "none"} data-section-project={drag?.pending() ? undefined : current().id}
                        aria-disabled={sectionUnavailable(current().id) ? "true" : "false"} class="mb-1 ms-3 rounded-md feedback-motion switch-feedback">
                        <Disclosure label={section().name} sectionHeader contextMenu={context} disabled={!!query()}
                          compact={props.compactHeaders} detail={detail()} stackedDetail={rooms().length > 0}
                          expanded={!!query() || sectionOpen()}
                          actions={<>
                            <Show when={drag && showDragHandle(current().id) && section().id !== LEGACY_PROJECT_SECTION_ID && section().id}>
                              {(id) => drag && <drag.Handle source={{ kind: "section", projectId: current().id, id: id() }}
                                disabled={dragDisabled(current().id)} label={`${text("sidebar_section_drag_hint")} · ${section().name}`} />}
                            </Show>
                            <Show when={!dragDisabled(current().id)}>
                              <button type="button" disabled={drag?.pending()} aria-label={text("sidebar_section_new_session", { v0: section().name })}
                                class="shrink-0 rounded p-1 text-muted-foreground outline-none hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
                                onClick={() => openNewProjectChat(current().id, section().id)}>
                                <SquarePen class="size-3.5" />
                              </button>
                            </Show>
                            <Show when={props.ownerAccess}>
                              <DropdownMenu open={context.open()} onOpenChange={context.setOpen}>
                                <DropdownMenuTrigger ref={context.triggerRef} disabled={drag?.pending()} aria-haspopup="menu" aria-label={text("sidebar_manage_sections")}
                                  class="shrink-0 rounded p-1 text-muted-foreground outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring">
                                  <MoreHorizontal class="size-3.5" />
                                </DropdownMenuTrigger>
                                <DropdownMenuContent onCloseAutoFocus={context.restoreFocus}>
                                  <Show when={!dragDisabled(current().id)}>
                                    <DropdownMenuItem onSelect={() => openNewProjectChat(current().id, section().id)}>
                                      <Plus />{text("sidebar_section_new_session", { v0: section().name })}
                                    </DropdownMenuItem>
                                  </Show>
                                  <DropdownMenuItem onSelect={() => setSectionDialog({ id: current().id, mode: "manage" })}>
                                    <List />{text("sidebar_manage_sections")}
                                  </DropdownMenuItem>
                                </DropdownMenuContent>
                              </DropdownMenu>
                            </Show>
                          </>}
                          onToggle={() => setDisclosure(groupId(), !sectionOpen())}>
                          <DiscussionRows pending={drag?.pending()} projectId={current().id} sectionId={section().id} />
                          <SessionBucket chats={selected()} disclosureKey={groupId()} projectId={current().id}
                            section={section()} sections={sections()} drag={drag} />
                          <Show when={selected().length === 0 && rooms().length === 0}>
                            <p class="px-2 py-2 text-xs text-muted-foreground">{text("sidebar_section_empty")}</p>
                          </Show>
                        </Disclosure>
                      </DropTarget>
                    </Show>
                  }}
                </For>
              </Show>
            </>
          }}
        </Show>
      </Disclosure>
    )
  }

  return (
    <>
      <Show when={drawerOpen()}>
        <button type="button" class="fixed inset-0 z-40 bg-black/50"
          aria-label={text("close_3fd47edc")} onClick={props.onDismiss} onKeyDown={dismissOnEscape} />
      </Show>
      <Show when={roomDrag.hint()}>{hint => (
        <div role="status" data-discussion-drop="" class="pointer-events-none fixed rounded-md border bg-popover px-3 py-2 text-sm text-popover-foreground shadow-md"
          style={{ left: Math.max(4, Math.min(hint().x + 12, window.innerWidth - 272)) + "px",
            top: Math.max(4, Math.min(hint().y + 12, window.innerHeight - 100)) + "px",
            "z-index": 60, "max-width": "16rem", "overflow-wrap": "anywhere" }}>
          {hint().target === undefined ? text("discussion_manage_reject")
            : text("discussion_manage_drop", { v0: hint().target ?? text("sidebar_no_section") })}
        </div>
      )}</Show>
      <aside
        ref={(element) => { drawer = element }}
        id="sidebar-navigation"
        aria-label={text("sessions_c980de33")}
        data-slot="sidebar"
        data-sidebar-mode={grouping()}
        inert={sidebarHidden()}
        tabindex={-1}
        onKeyDown={dismissOnEscape}
        style={{
          "--sidebar-w": typeof props.width === "number" ? `${props.width}px` : props.width,
          color: "var(--sidebar-foreground)",
        }}
        class={cn(
          "sidebar-drawer z-50 flex flex-col bg-sidebar",
          props.mobile ? "fixed inset-y-0 left-0 w-[85%] max-w-[21rem]" : "w-[var(--sidebar-w)]",
          sidebarHidden() && (props.mobile ? "-left-full -translate-x-full" : "hidden"),
          props.mobile && props.activeProjectWorkId && !props.open && "invisible",
        )}
      >
        <div class="sidebar-tools flex shrink-0 items-center px-3 py-2.5">
          <BrandMark class="size-7" />
          <span data-slot="sidebar-title" class="ml-2 text-base font-semibold tracking-tight">Bodhi</span>
          <div class="ml-auto flex items-center">
            <Button variant="ghost" size="icon" title={text("manage_projects_302f96cf")} aria-label={text("manage_projects_302f96cf")} onClick={(event) => { props.onOpenProjectManager(event.currentTarget); props.onClose() }}>
              <FolderClosed class="size-4" /><span class="sr-only">{text("manage_projects_302f96cf")}</span>
            </Button>
          </div>
          <Button size="icon" variant="ghost" class="size-8 text-muted-foreground"
            aria-label={text("collapse_sidebar_bb0b6e36")} title={text("collapse_sidebar_bb0b6e36")} onClick={() => props.mobile ? props.onDismiss() : props.onToggleCollapse()}>
            <Show when={props.mobile} fallback={<PanelLeftClose class="size-4" />}><X class="size-4" /></Show>
          </Button>
        </div>
        <div class="px-3 pb-2">
          <div class="sidebar-compose flex min-w-0 items-center">
            <Button id="sidebar-new-session" variant="ghost" class="min-w-0 flex-1 justify-start rounded-r-none" onClick={() => {
              props.onNewChat()
              props.onClose()
            }}>
              <SquarePen class="size-4" /><span class="truncate">{text("new_session_58e21b87")}</span>
            </Button>
            <DropdownMenu>
              <DropdownMenuTrigger as={Button} type="button" variant="ghost" size="icon" class="rounded-l-none border-s border-white/30 dark:border-black/20"
                ref={(element: HTMLButtonElement) => { newActionsTrigger = element }}
                aria-label={text("discussion_manage_new_actions")} title={text("discussion_manage_new_actions")}>
                <Plus class="size-4" />
              </DropdownMenuTrigger>
              <DropdownMenuContent>
                <Show when={props.discussions}>{navigation =>
                  <DropdownMenuItem onSelect={() => navigation().onCreate()}>
                    <MessageSquarePlus />{text("discussion_create")}
                  </DropdownMenuItem>
                }</Show>
                <DropdownMenuItem onSelect={() => { props.onOpenProjectManager(newActionsTrigger); props.onClose() }}>
                  <FolderClosed />{text("new_project_0e1a7040")}
                </DropdownMenuItem>
                <Show when={activeProjectForSection()}>{id =>
                  <DropdownMenuItem onSelect={() => setSectionDialog({ id: id(), mode: "create", fromNewActions: true })}>
                    <Plus />{text("sidebar_create_section")}
                  </DropdownMenuItem>
                }</Show>
                <Show when={props.discussions?.actions}>{actions => <>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem onSelect={() => actions().manage({ action: "archives" })}>
                    <ArchiveRestore />{text("discussion_manage_archives")}
                  </DropdownMenuItem>
                </>}</Show>
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        </div>
        <div class="px-3">
          <div class="sidebar-search relative" data-filtering={query() ? "" : undefined}>
            <Search class="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" />
            <Input ref={(element) => { searchInput = element }} value={search()}
              onInput={(event) => setSearch(event.currentTarget.value)} onKeyDown={onSearchKeyDown}
              onCompositionStart={() => { searchComposing = true }} onCompositionEnd={() => { searchComposing = false }}
              onBlur={() => { searchComposing = false }} aria-label={text("search_sessions_feb95554")}
              placeholder={text("search_sessions_feb95554")} title={text("sidebar_search_sessions_projects")}
              class={cn("pl-8 shadow-none", !props.mobile && props.onOpenPalette && !search() ? "pr-16" : "pr-12")} />
            <Show when={!props.mobile && props.onOpenPalette && !search()}>
              <button type="button" title={text("search_sessions_or_actions_b2a0f9e8")}
                aria-label={text("search_sessions_or_actions_b2a0f9e8")} aria-keyshortcuts="Meta+k Control+k"
                onClick={(event) => props.onOpenPalette?.(event.currentTarget)}
                class="absolute right-1.5 top-1/2 -translate-y-1/2 rounded-md px-1.5 py-0.5 text-xs text-muted-foreground hover:bg-accent">
                <kbd class="font-sans">{/Mac|iPhone|iPad/.test(navigator.platform) ? "⌘ K" : "Ctrl K"}</kbd>
              </button>
            </Show>
            <Show when={search()}>
              <button type="button" onClick={clearSearch} aria-label={text("clear_bce23772")}
                class="absolute right-1 top-1/2 -translate-y-1/2 rounded p-1 text-muted-foreground hover:text-foreground">
                <X class="size-3.5" />
              </button>
            </Show>
          </div>
        </div>
        <div class="sidebar-status mx-3" data-activity={priorityChats().length > 0 ? "" : undefined}>
          <SupervisorEntry chat={supervisor()} active={props.currentSessionId === DEFAULT_SUPERVISOR_SESSION_ID}
            personalBotEnabled={props.personalBotEnabled}
            unread={Boolean(supervisor() && isSessionUnread(supervisor()!, readMarkers()))}
            busy={supervisorOpening()} running={Boolean(supervisor() && props.isRunning(supervisor()!))}
            activityUnconfirmed={props.activityUnconfirmed}
            disabled={!props.booted || supervisorOpening()}
            onSelect={() => { void openSupervisor() }}
            onRename={props.onRename} onClear={props.onClear} />
          <Show when={supervisorError()}>
            <p role="alert" class="px-2 pb-2 text-sm text-destructive">{supervisorError()}</p>
          </Show>
          <Show when={props.ledger}>{(ledger) => (
            <Button variant="ghost" class={cn("w-full justify-start gap-2 px-3", ledger().active && "bg-sidebar-accent font-semibold")}
              aria-current={ledger().active ? "page" : undefined} onClick={() => { ledger().open(); props.onClose() }}>
              <NotebookTabs class="size-4" />Ledger
              <Show when={ledger().pending > 0}><span class="ml-auto rounded-md bg-background px-2 text-xs">{ledger().pending}</span></Show>
            </Button>
          )}</Show>
          <Show when={priorityChats().length > 0}>
            <section aria-label={text(props.mobile ? "sidebar_priority" : "sidebar_now")}>
              <Show when={pendingCount() > 0}>
                <Button type="button" variant="ghost" size="icon" class="sidebar-read-all float-right"
                  aria-label={text("sidebar_mark_all_read")} title={text("sidebar_mark_all_read")} onClick={markAllRead}>
                  <CheckCheck class="size-4" aria-hidden="true" />
                </Button>
              </Show>
              <details class="sidebar-activity" open={approvalCount() > 0 || questionCount() > 0 || undefined}>
                <summary class="flex cursor-pointer list-none items-center gap-1.5 rounded-lg px-2 text-xs tabular-nums hover:bg-sidebar-accent">
                  <Activity class="size-3.5 shrink-0" aria-hidden="true" />
                  {text("sidebar_activity")} {priorityChats().length}
                  <span class="sr-only">
                    <Show when={approvalCount()}>{text("sidebar_approval")}{approvalCount()} </Show>
                    <Show when={questionCount()}>{text("org_wait_user")}{questionCount()} </Show>
                    <Show when={runningCount()}>{text(props.activityUnconfirmed ? "session_activity_unconfirmed" : "running_1f0eb99b")}{runningCount()} </Show>
                    <Show when={pendingCount()}>{text("unread_messages_519491f4")}{pendingCount()}</Show>
                  </span>
                </summary>
                <div class="max-h-[32dvh] overflow-y-auto">
                  <SessionBucket chats={priorityChats()} priority />
                </div>
              </details>
            </section>
          </Show>
        </div>
        <Show when={props.quick && !selecting() && props.quick}>{(entry) => {
          // Mount once per disclosure so collapsing it keeps the draft and picker state.
          const [opened, setOpened] = createSignal(false)
          return <details class="sidebar-quick mx-3 shrink-0" onToggle={event => {
            if (event.currentTarget.open) setOpened(true)
          }}>
            <summary class="flex cursor-pointer items-center gap-2 rounded-md px-3 py-2 text-sm hover:bg-sidebar-accent">
              <ListChecks class="size-4" aria-hidden="true" />{text("quick_task")}
              <ChevronRight class="ml-auto size-3.5 text-muted-foreground" aria-hidden="true" />
            </summary>
            <Show when={opened()}><LazyQuickTask view="QuickTaskEntry" entry={entry()} /></Show>
          </details>
        }}</Show>
        <div class="mx-3 mb-1 flex items-center gap-1 border-b border-sidebar-border">
          <div class="sidebar-view relative flex min-w-0 flex-1" data-project={projectMode() ? "" : undefined}>
            <button type="button" class={viewButton} aria-pressed={projectMode() ? "false" : "true"} onClick={() => { if (projectMode()) changeGrouping() }}
              aria-label={projectMode() ? text("switch_to_recent_view_fce00dbe") : text("recent_997a5e6e")}>
              <Clock3 class="size-3.5 shrink-0" aria-hidden="true" />
              <span class="truncate">{text("recent_997a5e6e")}</span>
            </button>
            <button type="button" class={viewButton} aria-pressed={projectMode() ? "true" : "false"} onClick={() => { if (!projectMode()) changeGrouping() }}
              aria-label={projectMode() ? text("project_79f326be") : text("switch_to_project_view_43561b9a")}>
              <FolderClosed class="size-3.5 shrink-0" aria-hidden="true" />
              <Show when={props.sections.busy().size > 0} fallback={<span class="truncate">{text("project_79f326be")}</span>}>
                <span role="status" class="truncate">{text("sidebar_sections_saving")}</span>
              </Show>
            </button>
          </div>
          <Show when={!selecting() && props.booted && rootChats().length > 0 && props.deletion}>{(deletion) => (
            <Button type="button" variant="ghost" size="icon" class="size-8 text-muted-foreground"
              aria-label={text("session_delete_start_selection")} title={text("session_delete_start_selection")}
              onClick={deletion().startSelection}><ListChecks class="size-4" aria-hidden="true" /></Button>
          )}</Show>
        </div>
        <Show when={props.deletion?.selection()}>{(selection) => (
          <div class="flex flex-wrap items-center gap-1 px-3">
            <Button type="button" size="sm" variant="outline" disabled={!selection().targets.length}
              onClick={() => { if (props.deletion?.openBatch()) props.onDismiss() }}>
              {text("session_delete_review_selection", { count: selection().targets.length })}
            </Button>
            <Button type="button" size="sm" variant="ghost" onClick={() => props.deletion?.cancelSelection()}>
              {text("session_delete_cancel_selection")}
            </Button>
          </div>
        )}</Show>
        {/* Keep absolutely positioned status labels inside the list's scroll range. */}
        <div class="sidebar-list relative min-h-28 flex-1 overflow-y-auto px-2 pb-3">
          <Show when={props.messageSearchEnabled && searchActive()} fallback={emptySearch()}>
            <LazySessionContentSearch query={searchText()} emptySessions={emptySearch()}
              onSelect={(match) => { void select(match.session_id, match.message_id) }} />
          </Show>
          <Show when={shownDiscussions(null).length > 0}>
            <section class="mb-2" aria-label={text("discussion_title")}>
              <h2 class="px-2 pb-1 pt-2 text-xs font-semibold text-muted-foreground">{text("discussion_title")}</h2>
              <DiscussionRows projectId={null} />
            </section>
          </Show>
          <Show when={projectMode() && Object.values(props.projects).some((project) =>
            project.sidebar === undefined && getProjectSections(props.sections.preferences(), project.id, project.section).length
          )}>
            <p role="status" class="px-3 py-2 text-xs text-muted-foreground">{text("sidebar_sections_unavailable")}</p>
          </Show>
          <For each={Object.entries(props.sections.failures()).filter(([id]) => props.projects[id] && id !== sectionDialog()?.id)}
            keyed={([id]) => id}>
            {(entry) => <p role="alert" class="px-3 py-2 text-xs text-destructive">
              {props.projects[entry()[0]].name} · {text(sectionWriteErrorText[entry()[1]])}
            </p>}
          </For>
          <Show when={!rootChats().length && !searchActive()}>
            <p class="px-2 py-4 text-xs text-muted-foreground">{text(props.booted ? "no_sessions_yet_69e71f03" : "loading_4927a53b")}</p>
          </Show>
          <Show when={projectMode() && searchActive() && shownGroups().length > 0}>
            <p role="status" class="sidebar-search-result px-2 py-1 text-xs text-muted-foreground">{text("sidebar_search_temporary_expansion")}</p>
          </Show>
          <Show when={projectDragAvailable()} fallback={<For each={shownGroups()} keyed={(group) => group.key}>{(group) => renderGroup(group)}</For>}>
            <SidebarProjectTree projects={props.projects} chats={rootChats()} preferences={props.sections.preferences()} busy={props.sections.busy()}
              scopeKey={JSON.stringify([props.currentSessionId, query(), props.open, props.collapsed, props.suspended, categoryProject(), categoryTarget()?.id, sectionDialog(), pendingArchive()])}
              onMoveCategory={props.categoryBrowsing && !props.mobile ? (drop) => {
                if (!categoryTarget()) setCategoryTarget({ id: drop.before.id, createdAt: drop.before.createdAt,
                  projectId: drop.before.projectId, title: drop.title, drop })
              } : undefined}
              onOpenSession={id => { void select(id) }} onMoveSession={moveSession} onMoveSection={moves.moveSection}>
              {(drag) => <For each={shownGroups()} keyed={(group) => group.key}>{(group) => renderGroup(group, drag)}</For>}
            </SidebarProjectTree>
          </Show>
          <Show when={searchResults()?.hasMore}>
            <button type="button" class="flex w-full items-center gap-1 rounded-md px-2 py-1.5 text-left text-xs text-muted-foreground hover:bg-sidebar-accent"
              onClick={revealSearchResults}>
              <ChevronRight class="size-3 shrink-0" aria-hidden="true" />
              {text("picker_show_more")}
            </button>
          </Show>
          <Show when={!query() && older().length > 0}>
            <Disclosure label={text("earlier_c56a5bb6")} expanded={olderOpen()} onToggle={() => setOlderOpen((value) => !value)}
              detail={`${text("count_days", { count: older().length })} · ${text("project_sessions", { count: olderCount() })}`}>
              <For each={olderShown()} keyed={(group) => group.key}>{(group) => renderGroup(group)}</For>
              <Show when={olderHidden() > 0}>
                <button type="button" class="flex w-full items-center gap-1 rounded-md px-2 py-1.5 text-left text-xs text-muted-foreground hover:bg-sidebar-accent"
                  onClick={() => setOlderReveal((current) => current + OLDER_DAY_STEP)}>
                  <ChevronRight class="size-3 shrink-0" aria-hidden="true" />
                  {olderHidden() > OLDER_DAY_STEP
                    ? `${text("sidebar_reveal_days", { count: OLDER_DAY_STEP })} · ${text("sidebar_remaining_days", { count: olderHidden() })}`
                    : text("sidebar_reveal_days", { count: olderHidden() })}
                </button>
              </Show>
            </Disclosure>
          </Show>
        </div>
        <footer class="mx-3 border-t border-sidebar-border py-2">
          <div class="flex items-center gap-1">
            <Button variant="ghost" title={text("system_settings_68ea5dd4")} class="min-w-0 flex-1 justify-start gap-2" onClick={(event) => { props.onOpenSettings(event.currentTarget); props.onClose() }}>
              <Cog class="size-4" /><span class="truncate">{text("system_settings_68ea5dd4")}</span>
            </Button>
            <Show when={boardProjects().length > 0}>
              <DropdownMenu>
                <DropdownMenuTrigger as={Button} ref={(element: HTMLButtonElement) => { boardMenuTrigger = element }}
                  variant="ghost" size="icon" title={text("project_work_choose_board")} aria-label={text("project_work_choose_board")}>
                  <Kanban class="size-4" aria-hidden="true" /><span class="sr-only">{text("project_work_choose_board")}</span>
                </DropdownMenuTrigger>
                <DropdownMenuContent class="min-w-40" onCloseAutoFocus={openBoardAfterProjectChoice}>
                  <For each={boardProjects()} keyed={(project) => project.id}>{(project) => (
                    <DropdownMenuItem onSelect={() => { selectedBoardProject = project().id }}>
                      {project().status === "archived" ? text("archived_01a84e81", { v0: project().name }) : project().name}
                    </DropdownMenuItem>
                  )}</For>
                </DropdownMenuContent>
              </DropdownMenu>
            </Show>
            <Show when={props.onOpenWorktrees}>
              <Button variant="ghost" size="icon" title={text("worktrees_title")} aria-label={text("worktrees_title")} onClick={() => { props.onOpenWorktrees?.(); props.onClose() }}>
                <GitBranch class="size-4" /><span class="sr-only">{text("worktrees_title")}</span>
              </Button>
            </Show>
            <Button variant="ghost" size="icon" aria-label={themeLabel()} title={themeLabel()}
              onClick={() => themeStore.getState().toggleTheme()}>
              <Show when={dark()} fallback={<Moon aria-hidden="true" class="size-4" />}><Sun aria-hidden="true" class="size-4" /></Show>
            </Button>
            <Show when={props.onOpenOnboarding}>
              <Button variant="ghost" size="icon" aria-label={text("first_conversation_guide")} title={text("first_conversation_guide")}
                onClick={() => props.onOpenOnboarding?.()}><CircleHelp aria-hidden="true" class="size-4" /></Button>
            </Show>
          </div>
        </footer>
      </aside>
      <Show when={props.categoryBrowsing && categoryTarget()} keyed>{(target) => (
        <Loading>
          <SessionCategoryDialog target={target} drop={target.drop} sessionTitle={target.title}
            projectName={target.projectId ? props.projects[target.projectId]?.name ?? text("unknown_project_9714067d") : text("unassigned_52496e5a")}
            onClose={() => {
              setCategoryTarget(null)
              restoreRowFocus(target.id)
            }}
            onView={(category) => {
              setCategoryTarget(null)
              if (target.projectId) setCategoryProject({ id: target.projectId, category })
            }} />
        </Loading>
      )}</Show>
      <Show when={categoryProject()} keyed>{(scope) => (
        <Show when={props.projects[scope.id]}>{(project) => (
          <Loading>
            <ProjectCategoryBrowser project={project()} supported={!!props.categoryBrowsing}
              initialCategory={scope.category} membership={categoryMembership()}
              onNewTask={props.quick && !props.quick.disabled ? (category) => {
                setCategoryProject(null)
                props.onCategoryTask?.(scope.id, category)
              } : undefined}
              onClose={() => setCategoryProject(null)}
              onSelect={(sessionId) => { setCategoryProject(null); void select(sessionId, undefined, scope.id) }} />
          </Loading>
        )}</Show>
      )}</Show>
      <Show when={sectionDialog()} keyed>{(scope) => (
        <Show when={props.ownerAccess && props.projects[scope.id]}>{(project) => (
          <ProjectSectionDialog projectName={project().name} mode={scope.mode}
            sections={getProjectSections(props.sections.preferences(), scope.id, project().section)}
            unavailable={project().sidebar === undefined} busy={props.sections.busy().has(scope.id)} error={props.sections.failures()[scope.id]}
            onCreate={async (name) => {
              const saved = await props.sections.update(scope.id, previous => createProjectSection(previous, scope.id, name, project().section))
              if (saved && !query()) setDisclosure(projectKey(scope.id), true)
              return saved
            }}
            onRemove={(id) => props.sections.update(scope.id, (previous) => removeProjectSection(previous, scope.id, id, project().section))}
            onClose={() => {
              setSectionDialog(null)
              // The originating menu item unmounts when the dialog opens.
              if (scope.fromNewActions) requestAnimationFrame(() => {
                if (!sectionDialog() && !sidebarHidden() && !props.suspended) restoreCommandFocus(newActionsTrigger)
              })
            }} />
        )}</Show>
      )}</Show>
      <Show when={archiveProject()}>{(project) => (
        <ConfirmActionDialog open={props.ownerAccess} title={text("remove_bdb7b58b", { v0: project().name })}
          description={text("the_project_will_be_removed_from_new_session_choices_ex_d355c682")}
          confirmLabel={text("remove_project_84663136")} busy={archiveBusy()} error={archiveError()}
          onClose={() => setPendingArchive(null)} onConfirm={() => { void changeArchive(project().id, true) }} />
      )}</Show>
    </>
  )
}
