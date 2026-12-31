import { projectText, type ProjectMessage } from "./locales/project"
import { text as tr } from "./preferences"
import { supervisorLabels as labels, ticketState } from "./SupervisorLabels"
import { cleanup, signal, Text, untracked, View } from "nsh"
import { Button, Card } from "../lotus-kit"
import {
  ensure,
  projectClient,
  projectErrorKey,
  verifyTicketActor,
  verifyTicketProject,
  supervisorId,
  type ProjectManifest,
  type ProjectTicketLink,
  type ProjectSession,
} from "./ProjectService"
import { projectBoardReader, type BoardPage } from "./ProjectTickets"
import { ProjectWork } from "./ProjectWork"
import { ProjectAccount } from "./ProjectAccount"
import type { SupervisorVisit } from "./SupervisorWork"
import { nativeProfileScope } from "./ProfileIdentity"
import { sameAuthorization } from "./Transport"
import { accessDenied, patrolAccess } from "./ProjectPatrol"
import type { Conversation } from "./conversation"
import { sameProject } from "./ProjectGoalMemory"
import { clearReplyTexts, type ReplyVisit } from "./TicketReplies"
import type { ManagerGoals } from "./ProjectGoalController"

interface Host {
  base(): string
  online?(): boolean
  selected(): string
  owner(): boolean
  features(): string[]
  connecting(): boolean
  busy(): boolean
  info(): { created?: string; birth?: string; projectId?: string } | null
  select?(sessionId: string): void
  openWork?(ticketId?: string): void
}
interface WorkHost extends Host {
  goalMemory?: Conversation["goalMemory"]
  select(sessionId: string): void
  workFocus(): string
  workRequest?(): { request: number; link?: ProjectTicketLink }
  referenceWork(request: { work_id: string; id: string; title: string }): void
}

function binding(c: Host, link?: ProjectTicketLink) {
  const base = c.base(),
    account = sameAuthorization(base),
    id = c.selected(),
    birth = c.info()?.created,
    token = c.info()?.birth,
    profile = nativeProfileScope(base),
    projectId = c.info()?.projectId
  let live = true
  cleanup(() => {
    live = false
  })
  const current = () =>
    live &&
    account() &&
    c.owner() &&
    !c.connecting() &&
    base === c.base() &&
    profile === nativeProfileScope(base) &&
    token === c.info()?.birth &&
    (id !== supervisorId || c.online?.() !== false) &&
    c.selected() === id &&
    birth === c.info()?.created &&
    projectId === c.info()?.projectId
  const api = projectClient(base, current)
  async function connect() {
    ensure(birth && Number.isFinite(Date.parse(birth)))
    await api.owner()
    if (id === supervisorId) {
      await api.pending(id, birth, token)
      return
    }
    ensure(projectId)
    const session = await api.session(id, projectId, birth)
    if (link) verifyTicketActor(link, session)
    ensure(!session.parent_session_id)
    return api.manifest(projectId)
  }
  return { api, current, connect, base, id }
}

type WorkProps = { chat: WorkHost; goals?: ManagerGoals }
export function ProjectWorkbench(props: WorkProps & { available?: boolean }) {
  const c = props.chat
  return (
    <Each of={[c.base()]} key={(base) => base}>
      {(base) => (
        <ProjectAccount
          origin={base()}
          available={props.available !== false && c.owner() && !!c.base() && !c.connecting() && !!c.selected() && !!c.info()?.created}
          render={() => <WorkbenchVisit chat={c} goals={props.goals} />}
        />
      )}
    </Each>
  )
}

function WorkbenchVisit(props: WorkProps) {
  const c = props.chat
  return (
    <Each
      of={[JSON.stringify([c.base(), nativeProfileScope(c.base()), c.selected(), c.info()?.created,
        c.info()?.birth, c.info()?.projectId, c.workFocus(), c.workRequest?.().request])]}
      key={(k) => k}
    >
      {() => {
        // Only a stream reconnect keeps the same visit. Recreate the client
        // so a late result from before the gap cannot pass current() again.
        const visit: SupervisorVisit = { focus: c.workFocus() }
        return (
          <If when={c.selected() !== supervisorId || c.online?.() !== false}
            else={<Text testID="work-reconnecting" class="text-sm text-muted-foreground">{tr("connection_lost_reconnecting_7ea3f97f")}</Text>}>
            <Work chat={c} goals={props.goals} visit={visit} />
          </If>
        )
      }}
    </Each>
  )
}

