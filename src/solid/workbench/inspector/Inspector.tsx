import { createEffect, createMemo, createSignal, For, Show, untrack } from "solid-js"
import type { JSX } from "@solidjs/web"
import { ArrowRight, Copy, FileDiff, Folder, FolderGit2, Pencil, SlidersHorizontal, X } from "@lucide/solid"
import { uiList } from "@shared/i18n/text"
import { appStore, selectCurrentChat } from "@shared/store/appStore/state"
import { isBusyPhase } from "@shared/store/appStore/slices/executionStateSlice"
import { providerStore } from "@shared/store/appStore/slices/providerState"
import { cn } from "@/lib/utils"
import { isDefaultSupervisor } from "@/lib/supervisor"
import { collectSessionFileChanges, groupSessionFileChanges, summarizeSessionFileChangeGroups, type SessionFileChangeGroup } from "@/lib/sessionFileChanges"
import { displayFileChangePath } from "@/lib/chat/fileChangePresentation"

import { createUiText } from "../../shell/uiText"
import { createStoreSelector } from "../../state/createStoreSelector"
import { Button } from "../../ui/button"
import { ActorSnapshotPanel } from "./ActorSnapshotPanel"
import { createManagedNavigation } from "./createManagedNavigation"
import { GoalSection } from "./GoalSection"
import type { SessionFeaturePage, SessionFeatureTools } from "../../chat/status/sessionFeatures"
import { Organization, type OrganizationActions } from "./Organization"
import { InspectorScene } from "./InspectorScene"
import { LazySupervisorManagedSessionsPanel } from "./LazySupervisorManagedSessionsPanel"
import { CompactionHistoryPanel } from "./CompactionHistoryPanel"
import { CacheDiagnosticsPanel } from "./CacheDiagnosticsPanel"
import { SessionMetricsDetails } from "./SessionMetricsDetails"
import { createInspectorMetrics, type RuntimePhase } from "./inspectorMetrics"
import { SessionRuntime } from "./SessionRuntime"
import "./inspector.css"
import { ContextUsageDetails, InspectorRow, PrefixCacheDetails } from "./UsageDetails"

export interface InspectorProps extends OrganizationActions {
  sessionId: string | null
  open: boolean
  featureTools?: SessionFeatureTools
  goalRequest?: { section: SessionFeaturePage | "usage" }
  usageRequest?: object
  onClose?: () => void
  workspace?: string | null
  fileChangeGroups?: readonly SessionFileChangeGroup[]
  historyStatus?: string | null
  status?: JSX.Element
  onIncludeChildren?: () => void
  onEditWorkspace?: () => void
  onOpenReview?: (fileId?: string) => void
  onRevealSource?: (session: string, id: string) => void
  onCopySessionId: (sessionId: string) => void
  onSelectActor?: (actorId: string) => void
  selectedActorId?: string | null
}

const taskStatus = {
  pending: { icon: "", class: "text-muted-foreground", label: "session_task_dag_pending" },
  in_progress: { icon: "", class: "activity-pulse", label: "ticket_in_progress_5026a63b" },
  completed: { icon: "✓", class: "", label: "completed_f28461bb" },
  blocked: { icon: "!", class: "text-destructive", label: "session_task_dag_blocked" },
  skipped: { icon: "–", class: "text-muted-foreground", label: "skipped_71e95b28" },
  failed: { icon: "✗", class: "text-destructive", label: "failed_28384d7a" },
} as const

export function Inspector(props: InspectorProps) {
  return <Show when={props.open}><InspectorContent {...props} /></Show>
}

