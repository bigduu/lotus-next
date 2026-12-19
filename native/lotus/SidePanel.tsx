import { text as tr } from "./preferences"
import { Scroll, Text, View } from "nsh"
import type { Conversation, InspectorTab } from "./conversation"
import { SelectField } from "./SelectField"
import { InspectorTools } from "./InspectorTools"
import { Stats, Files, SideChat, Actors } from "./WorkViews"
import { WorkflowPanel } from "./WorkflowPanel"
import { BrowserPanel } from "./BrowserPanel"
import { ChangeReview } from "./ChangeReview"
const panes: { value: InspectorTab; label: string }[] = [
  { value: "details", label: "会话详情" },
  { value: "side", label: "侧聊" },
  { value: "files", label: "工作区文件" },
  { value: "review", label: "审查更改" },
  { value: "actors", label: "子代理" },
  { value: "browser", label: "浏览器" },
  { value: "workflows", label: "工作流" },
]
import { IconButton } from "./Icons"

export function SidePanel(props: { chat: Conversation; width: number }) {
  const c = props.chat
  return (
    <View testID="right-panel" class="h-full border-l border-border bg-background" style={{ width: props.width }}>
      <View class="h-14 flex-row items-center justify-between border-b border-border px-4">
        <SelectField
          id="workbench-tab"
          width={196}
          value={c.inspectorTab()}
          label="工作台"
          options={panes.map((item) => ({ ...item, disabled: item.value !== "details" && !c.selected() }))}
          onChange={(v) => {
            const tab = panes.find((t) => t.value === v)
            if (tab) c.inspect(tab.value)
          }}
        />
        <IconButton id="close-panel" label="关闭侧栏" icon="close" onPress={() => c.panel.set(null)} />
      </View>
      <Each of={[c.base() + "|" + c.selected() + "|" + c.inspectorTab()]} key={(v) => v}>
        {() => (
          <Scroll class="min-h-0 flex-1">
            <If when={c.inspectorTab() === "details" || !c.selected()}>
              <View class="gap-4 p-4">
                <Text class="text-sm font-semibold text-foreground">
                  {c.info()?.title || tr("new_session_c57c30bc")}
                </Text>
                <If when={Boolean(c.info())}>
                  <Text class="text-xs text-muted-foreground">工作目录</Text>
                  <Text class="text-sm text-foreground">{c.info()?.workspace || "默认工作目录"}</Text>
                  <Text class="text-xs text-muted-foreground">模型</Text>
                  <Text class="text-sm text-foreground">
                    {[c.info()?.provider, c.info()?.model].filter(Boolean).join(" / ")}
                  </Text>
                </If>
                <Stats chat={c} />
                <View class="flex-row items-center justify-between border-t border-border pt-3">
                  <Text class="text-sm font-semibold text-foreground">会话待办</Text>
                  <IconButton
                    id="refresh-tasks"
                    label="刷新待办"
                    icon="refresh"
                    disabled={!c.selected()}
                    onPress={() => void c.refreshTasks()}
                  />
                </View>
                <If when={!c.todo().length}>
                  <Text class="text-sm text-muted-foreground">
                    {c.todoError() || (c.taskLoading() ? "正在读取…" : "暂无待办")}
                  </Text>
                </If>
                <Each of={c.todo()} key={(item) => item.id}>
                  {(item) => (
                    <View class="gap-1">
                      <Text class="text-sm text-foreground">{item().description}</Text>
                      <Text class="text-xs text-muted-foreground">{item().status}</Text>
                    </View>
                  )}
                </Each>
                <If when={!!c.selected()}>
                  <InspectorTools chat={c} />
                </If>
              </View>
            </If>
            <If when={!!c.selected() && c.inspectorTab() !== "details"}>
              <View class="gap-3 p-4">
                <If when={c.inspectorTab() === "browser"}>
                  <BrowserPanel chat={c} />
                </If>
                <If when={c.inspectorTab() === "side"}>
                  <SideChat chat={c} />
                </If>
                <If when={c.inspectorTab() === "actors"}>
                  <Actors chat={c} />
                </If>
                <If when={c.inspectorTab() === "files"}>
                  <Files chat={c} />
                </If>
                <If when={c.inspectorTab() === "workflows"}>
                  <WorkflowPanel chat={c} />
                </If>
                <If when={c.inspectorTab() === "review"}>
                  <ChangeReview chat={c} />
                </If>
              </View>
            </If>
          </Scroll>
        )}
      </Each>
    </View>
  )
}