function Work(props: WorkProps & { visit: SupervisorVisit }) {
  const c = props.chat
  const link = c.workRequest?.().link
  const memory = link ? untracked(() => c.goalMemory?.()) : undefined
  let replies: ReplyVisit | undefined
  const { api, base, current, connect, id } = binding(c, link)
  const project = signal<ProjectManifest | undefined>(undefined)
  // The chat header and the board share one draft. Check the board's own
  // current manifest as well as the manager entry before opening it.
  function manager() {
    const view = props.goals, entry = view?.entry(), p = project()
    if (entry && p && current() && entry.current() && entry.session === id && entry.base === base &&
        p.status === "active" && p.project_manager_session_id === id && p.id === entry.project.id &&
        p.created_at === entry.project.created_at && p.project_path === entry.project.project_path) return view
  }
  const ready = signal(false),
    locked = signal(false),
    error = signal<ProjectMessage>("")
  async function action(fn: () => Promise<void>) {
    if (locked() || !current()) return
    locked.set(true)
    error.set("")
    try {
      await fn()
    } catch (e) {
      if (current()) {
        if (accessDenied(e)) {
          clearReplyTexts(props.visit)
          clearReplyTexts(memory?.replies?.visit)
        }
        error.set(projectErrorKey(e))
      }
    } finally {
      if (current()) locked.set(false)
    }
  }
  const load = () =>
    action(async () => {
      const manifest = await connect()
      if (!current()) return
      if (link) {
        verifyTicketProject(link.project, manifest)
        if (!manifest || manifest.project_manager_session_id !== id) throw Error("forbidden")
        // Reattach unfinished replies only after revalidating the same manager
        // and project. The ephemeral client, selection and checks are fresh.
        if (memory?.authorized() && memory === c.goalMemory?.()) {
          if (!memory.replies || !sameProject(memory.replies.project, manifest)) {
            clearReplyTexts(memory.replies?.visit)
            memory.replies = { project: manifest, visit: {} }
          }
          replies = memory.replies.visit
        }
      }
      project.set(manifest)
      ready.set(true)
    })
  untracked(() => void load())
  return (
    <View class="gap-2">
      <If when={!!error()}>
        <Text class="text-sm text-destructive">{projectText(error())}</Text>
        <If when={!ready()}>
          <Button id="work-reconnect" label={tr("mcp_reconnect")} disabled={locked()} onPress={() => void load()} />
        </If>
      </If>
      <If
        when={ready()}
        else={<Text class="text-sm text-muted-foreground">{locked() ? labels.checkingScope : ""}</Text>}
      >
        <View class="flex-row flex-wrap items-center gap-2">
          <Text class="min-w-0 flex-1 text-base font-medium text-foreground">
            {project()?.name || "Supervisor · " + labels.allTickets}
          </Text>
          <If when={!!manager()}>
            <Button
              id="project-board-goals"
              compact
              label={tr("goals_title")}
              disabled={locked() || c.busy()}
              onPress={() => { if (!locked() && !c.busy()) manager()?.open() }}
            />
          </If>
        </View>
        <ProjectWork
          api={api}
          delivery={project()?.project_manager_session_id === id ? {
            manager: { id, created_at: c.info()!.created!, root_mode_birth_token: c.info()?.birth },
            select: target => { if (current() && !c.busy()) c.select(target) },
          } : undefined}
          patrolScope={() => patrolAccess(c)}
          origin={base}
          sessionId={id}
          project={project()}
          managerReplies={replies}
          initialTicketId={props.visit.focus}
          visit={id === supervisorId ? props.visit : undefined}
          global={id === supervisorId}
          allowBind={c.features().includes("work_session_binding")}
          reference={c.referenceWork}
          locked={locked() || c.busy() || (id === supervisorId && c.online?.() === false)}
          lock={locked.set}
          pending={(target, birth) =>
            void action(async () => {
              await api.owner()
              await api.pending(target, birth)
              if (current() && !c.busy()) c.select(target)
            })
          }
        />
      </If>
    </View>
  )
}

export function ManagerInspector(props: { chat: Host }) {
  return (
    <Each of={[props.chat.base()]} key={(base) => base}>
      {(base) => <ProjectAccount origin={base()} id="manager-reconnect" render={() => <ManagerVisit chat={props.chat} />} />}
    </Each>
  )
}

