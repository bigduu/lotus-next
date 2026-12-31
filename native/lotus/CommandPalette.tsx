import { product } from "./Product"
import type { ManagerGoals } from "./ProjectGoalController"
import { ProjectGoalPanel } from "./ProjectGoalPanel"
import { type createPersonalReports, showReportButton, reportTitle } from "./ProjectReportsController"
import { ProjectReportsPanel } from "./ProjectReportsPanel"
import { runProjectDream, canDream, dreamRunning } from "./ProjectDream"
import { DialogFrame, hasOpenDialog, Icon, IconButton, Menu, TextField, type Choice } from "../lotus-kit"
import { loopback } from "./LocalChat"
import { cleanup, effect, keymap, Scroll, signal, Text, View, windowSize } from "nsh"
import { request } from "./BambooSession"
import { jsonBody } from "./WorkbenchParts"
import { saveTranscript } from "./nativeExport"
import type { Conversation } from "./conversation"
import { shell, type ShellKey } from "./locales/shell"
import { text } from "./preferences"
import { roomFeature } from "./DiscussionService"
import { ScheduleHistory, scheduledRoot } from "./ScheduleHistory"

type Match = { session_id: string; message_id: string; session_title: string; content_preview: string }
export function validMatches(data: unknown): Match[] {
  if (
    !Array.isArray(data) ||
    data.some(
      (item) =>
        !item ||
        typeof item.session_id !== "string" ||
        !item.session_id ||
        !item.message_id ||
        typeof item.message_id !== "string" ||
        typeof item.session_title !== "string" ||
        typeof item.content_preview !== "string",
    )
  )
    throw Error(shell("invalidSearch"))
  return data
}
function Search(p: { chat: Conversation; close: () => void; commands: () => Choice[]; run: (id: string) => void }) {
  const c = p.chat,
    query = signal(""),
    matches = signal<Match[]>([]),
    message = signal<ShellKey | null>(null)
  const term = () => query().trim().toLowerCase()
  const actions = () => p.commands().filter((a) => !a.disabled && (a.label + a.id).toLowerCase().includes(term()))
  const sessions = () =>
    c
      .list()
      .filter((s) => !term() || s.id.toLowerCase().includes(term()) || s.title?.toLowerCase().includes(term()))
      .slice(0, 40)
  effect(() => {
    const q = query().trim(),
      origin = c.base()
    matches.set([])
    message.set(null)
    if (!origin || !q || !c.capabilities().includes("sessions.content_search.v1")) return
    if (Array.from(q).length > 256) {
      message.set("longSearch")
      return
    }
    const abort = new AbortController()
    const timer = setTimeout(async () => {
      message.set("searching")
      try {
        const data = await (
          await request(origin + "/api/v1/sessions/content/search", {
            ...jsonBody({ query: q }),
            signal: AbortSignal.any([abort.signal, AbortSignal.timeout(8000)]),
            cache: "no-store",
          })
        ).json()
        if (!abort.signal.aborted) {
          matches.set(validMatches(data?.matches))
          message.set(matches().length ? "content" : "noMessages")
        }
      } catch {
        if (!abort.signal.aborted) message.set("searchFailed")
      }
    }, 240)
    cleanup(() => {
      clearTimeout(timer)
      abort.abort()
    })
  })
  function choose(id: string, message?: string) {
    p.close()
    c.select(id)
    if (message && c.selected() === id) c.searchJump.set({ session: id, message })
  }
  return (
    <DialogFrame title={shell("search")} variant="palette" onDismiss={p.close}>
      <View testID="command-palette" class="shrink gap-1 rounded-2xl border border-border bg-popover p-2 shadow-lg">
        <View class="flex-row items-center gap-2 border-b border-border px-3">
          <Icon name="search" />
          <TextField
            autoFocus
            testID="command-query"
            placeholder={shell("searchHint")}
            variant="plain"
            class="h-11 min-w-0 flex-1 text-base"
            value={query()}
            onChange={(e) => query.set(e.value)}
            onSubmit={() => {
              if (actions().length) p.run(actions()[0].id)
              else if (sessions().length) choose(sessions()[0].id)
              else if (matches().length) choose(matches()[0].session_id, matches()[0].message_id)
            }}
          />
          <IconButton id="close-command" label={text("close_3fd47edc")} icon="close" onPress={p.close} />
        </View>
        <Scroll class="min-h-0 shrink" style={{ maxHeight: Math.min(470, windowSize().height - 124) }}>
          <If when={!!message()}>
            <Text class="px-3 py-2 text-xs text-muted-foreground">{message() ? shell(message()!) : ""}</Text>
          </If>
          <Each of={matches()} key={(m) => m.session_id + "/" + m.message_id}>
            {(m) => (
              <View
                testID={"found-" + m().message_id}
                role="button"
                focusable
                onPress={() => choose(m().session_id, m().message_id)}
                class="gap-1 rounded-lg px-3 py-2 hover:bg-accent focus:bg-accent"
              >
                <Text class="truncate text-sm font-medium text-foreground">{m().session_title}</Text>
                <Text class="truncate text-xs text-muted-foreground">{m().content_preview}</Text>
              </View>
            )}
          </Each>
          <Each of={actions()} key={(a) => a.id}>
            {(a) => (
              <View
                role="button"
                focusable
                class="h-9 flex-row items-center gap-2 rounded-lg px-3 hover:bg-accent focus:bg-accent"
                testID={"command-" + a().id}
                onPress={() => p.run(a().id)}
              >
                <Icon name="next" size={14} />
                <Text class="text-sm text-foreground">{a().label}</Text>
              </View>
            )}
          </Each>
          <If when={sessions().length > 0}>
            <Text class="px-3 py-2 text-xs text-muted-foreground">{text("sessions_c980de33")}</Text>
          </If>
          <Each of={sessions()} key={(s) => s.id}>
            {(s) => (
              <View
                role="button"
                focusable
                class="h-9 flex-row items-center gap-2 rounded-lg px-3 hover:bg-accent focus:bg-accent"
                onPress={() => choose(s().id)}
              >
                <Icon name="chat" size={14} />
                <Text class="min-w-0 flex-1 truncate text-sm text-foreground">{s().title || shell("untitled")}</Text>
              </View>
            )}
          </Each>
        </Scroll>
      </View>
    </DialogFrame>
  )
}
export function Commands(p: { chat: Conversation; goals: ManagerGoals; secondaryGoals: ManagerGoals; reports: ReturnType<typeof createPersonalReports>; split: boolean; toggleSplit: () => void }) {
  const c = p.chat,
    open = signal(false),
    history = signal(false),
    search = c.palette,
    exporting = signal(false)
  const goals = p.goals
  const reports = p.reports
  const reportLabel = () => reportTitle(reports.unread())
  const active = () => !!c.selected(),
    locked = () => c.connecting() || c.busy()
  const options = (): Choice[] => [
    { id: "search", label: shell("search") + "    ⌘K" },
    { id: "new", label: text("new_session_58e21b87") + "    ⌘N", disabled: !c.base() || locked() },
    ...(loopback(c.base()) ? [{ id: "local", label: shell("newLocal"), disabled: locked() }] : []),
    { id: "context", label: shell("context"), disabled: c.localText() || !c.owner() || locked() },
    { id: "projects", label: shell("projects"), disabled: !c.base() || locked() },
    ...(scheduledRoot(c) ? [{ id: "schedule-history", label: text("schedule_history"),
      disabled: locked() || c.loading() || c.peerLocked() }] : []),
    ...(goals.entry() ? [{ id: "project-goals", label: text("goals_title"), disabled: locked() }] : []),
    ...(reports.entry() ? [{ id: "project-reports", label: reportLabel(), disabled: locked() }] : []),
    ...(c.owner() && c.features().includes(roomFeature)
      ? [{ id: "discussions", label: text("discussion_title") }]
      : []),
    {
      id: "split",
      label: p.split ? shell("closeSplit") : shell("split"),
      disabled: windowSize().width < 900 || !c.base() || locked(),
    },
    {
      id: "side",
      label: text("side_chat_title"),
      disabled: c.localText() || !active() || !c.features().includes("session_side_chat"),
    },
    { id: "files", label: text("workspace_files_c0c1e416"), disabled: c.localText() || !active() },
    { id: "review", label: shell("review"), disabled: c.localText() || !active() },
    { id: "actors", label: text("conversation_agents"), disabled: c.localText() || !active() },
    { id: "tasks", label: text("session_task_dag_dependencies"), disabled: c.localText() || !active() },
    ...(canDream(c) ? [{ id: "dream", label: text("project_dream_run"), disabled: dreamRunning(c) || locked() }] : []),
    { id: "workflows", label: text("workflow_c71d0bca"), disabled: c.localText() || !active() },
    { id: "browser", label: text("browser_e19c3b9e"), disabled: c.localText() || !active() },
    { id: "reload", label: shell("reload"), disabled: !active() || locked() },
    {
      id: "md",
      label: text("export_as_markdown_ac8b027c"),
      disabled: !active() || exporting() || c.loading() || c.running(),
    },
    {
      id: "pdf",
      label: text("export_as_pdf_e42c8735"),
      disabled: !active() || exporting() || c.loading() || c.running(),
    },
    { id: "settings", label: text("system_settings_68ea5dd4") + "    ⌘," },
  ]
  const close = () => search.set(false)
  let disposed = false
  cleanup(() => {
    disposed = true
  })
  async function save(kind: "md" | "pdf") {
    const origin = c.base(),
      sid = c.selected(),
      source = c.info()
    const same = () =>
      !disposed && active() && origin === c.base() && sid === c.selected() &&
      !c.connecting() && !c.loading() && !c.running() &&
      source?.birth === c.info()?.birth && source?.created === c.info()?.created
    exporting.set(true)
    try {
      c.notice.set(shell("exporting"))
      const rows = await c.exportRows()
      if (!same()) return
      const ok = await saveTranscript(source?.title || product(), rows, kind, same)
      if (same()) c.notice.set(ok ? shell("exported") : "")
    } catch (e) {
      if (same()) c.notice.set(e instanceof Error ? e.message : shell("exportFailed"))
    } finally {
      if (!disposed && c.notice() === shell("exporting")) c.notice.set("")
      exporting.set(false)
    }
  }
  const run = (key: string) => {
    if (p.secondaryGoals.opened()) return
    if (goals.opened() || reports.opened() || history()) return
    if (!options().some((v) => v.id === key && !v.disabled)) return
    close()
    switch (key) {
      case "schedule-history":
        history.set(true)
        break
      case "project-goals":
        goals.open()
        break
      case "project-reports":
        reports.open()
        break
      case "dream":
        void runProjectDream(c)
        break
      case "search":
        search.set(true)
        break
      case "local":
        c.startLocalChat()
        break
      case "new":
        c.select("")
        break
      case "split":
        p.toggleSplit()
        break
      case "context":
        c.contextOpen.set(true)
        break
      case "projects":
        c.openProjects()
        break
      case "discussions":
      case "settings":
        c.panel.set(key)
        break
      case "reload":
        c.reloadSession(c.selected())
        break
      case "md":
      case "pdf":
        void save(key)
        break
      case "side":
      case "actors":
      case "tasks":
      case "review":
      case "files":
      case "workflows":
      case "browser":
        c.inspect(key)
        break
    }
  }
  // Keep local confirmation, dismissal and palette choices working. Only
  // the always-on shortcuts belong to the background chat.
  const shortcut = (key: string) => () => { if (!hasOpenDialog()) run(key) }
  cleanup(
    keymap.bind(
      { "mod+k": shortcut("search"), "mod+n": shortcut("new"), "mod+,": shortcut("settings") },
      { when: "always" },
    ),
  )
  return (
    <View class="flex-row items-center">
      <If when={!!goals.entry() && !p.split && windowSize().width >= 1160}>
        <IconButton id="open-project-goals" icon="target" label={text("goals_title")} disabled={locked()} onPress={goals.open} />
      </If>
      <If when={!!reports.entry() && showReportButton(p.split)}>
        <View class="items-center">
          <IconButton id="open-project-reports" icon="list" label={reportLabel()} disabled={locked()} onPress={reports.open} />
          <If when={!!reports.unread()}>
            <View style={{ pointerEvents: "none" }} class="absolute right-0 top-0 rounded-full bg-primary px-1">
              <Text testID="project-reports-unread" class="text-xs font-medium text-primary-foreground">
                {(reports.unread() ?? 0) > 99 ? "99+" : String(reports.unread())}
              </Text>
            </View>
          </If>
        </View>
      </If>
      <Menu
        id="chat-menu"
        open={open()}
        setOpen={open.set}
        align="end"
        width={Math.max(239, shell("search").length * 8 + 54)}
        trigger={
          <View
            role="button"
            testID="more-chat"
            accessible
            focusable
            accessibilityLabel={shell("more")}
            class="size-8 items-center justify-center rounded-lg hover:bg-accent"
          >
            <Icon name="more" />
          </View>
        }
        options={options()}
        choose={run}
      />
      <If when={search()}>
        <Search chat={c} close={close} commands={() => options().filter((o) => o.id !== "search")} run={run} />
      </If>
      <If when={history()}>
        <ScheduleHistory chat={c} close={() => history.set(false)} />
      </If>
      <If when={goals.opened() && !!goals.entry()}>
        <ProjectGoalPanel scope={goals.entry()!} close={goals.close} />
      </If>
      <If when={reports.opened() && !!reports.entry()}>
        <ProjectReportsPanel scope={reports.entry()!} close={reports.close} />
      </If>
    </View>
  )
}
