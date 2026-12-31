import { Button, Floating, Tabs, Icon, IconButton, SelectField } from "../lotus-kit"
import { text as tr, localize as l } from "./preferences"
import { effect, signal, Scroll, Text, View } from "nsh"
import type { Conversation, InspectorTab } from "./conversation"
import { InspectorTools } from "./InspectorTools"
import { Stats, Files, Actors } from "./WorkViews"
import { SideChat } from "./SideChat"
import { WorkflowPanel } from "./WorkflowPanel"
import { BrowserPanel } from "./BrowserPanel"
import { ChangeReview } from "./ChangeReview"
import { taskStatus } from "./WorkbenchLabels"
import { TaskGraph } from "./TaskGraph"
import type { ManagerGoals } from "./ProjectGoalController"
import { ProjectWorkbench } from "./ProjectWorkbench"
const panes = (): { value: InspectorTab; label: string }[] => [
  {
    value: "details",
    label: l("会话详情", "Session details", "對話詳情", "セッションの詳細", "Détails de la session", "सत्र का विवरण"),
  },
  { value: "side", label: tr("side_chat_title") },
  { value: "files", label: tr("workspace_files_c0c1e416") },
  {
    value: "review",
    label: l("审查更改", "Review changes", "檢閱變更", "変更を確認", "Examiner les modifications", "बदलावों की समीक्षा"),
  },
  { value: "actors", label: tr("org_child") },
  { value: "tasks", label: tr("session_task_dag_dependencies") },
  { value: "work", label: tr("org_tickets") },
  { value: "browser", label: tr("browser_e19c3b9e") },
  { value: "workflows", label: tr("workflow_c71d0bca") },
]

const workbenchLabel = () => l("工作台", "Workbench", "工作台", "ワークベンチ", "Espace de travail", "कार्यस्थान")

function PanelControls(p: { chat: Conversation; compact?: boolean }) {
  const c = p.chat
  return (
    <View class={p.compact ? "flex-row" : "flex-row gap-1"}>
      <IconButton
        id="maximize-panel"
        label={
          c.dock.state().expanded
            ? l(
                "还原工作台",
                "Restore workbench",
                "還原工作台",
                "元のサイズに戻す",
                "Restaurer le panneau",
                "कार्यस्थान बहाल करें",
              )
            : l(
                "最大化工作台",
                "Maximize workbench",
                "放大工作台",
                "ワークベンチを最大化",
                "Agrandir le panneau",
                "कार्यस्थान बड़ा करें",
              )
        }
        icon={c.dock.state().expanded ? "split" : "focus"}
        onPress={c.dock.toggle}
      />
      <IconButton
        id="close-panel"
        label={l("关闭侧栏", "Close panel", "關閉側欄", "パネルを閉じる", "Fermer le panneau", "पैनल बंद करें")}
        icon="close"
        onPress={c.dock.close}
      />
    </View>
  )
}

function WorkbenchMenu(p: { chat: Conversation; items: ReturnType<typeof panes>; choose: (id: string) => void }) {
  const c = p.chat
  const open = signal(false)
  const remaining = () => p.items.filter((item) => !c.dock.state().tabs.includes(item.value))
  function choose(id: string) {
    open.set(false)
    p.choose(id)
  }
  return (
    <Floating
      open={open()}
      onOpenChange={open.set}
      align="end"
      width={256}
      trigger={<IconButton id="workbench-tab" menuOpen={open()} icon="down" label={workbenchLabel()} />}
    >
      <Scroll testID="workbench-menu" class="min-h-0 shrink">
        <Text class="px-2 py-1.5 text-xs text-muted-foreground">{workbenchLabel()}</Text>
        <Tabs
          id="open-tools"
          orientation="vertical"
          value={c.inspectorTab()}
          items={c.dock.state().tabs.flatMap((id) => p.items.filter((item) => item.value === id))}
          onClose={c.dock.remove}
          onReorder={c.dock.reorder}
          onSelect={choose}
        />
        <If when={!!remaining().length}>
          <View class="mt-1 border-t border-border pt-1">
            <Tabs id="workbench-options" orientation="vertical" items={remaining()} value="" onSelect={choose} />
          </View>
        </If>
      </Scroll>
    </Floating>
  )
}

