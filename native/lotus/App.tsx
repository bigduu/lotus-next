import { text as tr } from "./preferences"
import { Text, View, mount, signal, windowSize, effect, token } from "nsh"
import { Commands } from "./CommandPalette"
import { Projects } from "./Projects"
import { GuestDiscussion } from "./GuestDiscussion"
import { Discussions } from "./Discussions"
import { SelectField } from "./SelectField"
import { Settings } from "./Settings"
import { createConversation, type Conversation } from "./conversation"
import { Transcript } from "./ChatView"
import { Composer } from "./Composer"
import { Icon, IconButton } from "./Icons"
import { EnvironmentMenu } from "./DraftContext"
import { WorkspaceHeader } from "./WorkspaceHeader"
import { Navigation } from "./Navigation"
import { SidePanel } from "./SidePanel"
import { Button } from "./ui"
import { installTheme } from "./theme"

function App() {
  const c = createConversation()
  const collapsed = signal(false),
    split = signal(false)
  const secondary = createConversation(true)
  c.mirror(secondary)
  c.shareList(secondary)
  secondary.shareList(c)
  effect(() => {
    if (!c.base()) split.set(false)
    if (secondary.base() && secondary.base() !== c.base() && !secondary.busy() && !secondary.connecting()) {
      split.set(false)
      secondary.disconnect()
    }
  })
  return (
    <If
      when={c.panel() === "projects"}
      else={
        <If
          when={c.panel() === "discussions" || c.panel() === "discussionGuest"}
          else={
            <If
              when={c.panel() === "settings" || c.panel() === "connection" || c.panel() === "providers"}
              else={<Chat chat={c} secondary={secondary} split={split} collapsed={collapsed} />}
            >
              <Settings
                secondary={secondary}
                chat={c}
                initial={c.panel() === "connection" ? "system" : c.panel() === "providers" ? "providers" : "general"}
              />
            </If>
          }
        >
          <If when={c.panel() === "discussionGuest"} else={<Discussions chat={c} />}>
            <GuestDiscussion close={() => c.panel.set(null)} />
          </If>
        </If>
      }
    >
      <Projects chat={c} />
    </If>
  )
}
function SecondPane(p: { primary: Conversation; chat: Conversation; close: () => void }) {
  const c = p.chat,
    width = signal(412)
  return (
    <View
      onLayout={(e) => width.set(e.bounds.size.width)}
      testID="second-pane"
      class="relative min-w-0 flex-1 border-l border-border bg-background"
    >
      <View class="h-14 flex-row items-center gap-3 border-b border-border px-4">
        <View class="min-w-0 flex-1">
          <SelectField
            id="second-session"
            label="分屏对话"
            searchable
            value={c.selected() || "_draft"}
            options={[
              { value: "_draft", label: "新建会话" },
              ...c
                .list()
                .map((s) => ({ value: s.id, label: s.title || "未命名会话", disabled: s.id === p.primary.selected() })),
            ]}
            onChange={(v) => c.select(v === "_draft" ? "" : v)}
            disabled={c.connecting() || c.busy()}
          />
        </View>
        <IconButton
          id="split-more"
          label="加载更多会话"
          icon="list"
          disabled={!c.base() || c.list().length >= c.total()}
          onPress={() => void c.refreshList(true)}
        />
        <IconButton
          id="second-inspector"
          label="打开分屏工作台"
          disabled={c.localText() || !c.selected() || c.selected() === p.primary.selected()}
          icon="right"
          onPress={() => c.inspect()}
        />
        <IconButton id="close-split" label="收起分屏" icon="close" onPress={p.close} />
      </View>
      <If
        when={!c.base()}
        else={
          <If
            when={!c.selected() || c.selected() !== p.primary.selected()}
            else={
              <View class="flex-1 items-center justify-center">
                <Text class="text-sm text-muted-foreground">请从上方选择另一个会话</Text>
              </View>
            }
          >
            <If
              when={!!c.selected()}
              else={
                <View class="flex-1 items-center justify-center">
                  <Text class="text-xl font-semibold text-foreground">新建会话</Text>
                </View>
              }
            >
              <Transcript chat={c} />
            </If>
            <If when={!!(c.notice() || c.streamNotice())}>
              <Text class="px-4 text-sm text-muted-foreground">{c.notice() || c.streamNotice()}</Text>
            </If>
            <Composer chat={c} secondary />
          </If>
        }
      >
        <Text class="p-4 text-sm text-muted-foreground">{c.connecting() ? "正在连接…" : c.notice()}</Text>
      </If>
      <If when={c.panel() === "session" && !!c.selected() && c.selected() !== p.primary.selected()}>
        <View class="absolute inset-0 bg-background">
          <SidePanel chat={c} width={width()} />
        </View>
      </If>
    </View>
  )
}
function Chat(props: {
  chat: Conversation
  secondary: Conversation
  split: ReturnType<typeof signal<boolean>>
  collapsed: ReturnType<typeof signal<boolean>>
}) {
  const c = props.chat,
    nav = signal(false),
    collapsed = props.collapsed
  const split = () => !!props.split() && windowSize().width >= 900 && c.panel() !== "session"
  const welcome = () =>
    !!c.base() && !c.selected() && !c.localText() && !split() && c.panel() !== "session" && windowSize().height >= 580
  const toggleSplit = () => {
    if (!split()) {
      c.panel.set(null)
      if (!props.secondary.base() && !props.secondary.connecting()) {
        const first = c.list().find((s) => s.id !== c.selected() && s.id !== "bamboo-default-supervisor")?.id ?? ""
        void props.secondary.connect(c.base(), first)
      }
      props.split.set(true)
    } else props.split.set(false)
  }
  const desktop = () => windowSize().width >= 768
  const canDockNav = () => desktop() && (!split() || windowSize().width >= 1280)
  const docked = () => canDockNav() && !collapsed()
  const canDock = () => windowSize().width - (docked() ? 289 : 0) >= 800
  const paneWidth = () => Math.min(c.inspectorTab() === "details" ? 402 : 474, windowSize().width)
  const closeNav = () => nav.set(false)
  const toggle = () => {
    if (canDockNav()) collapsed.set(!collapsed())
    else {
      c.panel.set(null)
      nav.set(!nav())
    }
  }
  return (
    <View class="relative flex-1 flex-row bg-background">
      <If when={docked()}>
        <Navigation chat={c} close={closeNav} collapse={toggle} />
      </If>
      <View testID="main" class="min-w-0 flex-1">
        <View
          class={
            welcome()
              ? "h-14 flex-row items-center gap-2 pl-5 pr-4"
              : "h-14 flex-row items-center gap-2 border-b border-border pl-5 pr-4"
          }
        >
          <If when={!docked()}>
            <IconButton id="toggle-nav" label="打开侧栏" icon="panel" onPress={toggle} />
          </If>
          <Text
            testID="chat-title"
            class={
              welcome()
                ? "min-w-0 flex-1 truncate text-sm font-medium text-muted-foreground"
                : "min-w-0 flex-1 truncate text-base font-semibold text-foreground"
            }
          >
            {c.info()?.title ||
              c.list().find((s) => s.id === c.selected())?.title ||
              (c.localText() ? "新建本机快速对话" : tr("new_session_c57c30bc"))}
          </Text>
          <If when={!welcome() && desktop() && !!c.base() && !c.localText() && c.panel() !== "session" && !split()}>
            <WorkspaceHeader chat={c} />
          </If>
          <If when={desktop() && !split()}>
            <IconButton
              id="focus"
              label={tr("conversation_focus")}
              icon="focus"
              onPress={() => {
                c.panel.set(null)
                toggle()
              }}
            />
          </If>
          <If
            when={docked() && !!c.selected() && !!c.base() && !c.localText()}
            else={
              <IconButton
                id="show-settings"
                label={tr("system_settings_68ea5dd4")}
                icon="settings"
                onPress={() => c.openPanel("settings")}
              />
            }
          >
            <EnvironmentMenu chat={c} />
          </If>
          <If when={desktop() && !!c.selected() && !c.localText() && c.panel() !== "session" && !split()}>
            <IconButton id="actors" label="子代理" icon="cpu" onPress={() => c.inspect("actors")} />
          </If>
          <Commands chat={c} split={split()} toggleSplit={toggleSplit} />
          <IconButton
            id="inspector"
            disabled={c.localText()}
            label={tr("inspector_fc48a7f2")}
            icon="right"
            onPress={() => c.openPanel("session")}
          />
        </View>
        <If
          when={Boolean(c.selected())}
          else={
            <View
              class={
                welcome()
                  ? "min-h-0 flex-1 items-center justify-end gap-3 px-4 pb-7"
                  : "flex-1 items-center justify-center gap-4 px-4"
              }
            >
              <If when={welcome() && !c.images.items().length && !c.contextOpen() && windowSize().height >= 680}>
                <Icon name="brand" size={40} color={token("foreground")} />
              </If>
              <Text
                class={
                  welcome() ? "text-[26px] font-semibold text-foreground" : "text-2xl font-semibold text-foreground"
                }
              >
                {welcome() ? "今天想做什么？" : c.base() ? "有什么可以帮你？" : "连接 Bamboo"}
              </Text>
              <If when={!c.base()}>
                <Button
                  variant="primary"
                  id="open-connection"
                  label="设置服务地址"
                  onPress={() => c.panel.set("connection")}
                />
              </If>
            </View>
          }
        >
          <Transcript chat={c} />
        </If>
        <If when={Boolean(c.notice() || c.streamNotice() || c.info()?.waiting)}>
          <Text testID="chat-notice" class="px-5 text-sm text-muted-foreground">
            {c.notice() || c.streamNotice() || "会话等待处理交互请求"}
          </Text>
        </If>
        <If when={welcome()}>
          <View class="mx-auto w-full max-w-[664px] flex-row items-center px-4">
            <WorkspaceHeader chat={c} welcome />
          </View>
        </If>
        <Composer chat={c} compact={split() || c.panel() === "session"} welcome={welcome()} />
        <If when={welcome()}>
          <View class={windowSize().height >= 740 ? "min-h-0 flex-1 pt-[48px]" : "min-h-0 flex-1"} />
        </If>
      </View>
      <If when={split()}>
        <SecondPane primary={c} chat={props.secondary} close={() => props.split.set(false)} />
      </If>
      <If when={c.panel() === "session" && canDock()}>
        <SidePanel chat={c} width={paneWidth()} />
      </If>
      <If when={c.panel() === "session" && !canDock()}>
        <View class="absolute inset-0 flex-row justify-end">
          <View
            testID="panel-backdrop"
            accessibilityLabel="关闭侧栏"
            role="button"
            onPress={() => c.panel.set(null)}
            class="absolute inset-0 bg-black/25"
          />
          <SidePanel chat={c} width={paneWidth()} />
        </View>
      </If>
      <If when={!canDockNav() && nav()}>
        <View class="absolute inset-0 flex-row">
          <View role="button" accessibilityLabel="关闭会话栏" onPress={closeNav} class="absolute inset-0 bg-black/25" />
          <Navigation chat={c} close={closeNav} collapse={closeNav} />
        </View>
      </If>
    </View>
  )
}

installTheme()
mount(App)