function ManagerVisit(props: { chat: Host }) {
  const c = props.chat
  const { api, current, connect, id } = binding(c)
  const manager = signal(false)
  const workers = signal<ProjectSession[]>([]),
    offset = signal(0),
    more = signal(false)
  const board = signal<BoardPage | null>(null)
  const busy = signal(false),
    error = signal<{ key: ProjectMessage; overview?: boolean } | null>(null)
  const disabled = () => busy() || c.busy() || !current()
  const openWork = (ticket?: string) => {
    if (!disabled()) c.openWork?.(ticket)
  }
  const isWorker = (s: ProjectSession) =>
    s.id !== id &&
    !s.parent_session_id &&
    s.worker_origin === "project_manager" &&
    Number.isFinite(Date.parse(s.created_at))
  async function run(mode: "refresh" | "more" | "jump", worker?: ProjectSession) {
    if (!current() || busy()) return
    busy.set(true)
    error.set(null)
    try {
      const p = await connect()
      if (!current()) return
      manager.set(p?.status === "active" && p.project_manager_session_id === id)
      if (!manager() || !p) return
      if (worker) {
        const session = await api.session(worker.id, p.id, worker.created_at)
        ensure(isWorker(session))
        if (current() && !c.busy()) c.select?.(session.id)
        return
      }
      if (mode === "refresh") {
        board.set(null)
        workers.set([])
        offset.set(0)
        more.set(false)
        try {
          const snapshot = await projectBoardReader(api.call, p.id)(undefined, { includeCancelled: false })
          if (current()) board.set(snapshot)
        } catch (e) {
          if (current()) error.set({ key: projectErrorKey(e), overview: true })
        }
      }
      const result = await api.sessions(p.id, offset())
      if (!current()) return
      const updated = [...workers(), ...result.sessions.filter(isWorker)]
      ensure(new Set(updated.map((w) => w.id)).size === updated.length)
      workers.set(updated)
      offset.set(offset() + result.sessions.length)
      more.set(result.sessions.length > 0 && offset() < result.total)
    } catch (e) {
      if (current()) error.set({ key: projectErrorKey(e) })
    } finally {
      if (current()) busy.set(false)
    }
  }
  untracked(() => void run("refresh"))
  return (
    <If when={manager()}>
      <Card>
        <Text class="text-base font-medium text-foreground">{labels.manager}</Text>
        <View class="flex-row flex-wrap gap-2">
          <Button id="manager-board" label={labels.board} disabled={disabled()} onPress={() => openWork()} />
          <Button
            id="manager-refresh"
            label={labels.refresh}
            disabled={disabled()}
            onPress={() => void run("refresh")}
          />
        </View>
        <If when={!!error()}>
          <Text class="text-sm text-destructive">
            {(error()?.overview ? labels.overview + " · " : "") + projectText(error()?.key || "")}
          </Text>
        </If>
        <If when={!!board()}>
          <Text class="text-sm text-muted-foreground">
            {tr("project_work_title") +
              " " +
              board()?.data.counts.total +
              " · " +
              labels.active +
              " " +
              board()?.data.counts.doing +
              " · " +
              labels.blocked +
              " " +
              board()?.data.counts.blocked}
          </Text>
          <Each of={board()?.data.rows.slice(0, 6) ?? []} key={(row) => row.ticket.id}>
            {(row) => (
              <Button
                id={"manager-ticket-" + row().ticket.id}
                disabled={disabled()}
                label={row().ticket.contract.title + " · " + ticketState(row().ticket.state)}
                onPress={() => openWork(row().ticket.id)}
              />
            )}
          </Each>
        </If>
        <If when={!!workers().length}>
          <Text class="text-sm font-medium text-foreground">{labels.workers}</Text>
          <Each of={workers()} key={(w) => w.id}>
            {(w) => (
              <Button
                id={"manager-worker-" + w().id}
                disabled={disabled()}
                label={(w().title || w().id) + (w().is_running ? " · " + tr("workflow_run_status_running") : "")}
                onPress={() => void run("jump", w())}
              />
            )}
          </Each>
        </If>
        <If when={more()}>
          <Button
            id="manager-more"
            label={labels.moreSessions}
            disabled={disabled()}
            onPress={() => void run("more")}
          />
        </If>
      </Card>
    </If>
  )
}