function InspectorContent(props: InspectorProps) {
  const text = createUiText()
  const sessionId = () => props.sessionId
  const byId = createStoreSelector(appStore, (state) => state.chats)
  const currentChat = createStoreSelector(appStore, selectCurrentChat)
  const chat = createMemo(() => {
    const id = sessionId()
    return id ? byId().find((item) => item.id === id) : currentChat()
  })
  const config = () => chat()?.config
  const execution = createStoreSelector(appStore, (state) => {
    const id = sessionId()
    return id !== null ? state.executionBySession[id]?.phase : undefined
  })
  const runActive = () => isBusyPhase(execution())
  const phase = createMemo<RuntimePhase>(() => {
    const current = chat()
    if (execution() === "waiting_user_answer" || current?.activity?.startsWith("waiting_")
      || current?.planMode?.status === "awaiting_approval" || current?.lastRunStatus === "suspended") return "waiting"
    return runActive() || current?.isRunning || current?.activity === "running" ? "running" : "idle"
  })
  const metrics = createInspectorMetrics(sessionId, phase)
  const rootId = () => chat()?.kind === "root" ? chat()!.id : chat()?.rootSessionId ?? null
  const descendants = createMemo(() => byId().find((item) => item.id === rootId())?.subagentCount ?? null)
  const liveUsage = createStoreSelector(appStore, (state) => state.tokenUsages)
  const taskLists = createStoreSelector(appStore, (state) => state.taskLists)
  const taskListVersion = createStoreSelector(appStore, (state) => {
    const id = sessionId()
    return id ? state.taskListVersions[id] : undefined
  })
  const evaluations = createStoreSelector(appStore, (state) => state.evaluationStates)
  const usage = () => (sessionId() ? liveUsage()[sessionId()!] : undefined) ?? config()?.tokenUsage
  const taskList = () => sessionId() ? taskLists()[sessionId()!] : undefined
  const evaluation = () => sessionId() ? evaluations()[sessionId()!] : undefined
  const evaluationReason = () => evaluation()?.isEvaluating ? null : evaluation()?.reasoning
  const evaluationUsesEarlierTaskState = () => {
    // Applying an evaluation can itself advance the version of its input.
    const generation = evaluation()?.generation
    const version = taskListVersion()
    return generation !== undefined && version !== undefined && generation < version
  }
  const providerState = createStoreSelector(providerStore, (state) => state)
  const provider = createMemo(() => {
    const id = config()?.model_ref?.provider
    return id ? providerState().getProviderDisplayLabel(id) : null
  })
  const isSupervisor = () => { const selected = chat(); return selected && isDefaultSupervisor(selected) }
  const groups = createMemo(() => props.fileChangeGroups ?? groupSessionFileChanges(
    collectSessionFileChanges(sessionId() ? chat()?.messages ?? [] : []), props.workspace ?? undefined,
  ))
  const fileSummary = createMemo(() => summarizeSessionFileChangeGroups(groups()))
  const canReviewSubagents = () => Boolean(props.onOpenReview && chat()?.kind === "root" && descendants())
  const actorSessionId = () => {
    const session = chat()
    return session && !session.localTextChat ? sessionId() : null
  }
  createEffect(actorSessionId, (id) => {
    if (id) void appStore.getState().loadTaskList(id).catch(() => {})
  })

  const Actors = (input: { active: boolean }) => <ActorSnapshotPanel rootId={rootId()} active={input.active && props.open}
    initiallyCollapsed={!isSupervisor() && (!props.selectedActorId || props.selectedActorId === rootId())}
    selectedActorId={props.selectedActorId ?? sessionId()} descendantCountHint={descendants()} onSelectActor={(id) => props.onSelectActor?.(id)} />
  const tasks = createMemo(() => taskList()?.items ?? [])
  const [tasksOpen, setTasksOpen] = createSignal(true)
  createEffect(sessionId, () => { setTasksOpen(true) })
  const tasksById = createMemo(() => new Map(tasks().map(task => [task.id, task])))
  const done = createMemo(() => tasks().filter((task) => task.status === "completed").length)
  const model = () => config()?.model_ref?.model || config()?.model
  let directory!: HTMLDetailsElement
  const showDirectory = () => {
    directory.open = true
    directory.querySelector("summary")?.focus({ preventScroll: true })
    directory.scrollIntoView({ block: "nearest" })
  }
  const folder = () => props.workspace?.split(/[\\/]/).filter(Boolean).at(-1) || props.workspace || text("default_directory_4ff28651")

  return <div class="flex min-h-0 min-w-0 flex-1 flex-col" data-inspector>
    <Show when={props.onClose}>
      <div class="flex items-center justify-between px-4 py-3">
        <span class="text-sm font-semibold">{text("inspector_fc48a7f2")}</span>
        <Button size="icon" variant="ghost" aria-label={text("close_inspector_ac416b66")} onClick={() => props.onClose?.()}><X /></Button>
      </div>
    </Show>
    <div class="inspector-content min-h-0 min-w-0 flex-1 overflow-y-auto [overflow-wrap:anywhere]">
      <Show when={chat()}>{(current) => (
        <div class="inspector-identity">
          <Organization session={current()} managerProjectId={props.managerProjectId} onProjectBoard={props.onProjectBoard}
            onProjectSession={props.onProjectSession} supervisorTickets={props.supervisorTickets} onSupervisorTicket={props.onSupervisorTicket}
            header={(role, activity) => <header data-inspector-session>
              <InspectorScene />
              <div class="inspector-title">
                <h2 class="truncate" title={current().title || current().id}>{current().title || current().id}</h2>
                <span class="inspector-phase" data-phase={phase()} title={current().activity?.startsWith("waiting_") ? activity : undefined}>
                  {phase() === "waiting" ? text("inspector_runtime_waiting")
                    : phase() === "running" ? text("running_1f0eb99b") : activity ?? text("org_activity_idle")}
                </span>
              </div>
              <div class="inspector-meta">
                <button type="button" onClick={showDirectory} title={props.workspace || text("working_directory_3db7b06b")}>
                  <Folder aria-hidden="true" /><span class="truncate">{folder()}</span>
                </button>
                <Show when={model()}>{name => <span title={[provider(), name()].filter(Boolean).join(" · ")}>{name()}</span>}</Show>
                <h3 title={role}>{role}</h3>
              </div>
            </header>} />
        </div>
      )}</Show>
      <SessionRuntime metrics={metrics} currentTask={tasks().find(task => task.status === "in_progress")?.description}
        goalRequest={props.goalRequest} usageRequest={props.usageRequest} />
      <Show when={tasks().length || evaluation()?.isEvaluating || evaluationReason()}>
        <section class="inspector-row inspector-section">
          <h3>
            <button type="button" class="inspector-label" data-inspector-tasks aria-expanded={tasks().length ? (tasksOpen() ? "true" : "false") : undefined}
              disabled={!tasks().length} onClick={() => setTasksOpen((open) => !open)}>
              {text("task_list_a4ea7d95")}
              <Show when={tasks().length > 0}>
                <span class="shrink-0 text-[13px] font-normal tabular-nums text-muted-foreground">{done()} / {tasks().length}</span>
                <span class="inspector-segments" aria-hidden="true">
                  <Show when={tasks().length <= 16} fallback={<span data-status="completed" style={{ width: (done() / tasks().length * 100) + "%" }} />}>
                    <For each={tasks()} keyed={(task) => task.id}>{task => <span data-status={task().status} />}</For>
                  </Show>
                </span>
              </Show>
            </button>
          </h3>
          <Show when={evaluation()?.isEvaluating}>
            <p class="mb-2 flex items-center gap-1.5 text-xs text-primary"><span class="activity-pulse" aria-hidden="true" />{text("evaluating_task_progress_602a2eb0")}</p>
          </Show>
          <Show when={tasksOpen() && tasks().length}>
            <ul class="inspector-tasks"><For each={tasks()} keyed={(task) => task.id}>{(task) => {
              const status = () => taskStatus[task().status] ?? taskStatus.pending
              const outstanding = createMemo(() => (task().depends_on ?? []).flatMap(id => {
                const prerequisite = tasksById().get(id)
                return prerequisite?.status === "completed" ? [] : [prerequisite?.description.trim() || id]
              }))
              return <li data-status={task().status}>
                <span role="img" aria-label={text(status().label)} title={text(status().label)}
                  class={cn("inspector-task-mark", status().class)}>{status().icon}</span>
                <span class="min-w-0">{task().description}
                  <Show when={(task().status === "blocked" || task().status === "pending") && outstanding().length}>
                    <span class="mt-1 block text-xs text-muted-foreground">{text("org_task_dependency", { items: uiList(outstanding()) })}</span>
                  </Show>
                </span>
                <Show when={task().status === "in_progress"}><small aria-hidden="true">{text(status().label)}</small></Show>
              </li>
            }}</For></ul>
          </Show>
          <Show when={evaluationReason()}>{(reasoning) => (
            <div class="mt-2 rounded bg-muted/60 px-2 py-1.5 text-[11px] leading-relaxed text-muted-foreground">
              <h3 class="font-medium">{text(evaluationUsesEarlierTaskState()
                ? "task_evaluation_based_on_earlier_state" : "last_task_evaluation")}</h3>
              <p>{reasoning()}</p>
            </div>
          )}</Show>
        </section>
      </Show>
      <Show when={props.historyStatus || groups().length || canReviewSubagents() || props.onIncludeChildren}>
        <section class="inspector-row inspector-section">
          <Show when={groups().length && (sessionId() ?? true)} keyed fallback={<h3 class="inspector-label">{text("file_changes_4d016b2f")}</h3>}>
            <details class="inspector-files" open>
              <summary>
                {text("file_changes_4d016b2f")}
                <span class="inspector-file-count" title={text("count_files", { count: fileSummary().fileCount })}>{fileSummary().fileCount}</span>
                <ChangeCounts added={fileSummary().addedLines} removed={fileSummary().removedLines} />
              </summary>
              <For each={groups()} keyed={(group) => group.id}>{(group) => {
                const path = createMemo(() => displayFileChangePath(group().filePath, "relative", props.workspace ?? undefined))
                const name = () => path().slice(path().lastIndexOf("/") + 1)
                const parent = () => path().includes("/") ? path().slice(0, path().lastIndexOf("/")) || "/" : ""
                const extension = () => name().match(/\.([a-z0-9]{1,3})$/i)?.[1]
                return <button type="button" class="inspector-file" disabled={!props.onOpenReview}
                  onClick={() => props.onOpenReview?.(group().id)} title={text("view_in_review_93af0688", { v0: path() })}>
                  <span class="inspector-file-type" aria-hidden="true">
                    <Show when={extension()} fallback={<FileDiff />}>{extension()}</Show>
                  </span>
                  <span class="inspector-file-name" title={group().filePath}>
                    <span class="truncate">{name()}</span>
                    <Show when={parent()}>{folder => <small class="truncate">{folder()}</small>}</Show>
                  </span>
                  <Show when={group().changes.length > 1}>
                    <small>{text("count_changes", { count: group().changes.length })}</small>
                  </Show>
                  <ChangeCounts added={group().addedLines} removed={group().removedLines} />
                </button>
              }}</For>
            </details>
          </Show>
          <div class="inspector-file-status">
            <Show when={props.historyStatus}><p role="status" class="text-xs text-muted-foreground">{props.historyStatus}</p></Show>
            {props.status}
            <Show when={props.onIncludeChildren}>
              <button type="button" class="text-start text-xs text-primary hover:underline"
                onClick={() => props.onIncludeChildren?.()}>{text("inspector_include_children")}</button>
            </Show>
          </div>
          <div class="flex flex-wrap items-center gap-x-2 text-xs text-muted-foreground">
            <Show when={fileSummary().editCount > fileSummary().fileCount}>
              <span>{text("count_files", { count: fileSummary().fileCount })} · {text("count_changes", { count: fileSummary().editCount })}</span>
            </Show>
            <Show when={props.onOpenReview}>
              <button type="button" onClick={() => props.onOpenReview?.()} class="inspector-review">
                {text("workbench_review")}<ArrowRight class="size-3" aria-hidden="true" />
              </button>
            </Show>
          </div>
        </section>
      </Show>
      <Show when={usage()}>{(tokens) => <ContextUsageDetails usage={tokens()} request={props.usageRequest} />}</Show>
      <Show when={isSupervisor() && sessionId()} keyed>
        {(id) => <SupervisorExtras active={props.open && sessionId() === id && Boolean(isSupervisor())} actors={Actors} />}
      </Show>
      <Show when={!isSupervisor() && actorSessionId() && JSON.stringify([sessionId(), rootId()])} keyed>
        {(_scope) => <Actors active />}
      </Show>
      <Show when={sessionId()}><SessionMetricsDetails metrics={metrics} /></Show>
      <Show when={sessionId()} keyed>
        {id => <CacheDiagnosticsPanel sessionId={id} running={runActive() || chat()?.isRunning === true} />}
      </Show>
      <Show when={!isSupervisor() && sessionId()} keyed>
        {(id) => <CompactionHistoryPanel sessionId={id} onRevealSource={props.onRevealSource} running={runActive() || chat()?.isRunning === true} />}
      </Show>
      <section class="inspector-row">
        <details class="inspector-directory" ref={el => { directory = el }}>
          <summary title={props.workspace || text("working_directory_3db7b06b")}>
            <FolderGit2 aria-hidden="true" />
            <span>{text("working_directory_3db7b06b")}</span>
            <span class="ml-auto truncate text-xs font-normal text-muted-foreground">{folder()}</span>
          </summary>
          <div class="inspector-body text-xs text-muted-foreground">
            <Show when={props.workspace}>{(path) => <code class="block select-text break-all">{path()}</code>}</Show>
            <Show when={sessionId()}><p class="mt-1">{text("set_when_the_session_is_created_changes_apply_to_new_se_33699fd8")}</p></Show>
          </div>
        </details>
        <Show when={props.onEditWorkspace}>
          <button type="button" class="inspector-action"
            title={text(sessionId() ? "change_6b01fce4" : "select_c11330b8")}
            aria-label={text(sessionId() ? "change_6b01fce4" : "select_c11330b8")}
            onClick={() => props.onEditWorkspace?.()}><Pencil aria-hidden="true" /></button>
        </Show>
      </section>
      <Show when={sessionId() && props.featureTools?.sessionId === sessionId() && sessionId()} keyed>{id =>
        <GoalSection request={props.goalRequest} sessionId={id} tools={props.featureTools!}
          goldConfig={config()?.goldConfig} goalState={config()?.goalState} />}
      </Show>
      <details class="inspector-row">
        <summary class="cursor-pointer select-none text-xs font-medium text-muted-foreground"><SlidersHorizontal aria-hidden="true" />{text("advanced_details_d305be8b")}</summary>
        <div class="mt-3 space-y-3">
          <div>
            <div class="mb-1 text-xs text-muted-foreground">{text("config_148d195e")}</div>
            <Show when={sessionId()}>{(id) => <div class="flex items-start justify-between gap-3 py-0.5 text-sm">
              <span class="shrink-0 text-muted-foreground">{text("session_id_a76bd2d8")}</span>
              <div class="flex min-w-0 items-start gap-1">
                <code class="break-all text-right font-mono text-xs select-text" title={id()}>{id()}</code>
                <button type="button" aria-label={text("copy_session_id_7df96a6b")} title={text("copy_session_id_7df96a6b")}
                  onClick={() => props.onCopySessionId(id())} class="shrink-0 rounded p-0.5 text-muted-foreground hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"><Copy class="size-3.5" /></button>
              </div>
            </div>}</Show>
            <InspectorRow label={text("model_c98e118e")} value={model() || "—"} />
            <Show when={provider()}>{(label) => <InspectorRow label={text("provider_9e218722")} value={label()} />}</Show>
            <Show when={config()?.reasoningEffort}>{(level) => <InspectorRow label={text("reasoning_level_c8c14507")} value={level()} />}</Show>
          </div>
          <PrefixCacheDetails usage={usage()} />
        </div>
      </details>
    </div>
  </div>
}

function ChangeCounts(props: { added: number; removed: number }) {
  return <span class="inspector-delta">
    <span>{props.added ? "+" + props.added : "–"}</span>
    <span>{props.removed ? "−" + props.removed : "–"}</span>
  </span>
}

function SupervisorExtras(props: { active: boolean; actors: (input: { active: boolean }) => ReturnType<typeof ActorSnapshotPanel> }) {
  const text = createUiText()
  const [auxiliaryOpen, setAuxiliaryOpen] = createSignal(false)
  const openSession = createManagedNavigation(() => props.active)
  const Actors = untrack(() => props.actors)
  return <>
    <LazySupervisorManagedSessionsPanel active={props.active} onSelectSession={openSession} />
    <details class="inspector-row" onToggle={(event) => setAuxiliaryOpen(event.currentTarget.open)} data-testid="supervisor-auxiliary-agents">
      <summary class="cursor-pointer text-xs font-medium text-muted-foreground">{text("supervisor_sessions_auxiliary")}</summary>
      <div class="ps-4"><Actors active={auxiliaryOpen() && props.active} /></div>
    </details>
  </>
}