export function SidePanel(props: { chat: Conversation; goals: ManagerGoals; width: number; floating?: boolean }) {
  const c = props.chat
  const work = () =>
    c.owner() && !!c.selected() && (c.selected() === "bamboo-default-supervisor" || !!c.info()?.projectId)
  effect(() => {
    if (c.info() && !work() && c.dock.state().tabs.includes("work")) c.dock.remove("work")
  })
  const available = () => panes().filter((t) => t.value !== "work" || work())
  const choose = (id: string) => {
    const item = available().find((t) => t.value === id)
    if (item) c.inspect(item.value)
  }
  const browser = () => !!c.selected() && c.inspectorTab() === "browser"
  return (
    <View testID="right-panel" class="h-full border-l border-border bg-background" style={{ width: props.width }}>
      <If when={!browser()}>
        <View class="h-14 flex-row items-center justify-between border-b border-border px-4">
          <SelectField
            id="workbench-tab"
            width={196}
            value={c.inspectorTab()}
            label={workbenchLabel()}
            options={available().map((item) => ({ ...item, disabled: item.value !== "details" && !c.selected() }))}
            onChange={choose}
          />
          <PanelControls chat={c} />
        </View>
        <If when={c.dock.state().tabs.length > 1}>
          <Tabs
            id="open-tools"
            value={c.inspectorTab()}
            items={c.dock.state().tabs.flatMap((id) => available().filter((p) => p.value === id))}
            onClose={c.dock.remove}
            onReorder={c.dock.reorder}
            onSelect={choose}
          />
        </If>
      </If>
      <Each of={[JSON.stringify([c.base(), c.selected(), c.inspectorTab(),
        c.inspectorTab() === "side" ? [c.owner(), c.sideTarget()] : null])]} key={(v) => v}>
        {() => (
          <If
            when={browser()}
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
                          {c.selected() === "bamboo-default-supervisor" ? "Supervisor" : tr("org_root")}
                        </Text>
                        <Text class="text-xs text-muted-foreground">
                          {c.running()
                            ? tr("workflow_run_status_running")
                            : c.info()?.waiting
                              ? l("等待操作", "Waiting", "等待操作", "操作待ち", "En attente", "प्रतीक्षारत")
                              : c.info()?.lastRunStatus === "error"
                                ? l("运行出错", "Failed", "執行失敗", "実行エラー", "Échec", "विफल")
                                : l("当前空闲", "Idle", "目前閒置", "待機中", "Inactif", "निष्क्रिय")}
                        </Text>
                      </View>
                    </If>
                    <Stats chat={c} />
                    <If when={!!c.selected()}>
                      <View
                        role="button"
                        focusable
                        accessible
                        accessibilityLabel={tr("working_directory_3db7b06b")}
                        testID="inspect-files"
                        onPress={() => c.inspect("files")}
                        class="h-10 flex-row items-center gap-2 border-t border-border pt-1 hover:bg-accent"
                      >
                        <Icon name="folder" />
                        <Text class="text-sm font-medium text-foreground">{tr("working_directory_3db7b06b")}</Text>
                        <Text class="min-w-0 flex-1 truncate text-right text-xs text-muted-foreground">
                          {c.info()?.workspace?.split(/[\\/]/).filter(Boolean).pop() ||
                            tr("chat_worktree_default_workspace")}
                        </Text>
                        <Icon name="next" size={14} />
                      </View>
                    </If>
                    <If when={!!c.automation()}>
                      <AutomationSection chat={c} />
                    </If>
                    <View class="flex-row items-center justify-between border-t border-border pt-3">
                      <Text class="text-sm font-semibold text-foreground">
                        {l("会话待办", "Tasks", "待辦事項", "タスク", "Tâches", "कार्य")}
                      </Text>
                      <IconButton
                        id="refresh-tasks"
                        label={l(
                          "刷新待办",
                          "Refresh tasks",
                          "重新整理待辦",
                          "タスクを更新",
                          "Actualiser les tâches",
                          "कार्य रीफ़्रेश करें",
                        )}
                        icon="refresh"
                        disabled={!c.selected()}
                        onPress={() => void c.refreshTasks()}
                      />
                    </View>
                    <If when={!c.todo().length}>
                      <Text class="text-sm text-muted-foreground">
                        {c.todoError() ||
                          (c.taskLoading()
                            ? l("正在读取…", "Loading…", "載入中…", "読み込み中…", "Chargement…", "लोड हो रहा है…")
                            : l("暂无待办", "No tasks", "暫無待辦", "タスクなし", "Aucune tâche", "कोई कार्य नहीं"))}
                      </Text>
                    </If>
                    <If when={!!c.todo().length}>
                      <View
                        role="button"
                        testID="show-task-graph"
                        focusable
                        onPress={() => c.inspect("tasks")}
                        class="flex-row items-center gap-2 rounded-lg px-2 py-2 hover:bg-accent"
                      >
                        <Icon name="network" />
                        <Text class="text-sm text-foreground">{tr("session_task_dag_dependencies")}</Text>
                      </View>
                    </If>
                    <Each of={c.todo()} key={(item) => item.id}>
                      {(item) => (
                        <View class="gap-1">
                          <Text class="text-sm text-foreground">{item().description}</Text>
                          <Text class="text-xs text-muted-foreground">{taskStatus(item().status)}</Text>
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
                      <If when={!!c.info() && !c.connecting()} else={
                        <View class="gap-2">
                          <Text testID="side-loading" class="text-sm text-muted-foreground">
                            {tr(c.loading() || c.connecting() ? "side_chat_loading" : "side_chat_read_failed")}
                          </Text>
                          <If when={!c.loading() && !c.connecting()}>
                            <Button id="side-recheck" label={tr("retry_b8784c8d")} onPress={c.refreshCurrent} />
                          </If>
                        </View>
                      }>
                        <SideChat chat={c} floating={props.floating} />
                      </If>
                    </If>
                    <If when={c.inspectorTab() === "tasks"}>
                      <TaskGraph chat={c} />
                    </If>
                    <If when={c.inspectorTab() === "work"}>
                      <If when={!work()}>
                        <Text class="text-sm text-muted-foreground">
                          {l(
                            "等待确认工单权限",
                            "Checking work access",
                            "檢查工單權限",
                            "権限を確認中",
                            "Vérification des droits",
                            "अनुमति की जाँच",
                          )}
                        </Text>
                      </If>
                      <ProjectWorkbench chat={c} goals={props.goals} available={work()} />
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
            <BrowserPanel
              chat={c}
              width={props.width}
              switcher={<WorkbenchMenu chat={c} items={available()} choose={choose} />}
              controls={<PanelControls chat={c} compact />}
            />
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
        accessibilityLabel={tr("plans_title")}
        onPress={() => c.showAutomation.set(!c.showAutomation())}
        class="h-8 flex-row items-center gap-2 hover:bg-accent"
      >
        <Icon name="target" />
        <Text class="flex-1 text-sm font-medium text-foreground">{tr("plans_title")}</Text>
        <Icon name={c.showAutomation() ? "down" : "next"} size={14} />
      </View>
      <If when={c.showAutomation()}>
        <Each of={["goal", "loop"]} key={(k) => k}>
          {(k) => (
            <View
              role="button"
              accessible
              focusable
              accessibilityLabel={k() === "goal" ? tr("plans_goal") : tr("plans_loop")}
              testID={"inspector-" + k()}
              class="h-16 flex-row items-center gap-3 rounded-xl border border-border bg-muted px-3 hover:bg-accent disabled:opacity-50"
              disabled={k() === "goal" ? actions()?.goalDisabled() : actions()?.loopDisabled()}
              onPress={() => (k() === "goal" ? actions()?.goal() : actions()?.loop())}
            >
              <Icon name={k() === "goal" ? "target" : "refresh"} />
              <View class="min-w-0 flex-1 gap-1">
                <Text class="text-sm font-medium text-foreground">
                  {k() === "goal" ? tr("plans_goal") : tr("plans_loop")}
                </Text>
                <Text class="truncate text-xs text-muted-foreground">
                  {k() === "goal" ? c.lines().goal?.objective || tr("plans_goal_hint") : actions()?.loopTitle()}
                </Text>
              </View>
              <Icon name="next" size={14} />
            </View>
          )}
        </Each>
        <Text class="text-xs text-muted-foreground">{tr("plans_independent")}</Text>
      </If>
    </View>
  )
}
