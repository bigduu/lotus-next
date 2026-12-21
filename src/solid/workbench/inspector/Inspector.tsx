import { createEffect, createMemo, createSignal, For, Show, untrack } from "solid-js"
import type { JSX } from "@solidjs/web"
import { ArrowRight, Copy, FileDiff, Pencil, SlidersHorizontal, FolderGit2, ListChecks, X } from "@lucide/solid"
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
import { LazySupervisorManagedSessionsPanel } from "./LazySupervisorManagedSessionsPanel"
import { CompactionHistoryPanel } from "./CompactionHistoryPanel"
import { CacheDiagnosticsPanel } from "./CacheDiagnosticsPanel"
import { SessionMetricsDetails } from "./SessionMetricsDetails"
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
  pending: { icon: "○", class: "text-muted-foreground", label: "session_task_dag_pending" },
  in_progress: { icon: "", class: "activity-pulse", label: "ticket_in_progress_5026a63b" },
  completed: { icon: "✓", class: "text-emerald-500", label: "completed_f28461bb" },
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
  const runActive = createStoreSelector(appStore, (state) => {
    const id = sessionId()
    return id !== null && isBusyPhase(state.executionBySession[id]?.phase)
  })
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
  const [allTasks, setAllTasks] = createSignal(false)
  createEffect(sessionId, () => { setAllTasks(false) })
  const tasksById = createMemo(() => new Map(tasks().map(task => [task.id, task])))
  const done = () => tasks().filter((task) => task.status === "completed").length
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
          <header class="min-w-0 px-1 py-1" data-inspector-session>
            <h2 class="truncate text-sm font-semibold" title={current().title}>{current().title || current().id}</h2>
            <p class="mt-1 truncate text-xs text-muted-foreground">
              {[provider(), config()?.model_ref?.model || config()?.model].filter(Boolean).join(" · ")}
            </p>
          </header>
          <Organization session={current()} managerProjectId={props.managerProjectId} onProjectBoard={props.onProjectBoard}
            onProjectSession={props.onProjectSession} supervisorTickets={props.supervisorTickets} onSupervisorTicket={props.onSupervisorTicket} />
        </div>
      )}</Show>
      <Show when={usage()}>{(tokens) => <ContextUsageDetails usage={tokens()} request={props.usageRequest} />}</Show>
      <Show when={isSupervisor() && sessionId()} keyed>
        {(id) => <SupervisorExtras active={props.open && sessionId() === id && Boolean(isSupervisor())} actors={Actors} />}
      </Show>
      <section class="inspector-row">
        <details class="inspector-directory">
          <summary title={props.workspace || text("working_directory_3db7b06b")}>
            <FolderGit2 aria-hidden="true" />
            <span class="shrink-0">{text("working_directory_3db7b06b")}</span>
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
      <Show when={tasks().length || evaluation()?.isEvaluating || evaluationReason()}>
        <section class="inspector-row">
          <h3>
            <button type="button" class="inspector-label" data-inspector-tasks aria-expanded={tasks().length ? (allTasks() ? "true" : "false") : undefined}
              disabled={!tasks().length} onClick={() => setAllTasks((open) => !open)}>
              <ListChecks aria-hidden="true" />{text("task_list_a4ea7d95")}
              <span class="ml-auto text-xs font-normal tabular-nums text-muted-foreground">
                {tasks().length ? done() + " / " + tasks().length : "—"}
              </span>
            </button>
          </h3>
          <Show when={evaluation()?.isEvaluating}>
            <p class="mb-2 flex items-center gap-1.5 text-xs text-primary"><span class="activity-pulse" aria-hidden="true" />{text("evaluating_task_progress_602a2eb0")}</p>
          </Show>
          <Show when={allTasks() && tasks().length}>
            <ul class="inspector-body max-h-48 space-y-1.5 overflow-y-auto"><For each={tasks()} keyed={(task) => task.id}>{(task) => {
              const status = () => taskStatus[task().status] ?? taskStatus.pending
              const outstanding = createMemo(() => (task().depends_on ?? []).flatMap(id => {
                const prerequisite = tasksById().get(id)
                return prerequisite?.status === "completed" ? [] : [prerequisite?.description.trim() || id]
              }))
              return <li class="flex gap-2 text-sm">
                <span role="img" aria-label={text(status().label)} title={text(status().label)}
                  class={cn("mt-0.5 shrink-0", status().class)}>{status().icon}</span>
                <span class={cn("min-w-0 break-words leading-relaxed", task().status === "completed" && "text-muted-foreground line-through")}>{task().description}
                  <Show when={(task().status === "blocked" || task().status === "pending") && outstanding().length}>
                    <span class="mt-1 block text-xs text-muted-foreground">{text("org_task_dependency", { items: uiList(outstanding()) })}</span>
                  </Show>
                </span>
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
        <section class="inspector-row">
          <div class="flex items-center justify-between gap-2">
            <h3 class="inspector-label"><FileDiff aria-hidden="true" />{text("file_changes_4d016b2f")}</h3>
            <Show when={props.onOpenReview}>
              <button type="button" onClick={() => props.onOpenReview?.()} class="flex shrink-0 items-center gap-1 whitespace-nowrap rounded-md px-1.5 py-2 text-xs text-primary hover:bg-accent">{text("workbench_review")}<ArrowRight class="size-3" /></button>
            </Show>
          </div>
          <div class="inspector-file-status">
            <Show when={props.historyStatus}><p role="status" class="text-xs text-muted-foreground">{props.historyStatus}</p></Show>
            {props.status}
            <Show when={props.onIncludeChildren}>
              <button type="button" class="mb-2 text-left text-xs text-primary hover:underline"
                onClick={() => props.onIncludeChildren?.()}>{text("inspector_include_children")}</button>
            </Show>
          </div>
          <Show when={groups().length}>
            <details class="inspector-files">
              <summary>
                <span class="mr-auto">{text("count_files", { count: fileSummary().fileCount })} · {text("count_changes", { count: fileSummary().editCount })}</span>
                <ChangeCounts added={fileSummary().addedLines} removed={fileSummary().removedLines} />
              </summary>
              <div class="inspector-body max-h-40 space-y-0.5 overflow-y-auto"><For each={groups()} keyed={(group) => group.id}>{(group) => {
                const name = () => displayFileChangePath(group().filePath, "relative", props.workspace ?? undefined)
                return <button type="button" class="flex w-full items-center gap-1.5 rounded px-1 py-1 text-left text-xs hover:bg-accent"
                  onClick={() => props.onOpenReview?.(group().id)} title={text("view_in_review_93af0688", { v0: name() })}>
                  <FileDiff class="size-3.5 shrink-0 text-muted-foreground" />
                  <span class="min-w-0 flex-1 truncate font-mono" title={group().filePath}>{name()}</span>
                  <Show when={group().changes.length > 1}>
                    <span class="shrink-0 text-[10px] text-muted-foreground">{text("count_changes", { count: group().changes.length })}</span>
                  </Show>
                  <ChangeCounts added={group().addedLines} removed={group().removedLines} />
                </button>
              }}</For></div>
            </details>
          </Show>
        </section>
      </Show>
      <Show when={!isSupervisor() && actorSessionId() && JSON.stringify([sessionId(), rootId()])} keyed>
        {(_scope) => <Actors active />}
      </Show>
      <Show when={sessionId()}>{(id) => (
        <SessionMetricsDetails sessionId={id()} running={runActive() || chat()?.isRunning === true} />
      )}</Show>
      <Show when={sessionId()} keyed>
        {id => <CacheDiagnosticsPanel sessionId={id} running={runActive() || chat()?.isRunning === true} />}
      </Show>
      <Show when={!isSupervisor() && sessionId()} keyed>
        {(id) => <CompactionHistoryPanel sessionId={id} onRevealSource={props.onRevealSource} running={runActive() || chat()?.isRunning === true} />}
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
            <InspectorRow label={text("model_c98e118e")} value={config()?.model_ref?.model || config()?.model || "—"} />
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
  return <span class="shrink-0 text-[11px]"><span class="text-green-600 dark:text-green-400">+{props.added}</span>{" "}
    <span class="text-red-600 dark:text-red-400">−{props.removed}</span></span>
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
