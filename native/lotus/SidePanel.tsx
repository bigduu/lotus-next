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
import { Icon, IconButton } from "./Icons"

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
          <If
            when={!!c.selected() && c.inspectorTab() === "browser"}
            else={
              <Scroll class="min-h-0 flex-1">
                <If when={c.inspectorTab() === "details" || !c.selected()}>
                  <View class="gap-3 p-4">
                    <Text class="text-sm font-semibold text-foreground">
                      {c.info()?.title || tr("new_session_c57c30bc")}
                    </Text>
                    <If when={Boolean(c.info())}>
                      <Text class="text-xs text-muted-foreground">
                        {[
                          c.groups().find((g) => g.provider === c.info()?.provider)?.label || c.info()?.provider,
                          c.info()?.model,
                        ]
                          .filter(Boolean)
                          .join(" · ")}
                      </Text>
                      <View class="h-10 flex-row items-center justify-between border-t border-border pt-2">
                        <Text class="text-sm font-medium text-foreground">
                          {c.selected() === "bamboo-default-supervisor" ? "Supervisor" : "主会话"}
                        </Text>
                        <Text class="text-xs text-muted-foreground">
                          {c.running()
                            ? "运行中"
                            : c.info()?.waiting
                              ? "等待操作"
                              : c.info()?.lastRunStatus === "error"
                                ? "运行出错"
                                : "当前空闲"}
                        </Text>
                      </View>
                    </If>
                    <Stats chat={c} />
                    <If when={!!c.selected()}>
                      <View
                        role="button"
                        focusable
                        accessible
                        accessibilityLabel="工作目录"
                        testID="inspect-files"
                        onPress={() => c.inspect("files")}
                        class="h-10 flex-row items-center gap-2 border-t border-border pt-1 hover:bg-accent"
                      >
                        <Icon name="folder" />
                        <Text class="text-sm font-medium text-foreground">工作目录</Text>
                        <Text class="min-w-0 flex-1 truncate text-right text-xs text-muted-foreground">
                          {c.info()?.workspace?.split(/[\\/]/).filter(Boolean).pop() || "默认工作目录"}
                        </Text>
                        <Icon name="next" size={14} />
                      </View>
                    </If>
                    <If when={!!c.automation()}>
                      <AutomationSection chat={c} />
                    </If>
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
                    <If when={c.inspectorTab() === "side"}>
                      <SideChat chat={c} />
                    </If>
                    <If when={c.inspectorTab() === "actors"}>
                      <Actors chat={c} />
                    </If>
                    <If when={c.inspectorTab() === "files"}>
                      <Each
                        of={[JSON.stringify([c.info()?.created, c.info()?.projectId, c.info()?.workspace, c.owner()])]}
                        key={(key) => key}
                      >
                        {() => <Files chat={c} />}
                      </Each>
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
            }
          >
            <View class="min-h-0 flex-1 p-4">
              <BrowserPanel chat={c} />
            </View>
          </If>
        )}
      </Each>
    </View>
  )
}

function AutomationSection(props: { chat: Conversation }) {
  const c = props.chat,
    actions = c.automation
  return (
    <View class="gap-2 border-t border-border pt-2">
      <View
        testID="inspector-automation"
        role="button"
        accessible
        focusable
        accessibilityLabel="目标与循环"
        onPress={() => c.showAutomation.set(!c.showAutomation())}
        class="h-8 flex-row items-center gap-2 hover:bg-accent"
      >
        <Icon name="target" />
        <Text class="flex-1 text-sm font-medium text-foreground">目标与循环</Text>
        <Icon name={c.showAutomation() ? "down" : "next"} size={14} />
      </View>
      <If when={c.showAutomation()}>
        <Each of={["goal", "loop"]} key={(k) => k}>
          {(k) => (
            <View
              role="button"
              accessible
              focusable
              accessibilityLabel={k() === "goal" ? "对话目标" : "循环任务"}
              testID={"inspector-" + k()}
              class="h-16 flex-row items-center gap-3 rounded-xl border border-border bg-muted px-3 hover:bg-accent disabled:opacity-50"
              disabled={k() === "goal" ? actions()?.goalDisabled() : actions()?.loopDisabled()}
              onPress={() => (k() === "goal" ? actions()?.goal() : actions()?.loop())}
            >
              <Icon name={k() === "goal" ? "target" : "refresh"} />
              <View class="min-w-0 flex-1 gap-1">
                <Text class="text-sm font-medium text-foreground">{k() === "goal" ? "对话目标" : "循环任务"}</Text>
                <Text class="truncate text-xs text-muted-foreground">
                  {k() === "goal"
                    ? c.lines().goal?.objective || "设定结果，让助手检查是否达成"
                    : actions()?.loopTitle()}
                </Text>
              </View>
              <Icon name="next" size={14} />
            </View>
          )}
        </Each>
        <Text class="text-xs text-muted-foreground">两项可以同时使用，分别设置和停止。</Text>
      </If>
    </View>
  )
}
