import { resourceCount, projectText, type ProjectMessage } from "./locales/project"
import { supervisorLabels } from "./SupervisorLabels"
import { Button, Card, Icon, IconButton, SelectField, TextField } from "../lotus-kit"
import { ProjectSections } from "./ProjectSections"
import { SupervisorDirectory } from "./SupervisorDirectory"
import { ProjectRoots } from "./ProjectRoots"
import { Scroll, Text, View, signal, computed, cleanup, untracked, windowSize } from "nsh"
import { text } from "./preferences"
import { ProjectDialog, type ProjectPrompt } from "./ProjectDialog"
import { ProjectWork } from "./ProjectWork"
import { ProjectAccount } from "./ProjectAccount"
import { patrolAccess } from "./ProjectPatrol"
import { sameAuthorization } from "./Transport"
import {
  hostPath,
  projectClient,
  projectErrorKey,
  ensure,
  type ProjectSummary,
  type ProjectTicketLink,
  verifyTicketActor,
  verifyTicketProject,
  type ProjectManifest,
  type Inventory,
  type ProjectSessions,
  type ProjectSession,
  type ProjectClient,
} from "./ProjectService"

interface ProjectHost {
  base(): string
  owner?(): boolean
  online?(): boolean
  selected(): string
  features(): string[]
  projectTab?(): string
  takeProjectLink?(): ProjectTicketLink | undefined
  refreshList?(): unknown
  projectId(): string
  workspacePath(): string
  info?(): { projectId?: string } | null
  busy(): boolean
  connecting(): boolean
  panel: { set(value: null): void }
  setWorkspace(project: string, path: string): void
  select(id: string): void
  list(): { id: string; project_id?: string | null; title?: string; created_at?: string }[]
}
const tabs = [
  {
    value: "sessions",
    get label() {
      return text("sessions_c980de33")
    },
  },
  {
    value: "work",
    get label() {
      return text("project_work_title")
    },
  },
  {
    value: "sections",
    get label() {
      return text("org_plan_group")
    },
  },
  {
    value: "folders",
    get label() {
      return text("workflow_picker_source_workspace")
    },
  },
  {
    value: "trees",
    get label() {
      return projectText("tree")
    },
  },
  {
    value: "resources",
    get label() {
      return projectText("resources")
    },
  },
]
const resources: Record<string, string> = {
  get settings() {
    return text("settings_df3d58c7")
  },
  get skills() {
    return text("skills_99aea2f9")
  },
  get commands() {
    return text("command_928f87d4")
  },
  get memory() {
    return text("settings_group_tasks")
  },
  get artifacts() {
    return projectText("artifacts")
  },
  get state() {
    return text("status_6320b4a8")
  },
}
const muted = "text-sm text-muted-foreground"
export function Projects(props: { chat: ProjectHost }) {
  return (
    <Each of={[props.chat.base()]} key={(base) => base}>
      {(base) => (
        <ProjectAccount
          origin={base()}
          back={() => props.chat.panel.set(null)}
          render={() => <ProjectPage chat={props.chat} base={base()} />}
        />
      )}
    </Each>
  )
}
function ProjectPage(props: { chat: ProjectHost; base: string }) {
  const c = props.chat,
    base = props.base,
    account = sameAuthorization(base)
  let alive = true
  cleanup(() => {
    alive = false
  })
  const current = () => alive && account() && c.base() === base && !c.connecting()
  const api = projectClient(base, current)
  let link = c.takeProjectLink?.()
  const id = signal(
      link ? link.project.id : c.projectTab?.() === "supervisor" ||
        (c.selected() === "bamboo-default-supervisor" && c.projectTab?.() !== "sections")
        ? "@supervisor"
        : c.list().find((s) => s.id === c.selected())?.project_id || c.info?.()?.projectId || c.projectId(),
    ),
    tab = signal(c.projectTab?.() === "supervisor" ? "sessions" : (c.projectTab?.() ?? "sessions"))
  const projects = signal<ProjectSummary[]>([]),
    project = signal<ProjectManifest | null>(null),
    dialog = signal<ProjectPrompt | null>(null)
  const filter = signal(""),
    busy = signal(false),
    error = signal<ProjectMessage>(""),
    notice = signal(""),
    epoch = signal(0),
    admitted = signal(false)
  const sessionBusy = () => busy() || c.busy() || c.connecting()
  const active = () => project()?.status === "active",
    canDraft = () => active() && project()?.project_path_status === "configured" && hostPath(project()?.project_path)
  const desktop = () => windowSize().width >= 790
  const filtered = computed(() =>
    projects().filter((p) =>
      [p.name, p.project_path, p.section].join(" ").toLowerCase().includes(filter().trim().toLowerCase()),
    ),
  )
  const options = computed(() =>
    projects().map((p) => ({
      value: p.id,
      label: p.name + (p.status === "archived" ? " · " + supervisorLabels.archived : ""),
    })),
  )
  const reset = () => {
    notice.set("")
    error.set("")
    epoch.update((e) => e + 1)
  }
  async function task(work: () => Promise<void>, write = false) {
    if (sessionBusy() || !current()) return
    busy.set(true)
    error.set("")
    notice.set("")
    try {
      await work()
    } catch (e) {
      if (current()) {
        if (e instanceof Error && e.message === "forbidden") {
          admitted.set(false)
          projects.set([])
          project.set(null)
        }
        error.set(projectErrorKey(e, write))
      }
    } finally {
      if (alive) busy.set(false)
    }
  }
  async function load(next = id(), message = "") {
    await task(async () => {
      admitted.set(false)
      project.set(null)
      projects.set([])
      const list = await api.list()
      if (link) {
        verifyTicketProject(link.project, list.find((p) => p.id === next))
        verifyTicketActor(link, await api.session(c.selected(), null, link.created))
      }
      projects.set(list)
      admitted.set(true)
      const choice =
        next === "@supervisor" || list.some((p) => p.id === next)
          ? next
          : list.find((p) => p.status === "active")?.id || list[0]?.id || ""
      id.set(choice)
      if (choice && choice !== "@supervisor") {
        const fresh = await api.manifest(choice)
        if (link) verifyTicketProject(link.project, fresh)
        project.set(fresh)
      }
      reset()
      notice.set(message)
    })
  }
  function select(next: string) {
    if (sessionBusy() || !next) return
    link = undefined
    return task(async () => {
      project.set(null)
      id.set(next)
      if (tab() !== "sections") tab.set("sessions")
      reset()
      if (next !== "@supervisor") project.set(await api.manifest(next))
    })
  }
  const back = () => {
    if (!sessionBusy() && !dialog()) c.panel.set(null)
  }
  const jump = (sid: string) => {
    if (!current() || c.busy()) return
    c.select(sid)
    c.panel.set(null)
  }
  const manager = (p?: ProjectManifest) =>
    void task(async () => {
      const sid = await api.manager(p?.id)
      ensure(!p?.project_manager_session_id || p.project_manager_session_id === sid)
      jump(sid)
    }, true)
  function open(row: ProjectSession) {
    void task(async () => {
      const session = await api.session(row.id, id(), row.created_at)
      jump(session.id)
    })
  }
  function draft(projectId: string, path: string) {
    if (!current() || sessionBusy() || !hostPath(path)) return
    dialog.set(null)
    c.setWorkspace(projectId, path)
    c.panel.set(null)
  }
  function newTreeDraft() {
    const p = project()
    if (!p?.new_chat_worktree || !canDraft()) return
    void task(async () => {
      const trees = await api.inventory(p.id)
      if (!current() || id() !== p.id) return
      if (!trees.repositories.some((r) => !r.error && hostPath(r.path)) || !trees.default_root) {
        tab.set("trees")
        inventory.set(trees)
        notice.set(!trees.default_root ? projectText("setRoot") : projectText("noRepo"))
        return
      }
      dialog.set({
        type: "tree",
        newDraft: true,
        project: p,
        inventory: trees,
        validation: c.features().includes("worktree_root_validation"),
      })
    })
  }
  function start(path: string, tree = false) {
    if (!canDraft() || !hostPath(path)) return
    if (project()?.new_chat_worktree && !tree) dialog.set({ type: "chat", project: project()!, path })
    else draft(id(), path)
  }
  const recent = signal<ProjectSessions>({ sessions: [], total: 0 }),
    category = signal(""),
    query = signal(""),
    offset = signal(0)
  const categories = signal<{ name: string; session_count: number }[]>([])
  const inventory = signal<Inventory | null>(null),
    inventoryRows = computed(
      () => inventory()?.repositories.flatMap((r) => r.worktrees.map((t) => ({ ...t, repo: r.path }))) ?? [],
    )
  const data = signal<Awaited<ReturnType<ProjectClient["resources"]>> | null>(null)
  const ownerTab = () => admitted() && id() === "@supervisor"
  const categoryOptions = computed(() => [
    { value: "", label: projectText("allCategories") },
    { value: "none", label: text("project_category_none") },
    ...categories().map((t) => ({ value: "#" + t.name, label: t.name + " (" + t.session_count + ")" })),
  ])
  const shown = computed(() =>
    recent().sessions.filter((s) =>
      [s.title, s.category, s.workspace_path].join(" ").toLowerCase().includes(query().trim().toLowerCase()),
    ),
  )
  async function fetchSessions(client: ProjectClient, projectId: string, more = false) {
    const rows = await client.sessions(projectId, more ? offset() : 0, category())
    const old = more ? recent().sessions : []
    const joined = [...old, ...rows.sessions]
    ensure(
      new Set(joined.map((s) => s.id)).size === joined.length &&
        (!more || rows.sessions.length || offset() >= rows.total),
    )
    recent.set({ ...rows, sessions: joined })
    offset.set(joined.length)
  }
  async function content() {
    const key = id(),
      currentTab = tab()
    if (!project() || currentTab === "work") return
    await task(async () => {
      if (currentTab === "sessions") {
        categories.set([])
        category.set("")
        query.set("")
        recent.set({ sessions: [], total: 0 })
        offset.set(0)
        const cats = await api.categories(key).catch(() => [])
        categories.set(cats)
        await fetchSessions(api, key)
      } else if (currentTab === "trees") {
        inventory.set(null)
        inventory.set(await api.inventory(key))
      } else if (currentTab === "resources") {
        data.set(null)
        data.set(await api.resources(key))
      }
    })
  }
  async function refresh(next = id(), message = "") {
    await load(next, message)
    if (current() && !error()) {
      const note = notice()
      await content()
      if (!error()) notice.set(note)
    }
  }
  const choose = (value: string) => {
    if (sessionBusy() || tab() === value) return
    link = undefined
    tab.set(value)
    reset()
    void content()
  }
  const changeProject = async (next: string) => {
    if (sessionBusy() || next === id()) return
    await select(next)
    if (current() && !error()) await content()
  }
  untracked(() => {
    if (base) void refresh()
  })
  return (
    <View testID="projects-page" class="h-full w-full flex-1 bg-background">
      <View
        class={
          desktop()
            ? "h-16 flex-row items-center gap-4 border-b border-border px-6"
            : "h-12 flex-row items-center gap-2 border-b border-border px-3"
        }
      >
        <IconButton
          id="projects-back"
          label={projectText("backChat")}
          icon="arrowLeft"
          onPress={back}
          disabled={sessionBusy()}
        />
        <Text class="min-w-0 flex-1 text-base font-semibold text-foreground">{text("project_79f326be")}</Text>
        <If when={admitted()}>
          <Button
            id="project-workspace"
            compact
            label={projectText("standalone")}
            disabled={sessionBusy()}
            onPress={() => dialog.set({ type: "workspace", path: !c.selected() ? c.workspacePath() : "" })}
          />
          <Button
            id="project-add"
            compact
            variant="primary"
            label={text("new_project_0e1a7040")}
            disabled={sessionBusy()}
            onPress={() => dialog.set({ type: "create" })}
          />
        </If>
        <IconButton
          id="project-refresh"
          label={projectText("refreshProjects")}
          icon="refresh"
          disabled={sessionBusy() || !base}
          onPress={() => void refresh()}
        />
      </View>
      <View class={desktop() ? "min-h-0 flex-1 flex-row" : "min-h-0 flex-1"}>
        <If when={admitted() && desktop()}>
          <View class="w-[244px] gap-3 border-r border-border bg-sidebar px-3 py-4">
            <TextField
              testID="project-query"
              accessibilityLabel={text("picker_search_projects")}
              placeholder={projectText("searchPaths")}
              value={filter()}
              onChange={(e) => filter.set(e.value)}
            />
            <View
              testID="project-supervisor"
              role="button"
              focusable
              accessible
              accessibilityLabel="Supervisor"
              disabled={sessionBusy()}
              onPress={() => void changeProject("@supervisor")}
              class={
                ownerTab()
                  ? "h-10 flex-row items-center gap-2 rounded-xl bg-accent px-3"
                  : "h-10 flex-row items-center gap-2 rounded-xl px-3 hover:bg-accent focus:bg-accent"
              }
            >
              <Icon name="network" />
              <Text class="text-sm font-medium text-foreground">Supervisor</Text>
            </View>
            <Scroll class="min-h-0 flex-1">
              <Each of={["active", "archived"]} key={(s) => s}>
                {(state) => (
                  <If when={filtered().some((p) => p.status === state())}>
                    <Text class="px-3 py-2 text-xs text-muted-foreground">
                      {state() === "active" ? text("project_79f326be") : supervisorLabels.archived}
                    </Text>
                    <Each of={filtered().filter((p) => p.status === state())} key={(p) => p.id}>
                      {(p) => (
                        <View
                          testID={"project-" + p().id}
                          role="button"
                          disabled={sessionBusy()}
                          accessible
                          focusable
                          accessibilityLabel={p().name}
                          accessibilityState={{ selected: p().id === id() }}
                          class={
                            p().id === id()
                              ? "mb-1 flex-row items-center gap-2 rounded-xl bg-accent px-3 py-2.5"
                              : "mb-1 flex-row items-center gap-2 rounded-xl px-3 py-2.5 hover:bg-accent focus:bg-accent"
                          }
                          onPress={() => void changeProject(p().id)}
                        >
                          <Icon name="folder" size={16} />
                          <View class="min-w-0 flex-1 gap-1">
                            <Text class="truncate text-sm font-medium text-foreground">{p().name}</Text>
                            <If when={!!p().section}>
                              <Text class="truncate text-xs text-muted-foreground">{p().section}</Text>
                            </If>
                          </View>
                        </View>
                      )}
                    </Each>
                  </If>
                )}
              </Each>
              <If when={!!filter() && !filtered().length}>
                <Text class="p-3 text-xs text-muted-foreground">{projectText("noProjectMatch")}</Text>
              </If>
            </Scroll>
          </View>
        </If>
        <View class="min-h-0 min-w-0 flex-1 bg-muted/38">
          <If when={!desktop() && admitted()}>
            <View class="border-b border-border bg-sidebar p-3">
              <SelectField
                searchable
                compact
                id="project-picker"
                label={text("project_79f326be")}
                options={[{ value: "@supervisor", label: "Supervisor" }, ...options()]}
                value={id()}
                onChange={(v) => void changeProject(v)}
                disabled={sessionBusy()}
              />
            </View>
          </If>
          <Scroll class="min-h-0 flex-1" testID="project-content">
            <View class={desktop() ? "mx-auto w-full max-w-[976px] gap-4 p-7" : "gap-3 p-3"}>
              <If when={!!error()}>
                <Text testID="project-error" class="text-sm text-destructive">
                  {projectText(error())}
                </Text>
              </If>
              <If when={!!notice()}>
                <Text class={muted}>{notice()}</Text>
              </If>
              <If when={busy()}>
                <Text class={muted}>{projectText("loading")}</Text>
              </If>
              <If when={!base || (admitted() && !id())}>
                <Text class={muted}>{base ? projectText("noProjects") : projectText("connectFirst")}</Text>
              </If>
              <If when={ownerTab()}>
                <View class="gap-3">
                  <Text class="text-2xl font-semibold text-foreground">Supervisor</Text>
                  <Card>
                    <Text class={muted}>{projectText("supervisorHint")}</Text>
                    <Button
                      id="supervisor-open"
                      label={projectText("openSupervisor")}
                      variant="primary"
                      disabled={sessionBusy()}
                      onPress={() => manager()}
                    />
                  </Card>
                  <SupervisorDirectory
                    base={base}
                    projects={projects()}
                    sessions={c.list().map((s) => ({ ...s, title: s.title ?? s.id }))}
                    locked={sessionBusy()}
                    lock={busy.set}
                  />
                  <ProjectWork
                    pending={(sid, birth) => void task(async () => jump(await api.pending(sid, birth)))}
                    origin={base}
                    allowBind={c.features().includes("work_session_binding")}
                    api={api}
                    sessionId={c.selected()}
                    locked={sessionBusy()}
                    lock={busy.set}
                  />
                </View>
              </If>
              <If when={!!project()}>
                <View class="gap-2">
                  <View class="flex-row flex-wrap items-center gap-2">
                    <Text class="min-w-0 flex-1 text-2xl font-semibold text-foreground">{project()?.name}</Text>
                    <If when={active()}>
                      <IconButton
                        id="project-edit"
                        icon="edit"
                        label={text("edit_project_577feeef")}
                        disabled={sessionBusy()}
                        onPress={() => dialog.set({ type: "edit", project: project()! })}
                      />
                    </If>
                    <Button
                      id="project-archive"
                      compact
                      label={active() ? text("archive_5292ab1a") : text("restore_e0534b8a")}
                      disabled={sessionBusy()}
                      onPress={() => dialog.set({ type: active() ? "archive" : "unarchive", project: project()! })}
                    />
                  </View>
                  <Text class={muted}>{project()?.project_path || projectText("noPrimary")}</Text>
                  <If when={!!project()?.description}>
                    <Text class={muted}>{project()?.description}</Text>
                  </If>
                  <If when={active()}>
                    <View class="mt-1 flex-row flex-wrap gap-2">
                      <Button
                        id="project-chat"
                        label={project()?.new_chat_worktree ? projectText("newTreeChat") : text("new_session_58e21b87")}
                        variant="primary"
                        disabled={sessionBusy() || !canDraft()}
                        onPress={() =>
                          project()?.new_chat_worktree ? newTreeDraft() : start(project()!.project_path!)
                        }
                      />
                      <Button
                        id="project-manager"
                        label={text("project_manager_chat")}
                        disabled={sessionBusy()}
                        onPress={() => manager(project()!)}
                      />
                    </View>
                  </If>
                </View>
                <View class="flex-row flex-wrap items-center gap-1 border-b border-border pb-2">
                  <Each of={tabs} key={(t) => t.value}>
                    {(t) => (
                      <View
                        testID={"project-tab-" + t().value}
                        role="button"
                        accessible
                        focusable
                        accessibilityLabel={t().label}
                        accessibilityState={{ selected: tab() === t().value }}
                        disabled={sessionBusy()}
                        onPress={() => choose(t().value)}
                        class={
                          tab() === t().value
                            ? "h-8 justify-center rounded-lg bg-background px-3 shadow-sm"
                            : "h-8 justify-center rounded-lg px-3 hover:bg-accent focus:bg-accent"
                        }
                      >
                        <Text
                          class={
                            tab() === t().value
                              ? "text-sm font-medium text-foreground"
                              : "text-sm text-muted-foreground"
                          }
                        >
                          {t().label}
                        </Text>
                      </View>
                    )}
                  </Each>
                </View>
                <If when={tab() === "sections"}>
                  <Each of={[id() + ":" + epoch()]} key={(key) => key}>
                    {() => (
                      <ProjectSections
                        api={api}
                        project={project()!}
                        disabled={sessionBusy()}
                        lock={busy.set}
                        saved={(updated) => {
                          project.set(updated)
                          void c.refreshList?.()
                          projects.set(projects().map((p) => (p.id === updated.id ? updated : p)))
                        }}
                      />
                    )}
                  </Each>
                </If>
                <If when={tab() === "sessions"}>
                  <View class={desktop() ? "flex-row items-center gap-3" : "gap-2"}>
                    <View class={desktop() ? "min-w-0 flex-1" : ""}>
                      <TextField
                        testID="project-session-search"
                        accessibilityLabel={projectText("searchSessions")}
                        placeholder={projectText("searchSessions")}
                        value={query()}
                        onChange={(e) => query.set(e.value)}
                      />
                    </View>
                    <If when={!!categories().length}>
                      <SelectField
                        id="project-category"
                        label={text("project_category")}
                        value={category()}
                        options={categoryOptions()}
                        width={desktop() ? 165 : undefined}
                        disabled={sessionBusy()}
                        onChange={(v) => {
                          category.set(v)
                          recent.set({ sessions: [], total: 0 })
                          offset.set(0)
                          void task(() => fetchSessions(api, id()))
                        }}
                      />
                    </If>
                  </View>
                  <Card gap={0} padding={2}>
                    <Each of={shown()} key={(s) => s.id}>
                      {(s) => (
                        <View
                          testID={"project-session-" + s().id}
                          role="button"
                          focusable
                          accessible
                          accessibilityLabel={s().title || projectText("unnamed")}
                          disabled={sessionBusy()}
                          onPress={() => open(s())}
                          class="flex-row items-center gap-3 rounded-xl px-3 py-3 hover:bg-accent focus:bg-accent"
                        >
                          <Icon name="chat" />
                          <View class="min-w-0 flex-1 gap-1">
                            <Text class="truncate text-sm font-medium text-foreground">
                              {s().title || projectText("unnamed")}
                            </Text>
                            <Text class="truncate text-xs text-muted-foreground">
                              {[s().category, s().workspace_path || project()?.project_path]
                                .filter(Boolean)
                                .join(" · ")}
                            </Text>
                          </View>
                          <If when={s().is_running}>
                            <Text class="text-xs text-muted-foreground">{text("workflow_run_status_running")}</Text>
                          </If>
                          <Icon name="next" size={14} />
                        </View>
                      )}
                    </Each>
                    <If when={!busy() && !error() && !shown().length}>
                      <Text class="p-4 text-sm text-muted-foreground">
                        {query() ? projectText("noSessionMatch") : projectText("noSessions")}
                      </Text>
                    </If>
                    <If when={offset() < recent().total}>
                      <Button
                        id="project-sessions-more"
                        label={text("project_work_more")}
                        disabled={sessionBusy()}
                        onPress={() => void task(() => fetchSessions(api, id(), true))}
                      />
                    </If>
                  </Card>
                </If>
                <If when={tab() === "folders"}>
                  <Card>
                    <View class="flex-row items-center gap-2">
                      <Text class="flex-1 text-base font-medium text-foreground">
                        {projectText("projectWorkspaces")}
                      </Text>
                      <If when={active()}>
                        <Button
                          id="project-bind"
                          compact
                          label={text("attach_directory_66c84cb7")}
                          disabled={sessionBusy()}
                          onPress={() => dialog.set({ type: "bind", project: project()! })}
                        />
                      </If>
                    </View>
                    <Each
                      of={[
                        ...(project()?.project_path
                          ? [{ path: project()!.project_path!, label: text("worktrees_folder_home") }]
                          : []),
                        ...(project()?.workspace_bindings ?? []),
                      ]}
                      key={(w) => w.path}
                    >
                      {(w) => (
                        <View class="gap-2 border-t border-border py-2">
                          <Text class="text-sm text-foreground">{w().label || projectText("extraFolder")}</Text>
                          <Text class={muted}>{w().path}</Text>
                          <If when={active()}>
                            <View class="flex-row gap-2">
                              <Button
                                id={"folder-chat-" + w().path}
                                compact
                                label={text("new_session_58e21b87")}
                                disabled={sessionBusy() || !canDraft()}
                                onPress={() => start(w().path)}
                              />
                              <If when={w().path !== project()?.project_path}>
                                <Button
                                  id={"folder-unbind-" + w().path}
                                  compact
                                  label={projectText("unlink")}
                                  disabled={sessionBusy()}
                                  onPress={() => dialog.set({ type: "unbind", project: project()!, path: w().path })}
                                />
                              </If>
                            </View>
                          </If>
                        </View>
                      )}
                    </Each>
                  </Card>
                </If>
                <If when={tab() === "trees" && !!inventory()}>
                  <Card>
                    <View class="flex-row flex-wrap items-center gap-2">
                      <Text class="flex-1 text-base font-medium text-foreground">{projectText("gitTrees")}</Text>
                      <If when={active()}>
                        <ProjectRoots
                          api={api}
                          project={project()!}
                          disabled={sessionBusy()}
                          validation={c.features().includes("worktree_root_validation")}
                          updated={() => void refresh(id(), projectText("treeSaved"))}
                        />
                        <Button
                          id="tree-create"
                          label={projectText("createTree")}
                          compact
                          disabled={
                            sessionBusy() || !inventory()?.repositories.some((r) => !r.error && hostPath(r.path))
                          }
                          onPress={() =>
                            dialog.set({
                              type: "tree",
                              validation: c.features().includes("worktree_root_validation"),
                              project: project()!,
                              inventory: inventory()!,
                            })
                          }
                        />
                      </If>
                    </View>
                    <Text class={muted}>
                      {projectText("defaultRoot") + " · " + (inventory()?.default_root || text("not_set_2f5f1d6f"))}
                    </Text>
                    <If when={!inventoryRows().length}>
                      <Text class={muted}>{projectText("noTree")}</Text>
                    </If>
                    <Each of={inventoryRows()} key={(t) => JSON.stringify([t.repo, t.path])}>
                      {(t) => (
                        <View class="gap-2 border-t border-border py-2">
                          <Text class="text-sm font-medium text-foreground">
                            {t().branch || text("worktrees_detached")}
                          </Text>
                          <Text class={muted}>{t().path}</Text>
                          <Text class="text-xs text-muted-foreground">
                            {[
                              t().occupied ? projectText("occupied") : projectText("free"),
                              t().dirty === true
                                ? projectText("dirty")
                                : t().dirty === false
                                  ? text("worktrees_clean")
                                  : text("lifecycle_unknown_2217e6e4"),
                              t().locked ? projectText("locked") : "",
                              t().error ? text("host_folder_unavailable") : "",
                            ]
                              .filter(Boolean)
                              .join(" · ")}
                          </Text>
                          <If
                            when={
                              active() &&
                              hostPath(t().path) &&
                              !t().error &&
                              t().openable !== false &&
                              t().path_encoding !== "escaped" &&
                              !t().prunable
                            }
                          >
                            <View class="flex-row">
                              <If
                                when={
                                  t().project_owned ||
                                  project()?.workspace_bindings.some((w) => w.path === t().path) ||
                                  project()?.project_path === t().path
                                }
                                else={
                                  <Button
                                    id={"tree-bind-" + t().path}
                                    compact
                                    label={projectText("linkWorkspace")}
                                    disabled={sessionBusy()}
                                    onPress={() => dialog.set({ type: "bind", path: t().path, project: project()! })}
                                  />
                                }
                              >
                                <Button
                                  id={"tree-chat-" + t().path}
                                  compact
                                  label={projectText("newHere")}
                                  disabled={sessionBusy() || !canDraft()}
                                  onPress={() => start(t().path, true)}
                                />
                              </If>
                            </View>
                          </If>
                        </View>
                      )}
                    </Each>
                  </Card>
                </If>
                <If when={tab() === "resources" && !!data()}>
                  <Card>
                    <Text class="text-base font-medium text-foreground">{projectText("shared")}</Text>
                    <Each of={data()?.resources ?? []} key={(r) => r.kind}>
                      {(r) => (
                        <View class="flex-row items-center gap-3 border-t border-border py-2">
                          <Text class="flex-1 text-sm text-foreground">{resources[r().kind] || r().kind}</Text>
                          <Text class={muted}>
                            {r().present ? resourceCount(r().item_count) : projectText("notConfigured")}
                          </Text>
                        </View>
                      )}
                    </Each>
                  </Card>
                </If>
                <If when={tab() === "work"}>
                  <Each of={[id() + ":" + epoch()]} key={(key) => key}>
                    {() => (
                      <ProjectWork
                        delivery={{ select: jump }}
                        origin={base}
                        patrolScope={() => patrolAccess(c)}
                        allowBind={c.features().includes("work_session_binding")}
                        api={api}
                        project={project()!}
                        initialTicketId={link?.ticket}
                        sessionId={c.selected()}
                        locked={sessionBusy()}
                        lock={busy.set}
                      />
                    )}
                  </Each>
                </If>
              </If>
            </View>
          </Scroll>
        </View>
      </View>
      <If when={!!dialog()}>
        <ProjectDialog
          prompt={dialog()!}
          client={api}
          close={() => dialog.set(null)}
          draft={draft}
          updated={(p) => {
            dialog.set(null)
            filter.set("")
            if (p.id !== id()) tab.set("sessions")
            void refresh(p.id, projectText("saved"))
          }}
          created={(path) => {
            dialog.set(null)
            void refresh(id(), projectText("createdTree") + " " + path)
          }}
        />
      </If>
    </View>
  )
}
