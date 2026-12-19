import { Floating, hint, Icon, IconButton } from "../lotus-kit"
import { Text, View, signal, effect, cleanup, windowSize } from "nsh"
import { projectClient, supervisorId } from "./ProjectService"
import { canDream, dreamRunning, runProjectDream } from "./ProjectDream"
import { text, localize as l } from "./preferences"
import type { Conversation } from "./conversation"
export function WorkspaceHeader(props: { chat: Conversation; welcome?: boolean }) {
  const c = props.chat,
    projectName = signal(""),
    manager = signal(""),
    menu = signal(false)
  const project = () => c.info()?.projectId || c.projectId() || ""
  const path = () => c.info()?.workspace || c.workspacePath() || ""
  const folder = () => path().split(/[\\/]/).filter(Boolean).pop() || text("working_directory_3db7b06b")
  let current = 0
  cleanup(() => {
    current++
  })
  effect(() => {
    const id = project(),
      origin = c.base(),
      owner = c.owner(),
      read = ++current
    menu.set(false)
    projectName.set("")
    manager.set("")
    if (!owner || !id || !origin) return
    const live = () => current === read && c.base() === origin && project() === id && c.owner()
    void projectClient(origin, live)
      .list()
      .then((rows) => {
        if (!live()) return
        const row = rows.find((p) => p.id === id)
        projectName.set(row?.name ?? "")
        if (row?.status === "active" && row.project_manager_session_id) manager.set(row.project_manager_session_id)
      })
      .catch(() => {})
  })
  return (
    <View class="flex-row items-center gap-2">
      <If when={!props.welcome && !!projectName() && windowSize().width >= 1130}>
        <View
          role="button"
          accessible
          focusable
          onPress={() => c.openProjects()}
          class="h-8 max-w-[180px] justify-center rounded-md px-1 hover:bg-accent"
        >
          <Text class="truncate text-xs text-muted-foreground">
            {projectName()} / {c.info()?.category || text("project_category_none")}
          </Text>
        </View>
      </If>
      <Floating
        align={props.welcome ? "start" : "end"}
        width={286}
        open={menu()}
        onOpenChange={menu.set}
        trigger={
          <View
            role="button"
            accessible
            focusable
            testID="workspace-files"
            accessibilityLabel={text("select_working_directory_18240aa3")}
            tooltip={hint(text("select_working_directory_18240aa3"), menu(), "bottom")}
            class={
              props.welcome
                ? "h-8 max-w-[290px] flex-row items-center rounded-xl bg-muted px-3 hover:bg-accent"
                : "h-8 max-w-[132px] flex-row items-center gap-1.5 rounded-md px-1.5 hover:bg-accent"
            }
          >
            <If when={!props.welcome}>
              <Icon name="folder" />
            </If>
            <If when={props.welcome || windowSize().width >= 960}>
              <Text class="min-w-0 shrink truncate text-sm font-medium text-foreground">
                {props.welcome
                  ? text("project_79f326be") +
                    " · " +
                    (projectName() || (path() ? folder() : text("no_project_4fdaa950")))
                  : folder()}
              </Text>
            </If>
          </View>
        }
      >
        <View class="gap-2 p-2">
          <Text class="text-sm font-medium text-foreground">{text("working_directory_3db7b06b")}</Text>
          <Text class="text-xs text-muted-foreground">{path() || text("default_working_directory_3d80c40d")}</Text>
          <Each
            of={[
              { key: "files", label: text("workspace_files_c0c1e416") },
              ...(canDream(c)
                ? [{ key: "dream", label: text(dreamRunning(c) ? "project_dream_running" : "project_dream_run") }]
                : []),
              {
                key: "folders",
                label: l(
                  "选择项目和目录",
                  "Choose project and folder",
                  "選擇專案與目錄",
                  "プロジェクトとフォルダーを選択",
                  "Choisir un projet et un dossier",
                  "प्रोजेक्ट और फ़ोल्डर चुनें",
                ),
              },
              { key: "trees", label: text("worktrees_title") },
            ].filter((v) => v.key !== "files" || !!c.selected())}
            key={(o) => o.key}
          >
            {(o) => (
              <View
                role="button"
                focusable
                accessible
                testID={"workspace-" + o().key + "-open"}
                disabled={o().key === "dream" && dreamRunning(c)}
                class="h-8 justify-center rounded-lg px-2 hover:bg-accent focus:bg-accent"
                onPress={() => {
                  menu.set(false)
                  if (o().key === "files") c.inspect("files")
                  else if (o().key === "dream") void runProjectDream(c)
                  else c.openProjects(o().key)
                }}
              >
                <Text class="text-sm text-foreground">{o().label}</Text>
              </View>
            )}
          </Each>
        </View>
      </Floating>
      <If when={c.owner() && !!c.selected() && (c.selected() === supervisorId || c.selected() === manager())}>
        <IconButton id="session-work" label={text("project_work_title")} icon="board" onPress={() => c.openWork()} />
      </If>
      <If when={!!c.selected()}>
        <IconButton id="side-chat" label={text("side_chat_open")} icon="chat" onPress={() => c.inspect("side")} />
      </If>
    </View>
  )
}
