import { text as tr } from "./preferences"
import { Text, View, mount, signal, windowSize } from "nsh"
import { Settings } from "./Settings"
import { createConversation, type Conversation } from "./conversation"
import { Transcript } from "./ChatView"
import { Composer } from "./Composer"
import { IconButton } from "./Icons"
import { Navigation } from "./Navigation"
import { SidePanel } from "./SidePanel"
import { Button } from "./ui"
import { installTheme } from "./theme"

function App() {
  const c = createConversation()
  const collapsed = signal(false)
  return (
    <If when={c.panel() === "settings" || c.panel() === "connection"} else={<Chat chat={c} collapsed={collapsed} />}>
      <Settings chat={c} initial={c.panel() === "connection" ? "system" : "general"} />
    </If>
  )
}
function Chat(props: { chat: Conversation; collapsed: ReturnType<typeof signal<boolean>> }) {
  const c = props.chat,
    nav = signal(false),
    collapsed = props.collapsed
  const desktop = () => windowSize().width >= 768
  const docked = () => desktop() && !collapsed()
  const canDock = () => windowSize().width - (docked() ? 289 : 0) >= 800
  const paneWidth = () => Math.min(474, windowSize().width)
  const closeNav = () => nav.set(false)
  const toggle = () => {
    if (desktop()) collapsed.set(!collapsed())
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
        <View class="h-14 flex-row items-center gap-2 border-b border-border pl-5 pr-4">
          <If when={!docked()}>
            <IconButton id="toggle-nav" label="打开侧栏" icon="panel" onPress={toggle} />
          </If>
          <Text testID="chat-title" class="min-w-0 flex-1 truncate text-base font-semibold text-foreground">
            {c.info()?.title || c.list().find((s) => s.id === c.selected())?.title || tr("new_session_c57c30bc")}
          </Text>
          <If when={desktop()}>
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
          <IconButton
            id="show-settings"
            label={tr("system_settings_68ea5dd4")}
            icon="settings"
            onPress={() => c.openPanel("settings")}
          />
          <IconButton
            id="inspector"
            label={tr("inspector_fc48a7f2")}
            icon="right"
            onPress={() => c.openPanel("session")}
          />
        </View>
        <If
          when={Boolean(c.selected())}
          else={
            <View class="flex-1 items-center justify-center gap-4 px-4">
              <Text class="text-2xl font-semibold text-foreground">
                {c.base() ? "有什么可以帮你？" : "连接 Bamboo"}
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
        <Composer chat={c} />
      </View>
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
      <If when={!desktop() && nav()}>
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
