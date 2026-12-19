import { Text, View, signal, effect, cleanup, windowSize } from "nsh"
import { Icon, IconButton } from "./Icons"
import { Floating, hint } from "./ui"
import { projectClient } from "./ProjectService"
import type { Conversation } from "./conversation"
export function WorkspaceHeader(props: { chat: Conversation; welcome?: boolean }) {
  const c = props.chat,
    projectName = signal(""),
    menu = signal(false)
  const project = () => c.info()?.projectId || c.projectId() || ""
  const path = () => c.info()?.workspace || c.workspacePath() || ""
  const folder = () => path().split(/[\\/]/).filter(Boolean).pop() || "工作目录"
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
    if (!owner || !id || !origin) return
    const live = () => current === read && c.base() === origin && project() === id && c.owner()
    void projectClient(origin, live)
      .list()
      .then((rows) => {
        if (live()) projectName.set(rows.find((p) => p.id === id)?.name ?? "")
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
            {projectName()} / {c.info()?.category || "未分类"}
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
            accessibilityLabel="选择工作目录"
            tooltip={hint("选择工作目录", menu(), "bottom")}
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
                {props.welcome ? "项目 · " + (projectName() || (path() ? folder() : "不指定项目")) : folder()}
              </Text>
            </If>
          </View>
        }
      >
        <View class="gap-2 p-2">
          <Text class="text-sm font-medium text-foreground">工作目录</Text>
          <Text class="text-xs text-muted-foreground">{path() || "默认工作目录"}</Text>
          <Each
            of={[
              { key: "files", label: "工作区文件" },
              { key: "folders", label: "选择项目和目录" },
              { key: "trees", label: "管理工作树" },
            ].filter((v) => v.key !== "files" || !!c.selected())}
            key={(o) => o.key}
          >
            {(o) => (
              <View
                role="button"
                focusable
                accessible
                testID={"workspace-" + o().key + "-open"}
                class="h-8 justify-center rounded-lg px-2 hover:bg-accent focus:bg-accent"
                onPress={() => {
                  menu.set(false)
                  if (o().key === "files") c.inspect("files")
                  else c.openProjects(o().key)
                }}
              >
                <Text class="text-sm text-foreground">{o().label}</Text>
              </View>
            )}
          </Each>
        </View>
      </Floating>
      <If when={!!c.selected()}>
        <IconButton id="side-chat" label="打开侧聊" icon="chat" onPress={() => c.inspect("side")} />
      </If>
    </View>
  )
}
