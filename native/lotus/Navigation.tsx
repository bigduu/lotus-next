import { text as tr } from "./preferences"
import { Clipboard, Text, View, signal, token } from "nsh"
import { Input } from "nsh/base"
import { Icon, IconButton } from "./Icons"
import type { Conversation } from "./conversation"
import { projectClient } from "./ProjectService"
import { Menu, Modal } from "./ui"
import { loopback } from "./LocalChat"
import { QuickTaskDialog } from "./QuickTaskDialog"
import { SessionList } from "./SessionList"

export function Navigation(props: { chat: Conversation; close: () => void; collapse: () => void }) {
  const c = props.chat,
    query = signal(""),
    quick = signal(""),
    guide = signal(false),
    supervisorMenu = signal(false),
    newMenu = signal(false)

  const blocked = () => !c.base() || c.busy() || c.connecting()
  const project = () =>
    c.info()?.projectId || c.projectId() || c.list().find((s) => s.id === c.selected())?.project_id || ""
  function projects(tab = "sessions") {
    props.close()
    c.openProjects(tab)
  }
  function task() {
    if (project() && c.features().includes("sessions.project_category_list.v1")) quick.set(project())
    else projects()
  }
  async function supervisor() {
    if (!c.owner() || c.busy() || c.connecting()) return
    const base = c.base()
    c.busy.set(true)
    try {
      const id = await projectClient(base, () => c.base() === base).manager()
      if (base === c.base()) {
        props.close()
        c.busy.set(false)
        c.select(id)
        void c.refreshList()
      }
    } catch {
      c.notice.set("无法打开 Supervisor 会话，请刷新后重试")
    } finally {
      c.busy.set(false)
    }
  }
  return (
    <View
      testID="navigation"
      class="h-full border-r border-border"
      style={{ width: 289, backgroundColor: token("sidebar") }}
    >
      <View class="h-[52px] flex-row items-center gap-2 px-3.5">
        <Icon name="brand" size={28} color={token("foreground")} />
        <Text class="flex-1 text-base font-semibold text-foreground">Bodhi</Text>
        <IconButton id="projects" label="管理项目" icon="folder" disabled={blocked()} onPress={() => projects()} />
        <IconButton
          id="project-board"
          label="项目工单看板"
          icon="board"
          disabled={blocked()}
          onPress={() => projects("work")}
        />
        <IconButton
          id="project-trees"
          label="Worktree 管理"
          icon="branch"
          disabled={blocked()}
          onPress={() => projects("trees")}
        />
        <IconButton id="collapse" label={tr("collapse_sidebar_bb0b6e36")} icon="panel" onPress={props.collapse} />
      </View>
      <View class="gap-2 px-3">
        <View class="h-8 flex-row items-center rounded-lg pr-1 hover:bg-accent">
          <View
            testID="supervisor"
            role="button"
            focusable
            accessible
            accessibilityLabel="Supervisor"
            disabled={!c.owner() || c.busy() || c.connecting()}
            class="h-8 flex-1 flex-row items-center gap-2 px-3"
            onPress={() => void supervisor()}
          >
            <Icon name="target" />
            <Text class="flex-1 text-sm text-foreground">Supervisor</Text>
          </View>
          <Menu
            id="actions-bamboo-default-supervisor"
            open={supervisorMenu()}
            setOpen={supervisorMenu.set}
            width={166}
            align="end"
            trigger={
              <View
                testID="more-bamboo-default-supervisor"
                role="button"
                focusable
                accessible
                accessibilityLabel="Supervisor 操作"
                disabled={blocked()}
                class="size-6 items-center justify-center rounded-md hover:bg-card"
              >
                <Icon name="more" />
              </View>
            }
            options={[
              { id: "manage", label: "管理范围与工单", disabled: !c.owner() },
              { id: "copy", label: "复制会话 ID" },
            ]}
            choose={(key) => {
              if (key === "manage" && c.owner()) projects("supervisor")
              if (key === "copy")
                void Clipboard.writeText("bamboo-default-supervisor")
                  .then((result) => {
                    if (result === "failed") c.notice.set("复制失败")
                  })
                  .catch(() => c.notice.set("复制失败"))
            }}
          />
        </View>
        <View class="h-[38px] flex-row items-center rounded-2xl border border-border bg-background px-1 shadow-sm">
          <View
            testID="new-chat"
            role="button"
            accessible
            focusable
            accessibilityLabel={tr("new_session_58e21b87")}
            disabled={blocked()}
            class="h-8 flex-1 flex-row items-center gap-2 rounded-xl px-2 hover:bg-accent disabled:opacity-50"
            onPress={() => {
              c.select("")
              props.close()
            }}
          >
            <Icon name="new" color={token("foreground")} />
            <Text class="flex-1 text-sm font-medium text-foreground">{tr("new_session_58e21b87")}</Text>
          </View>
          <View class="h-4 w-px bg-border" />
          <Menu
            id="new-options"
            open={newMenu()}
            setOpen={newMenu.set}
            align="end"
            width={184}
            trigger={
              <View
                role="button"
                focusable
                accessible
                accessibilityLabel="更多新建选项"
                testID="new-options-button"
                class="size-8 items-center justify-center rounded-full hover:bg-accent"
              >
                <Icon name="down" size={14} />
              </View>
            }
            options={[
              ...(loopback(c.base()) ? [{ id: "local", label: "新建本机快速对话", disabled: blocked() }] : []),
              { id: "project", label: "选择项目和目录", disabled: blocked() },
              { id: "task", label: "项目快速任务", disabled: blocked() },
              { id: "discussion", label: "讨论组", disabled: blocked() },
              { id: "guest", label: "以访客身份加入讨论组" },
              { id: "refresh", label: "刷新会话", disabled: blocked() },
            ]}
            choose={(id) => {
              if (id === "task") task()
              else if (id === "local") {
                c.startLocalChat()
                props.close()
              } else if (id === "project") projects("folders")
              else if (id === "refresh") void c.refreshList()
              else {
                props.close()
                c.panel.set(id === "guest" ? "discussionGuest" : "discussions")
              }
            }}
          />
        </View>
        <View
          testID="quick-task"
          role="button"
          accessible
          focusable
          accessibilityLabel="快速任务"
          disabled={blocked()}
          class="h-9 flex-row items-center gap-2 rounded-lg px-3 hover:bg-accent focus:bg-accent disabled:opacity-50"
          onPress={task}
        >
          <Icon name="list" />
          <Text class="flex-1 text-sm text-foreground">快速任务</Text>
          <Icon name="next" size={14} />
        </View>
        <View class="h-9 flex-row items-center gap-2 rounded-lg px-2 hover:bg-accent">
          <Icon name="search" />
          <Input
            testID="search-sessions"
            accessibilityLabel={tr("search_sessions_feb95554")}
            value={query()}
            placeholder={tr("search_sessions_feb95554")}
            onChange={(e) => query.set(e.value)}
            class="h-8 min-w-0 flex-1 text-sm text-foreground"
          />
          <If when={!query()}>
            <View
              role="button"
              accessible
              accessibilityLabel="搜索会话和命令"
              focusable
              testID="open-palette"
              onPress={() => {
                props.close()
                c.palette.set(true)
              }}
              class="rounded-lg border border-border px-1.5 py-0.5 hover:bg-accent"
            >
              <Text class="text-xs text-muted-foreground">⌘ K</Text>
            </View>
          </If>
          <If when={Boolean(query())}>
            <IconButton
              id="clear-search"
              icon="close"
              label={tr("clear_search_b6f00afa")}
              onPress={() => {
                query.set("")
              }}
            />
          </If>
        </View>
      </View>
      <SessionList chat={c} query={query()} close={props.close} />

      <View class="h-[52px] flex-row items-center border-t border-border pr-3">
        <View
          testID="settings"
          role="button"
          accessible
          focusable
          accessibilityLabel={tr("system_settings_68ea5dd4")}
          onPress={() => {
            props.close()
            c.openPanel("settings")
          }}
          class="h-full flex-1 flex-row items-center gap-2 px-6 hover:bg-accent"
        >
          <Icon name="settings" color={token("foreground")} />
          <Text class="text-sm font-medium text-foreground">{tr("system_settings_68ea5dd4")}</Text>
        </View>
        <IconButton id="guide" label="首次对话引导" icon="help" onPress={() => guide.set(true)} />
      </View>
      <If when={!!quick()}>
        <QuickTaskDialog chat={c} project={quick()} close={() => quick.set("")} />
      </If>
      <If when={guide()}>
        <Modal
          title="首次对话引导"
          action={c.groups().length ? "新建会话" : c.base() ? "设置提供方" : "设置服务地址"}
          cancel={() => guide.set(false)}
          confirm={() => {
            guide.set(false)
            props.close()
            if (!c.base()) c.panel.set("connection")
            else if (!c.groups().length) c.panel.set("providers")
            else c.select("")
          }}
        >
          <Text class="text-sm font-medium text-foreground">1　连接 Bamboo</Text>
          <Text class="text-sm text-muted-foreground">{c.base() || "在系统设置里输入本机或 HTTPS 服务地址。"}</Text>
          <Text class="text-sm font-medium text-foreground">2　设置提供方与默认模型</Text>
          <Text class="text-sm text-muted-foreground">
            {c.groups().length ? "已读取模型列表，可以在输入框右下角切换模型。" : "在「提供方」中添加服务并选择模型。"}
          </Text>
          <Text class="text-sm font-medium text-foreground">3　开始对话</Text>
          <Text class="text-sm text-muted-foreground">
            新建会话，或从项目里选择工作目录。确认权限模式后，输入问题并发送。
          </Text>
        </Modal>
      </If>
    </View>
  )
}
