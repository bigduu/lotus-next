import { nativeText } from "./locales/native"
import { startUpdates, type DesktopUpdates } from "./DesktopUpdates"
import { UpdateNotice } from "./UpdateCard"
import { installRenderers } from "./MediaRenderer"
import { EngineNotice, managed, startDesktop } from "./DesktopEngine"
import { ResizeHandle, Button, Icon, IconButton, SelectField, SideSheet } from "../lotus-kit"
import { text as tr, localize as l } from "./preferences"
import { Text, View, mount, signal, windowSize, effect, token, type ViewRef } from "nsh"
import { PersonalTitle, createPersonalAssistant, type PersonalActions } from "./PersonalAssistant"
import { Commands } from "./CommandPalette"
import { createManagerGoals, type ManagerGoals } from "./ProjectGoalController"
import { ProjectGoalPanel } from "./ProjectGoalPanel"
import { Projects } from "./Projects"
import { GuestDiscussion } from "./GuestDiscussion"
import { Discussions } from "./Discussions"
import { Settings } from "./Settings"
import { createConversation, type Conversation } from "./conversation"
import { Transcript } from "./ChatView"
import { Composer } from "./Composer"
import { EnvironmentMenu } from "./DraftContext"
import { WorkspaceHeader } from "./WorkspaceHeader"
import { FollowupPage } from "./followups/Page"
import { LedgerPage, LedgerReminder } from "./ledger/Page"
import { Navigation } from "./Navigation"
import { SidePanel } from "./SidePanel"
import { installTheme } from "../lotus-theme"

import { panelPreferences, clampWidth } from "./WorkbenchLayout"
import { SetupNotices } from "./SetupNotices"
import { HandoffScreen } from "./HandoffScreen"
import { DesktopExitDialog } from "./DesktopExitDialog"
function App() {
  installRenderers()
  const c = createConversation(false, !managed())
  const service = startDesktop(c)
  // The connection outlives Chat while an editor or settings page is open.
  const personal = createPersonalAssistant(c)
  const { ledger, followups } = personal
  const preferences = panelPreferences(),
    split = signal(false)
  const secondary = createConversation(c)
  const updates = startUpdates(service, c, secondary)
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
  const workspace = () => (
    <If
      when={c.panel() === "projects" || ledger.opened() || followups.opened()}
      else={
        <If
          when={c.panel() === "discussions" || c.panel() === "discussionGuest"}
          else={
            <If
              when={c.panel() === "settings" || c.panel() === "connection" || c.panel() === "providers"}
              else={
                <Chat
                  chat={c}
                  personal={personal}
                  secondary={secondary}
                  split={split}
                  preferences={preferences}
                  service={service}
                  updates={updates}
                />
              }
            >
              <Each of={[c.panel() ?? ""]} key={entry => entry}>
                {entry => (
                  <Settings
                    desktop={service}
                    updates={updates}
                    secondary={secondary}
                    chat={c}
                    initial={entry() === "connection" ? "system" : entry() === "providers" ? "providers" : "general"}
                  />
                )}
              </Each>
            </If>
          }
        >
          <If when={c.panel() === "discussionGuest"} else={<Discussions chat={c} />}>
            <GuestDiscussion close={() => c.panel.set(null)} />
          </If>
        </If>
      }
    >
      <If when={ledger.opened()}><LedgerPage ledger={ledger} /></If>
      <If when={followups.opened()}><FollowupPage state={followups} /></If>
      <If when={c.panel() === "projects"}><Projects chat={c} /></If>
    </If>
  )
  return (
    <>
      <If when={!!service.handoff.page()} else={workspace()}>
        <HandoffScreen flow={service.handoff} />
      </If>
      <DesktopExitDialog review={c.quitReview} />
    </>
  )
}
function SecondPane(p: { primary: Conversation; chat: Conversation; goals: ManagerGoals; close: () => void }) {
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
            label={l("分屏对话", "Split chat", "分割對話", "分割チャット", "Discussion en écran partagé", "विभाजित चैट")}
            searchable
            value={c.selected() || "_draft"}
            options={[
              { value: "_draft", label: tr("discussion_new_session") },
              ...c.list().map((s) => ({
                value: s.id,
                label:
                  s.title ||
                  l(
                    "未命名会话",
                    "Untitled session",
                    "未命名工作階段",
                    "無題のセッション",
                    "Session sans titre",
                    "बिना नाम का सत्र",
                  ),
                disabled: s.id === p.primary.selected(),
              })),
            ]}
            onChange={(v) => c.select(v === "_draft" ? "" : v)}
            disabled={c.connecting() || c.busy()}
          />
        </View>
        <IconButton
          id="split-more"
          label={tr("supervisor_sessions_more")}
          icon="list"
          disabled={!c.base() || c.list().length >= c.total()}
          onPress={() => void c.refreshList(true)}
        />
        <IconButton
          id="second-inspector"
          label={l(
            "打开分屏工作台",
            "Open split workbench",
            "開啟分割工作台",
            "分割ワークベンチを開く",
            "Ouvrir le panneau partagé",
            "विभाजित कार्यस्थान खोलें",
          )}
          disabled={c.localText() || !c.selected() || c.selected() === p.primary.selected()}
          icon="right"
          onPress={() => c.inspect()}
        />
        <IconButton
          id="close-split"
          label={l(
            "收起分屏",
            "Close split view",
            "收合分割畫面",
            "分割表示を閉じる",
            "Fermer l’écran partagé",
            "विभाजित दृश्य बंद करें",
          )}
          icon="close"
          onPress={p.close}
        />
      </View>
      <If
        when={!c.base()}
        else={
          <If
            when={!c.selected() || c.selected() !== p.primary.selected()}
            else={
              <View class="flex-1 items-center justify-center">
                <Text class="text-sm text-muted-foreground">
                  {l(
                    "请从上方选择另一个会话",
                    "Choose another session above",
                    "請從上方選擇另一個工作階段。",
                    "上で別のセッションを選択してください。",
                    "Sélectionnez une autre session ci-dessus.",
                    "ऊपर दूसरा सत्र चुनें।",
                  )}
                </Text>
              </View>
            }
          >
            <If
              when={!!c.selected()}
              else={
                <View class="flex-1 items-center justify-center">
                  <Text class="text-xl font-semibold text-foreground">{tr("discussion_new_session")}</Text>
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
        <Text class="p-4 text-sm text-muted-foreground">
          {c.connecting()
            ? l("正在连接…", "Connecting…", "正在連線…", "接続中…", "Connexion…", "कनेक्ट हो रहा है…")
            : c.notice()}
        </Text>
      </If>
      <If when={c.panel() === "session" && !!c.selected() && c.selected() !== p.primary.selected()}>
        <View class="absolute inset-0 bg-background">
          <SidePanel chat={c} goals={p.goals} width={width()} />
        </View>
      </If>
    </View>
  )
}
function Chat(props: {
  chat: Conversation
  personal: PersonalActions
  secondary: Conversation
  split: ReturnType<typeof signal<boolean>>
  service: ReturnType<typeof startDesktop>
  updates?: DesktopUpdates
  preferences: ReturnType<typeof panelPreferences>
}) {
  const c = props.chat,
    personal = props.personal,
    goals = createManagerGoals(c),
    nav = signal(false),
    introHeight = signal(0),
    prefs = props.preferences,
    collapsed = prefs.collapsed
  // Width changes may hide a pane, but must never dispose its open editor or pending write.
  const secondGoals = createManagerGoals(props.secondary, () => !!props.split() &&
    props.secondary.base() === c.base() && props.secondary.selected() !== c.selected())
  const split = () => !!props.split() && windowSize().width >= 900 && c.panel() !== "session"
  const welcome = () =>
    !!c.base() && !c.selected() && !c.localText() && !split() && c.panel() !== "session" && windowSize().height >= 580
  // Allow a two-line localized title, then the welcome padding and the optional brand mark.
  const promptHeight = () => 76 + (welcome() ? 28 : 0)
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
  const expanded = () => c.dock.state().expanded
  const leftMax = () => Math.min(560, windowSize().width - (split() ? 880 : 480))
  const left = () => clampWidth(prefs.left(), 208, leftMax())
  const available = () => windowSize().width - (docked() ? left() + 4 : 0)
  const canDock = () => available() >= 800 && !expanded()
  const preferred = () =>
    c.inspectorTab() === "work"
      ? Math.min(820, Math.round(windowSize().width / 2))
      : c.inspectorTab() === "details"
        ? 402
        : 474
  const rightMax = () => (canDock() ? available() - 412 : windowSize().width)
  const paneWidth = () => (expanded() ? windowSize().width : clampWidth(prefs.right() || preferred(), 340, rightMax()))
  let launcher: ViewRef | undefined
  const closeNav = () => nav.set(false)
  const focusLauncher = () => requestAnimationFrame(() => {
    if (!docked() && !nav()) launcher?.focus()
  })
  const dismiss = () => {
    closeNav()
    focusLauncher()
  }
  effect(() => { if (canDockNav()) closeNav() })
  const toggle = () => {
    if (canDockNav()) {
      collapsed.set(!collapsed())
      if (collapsed()) focusLauncher()
      prefs.commit()
    } else {
      c.panel.set(null)
      nav.set(!nav())
    }
  }
  return (
    <View class="relative flex-1 flex-row bg-background">
      <If when={docked()}>
        <Navigation chat={c} ledger={personal.ledger} followups={personal.followups} close={closeNav} collapse={toggle} width={left()} />
        <ResizeHandle
          id="nav-resize"
          label={l(
            "调整会话栏宽度",
            "Resize sidebar",
            "調整工作階段欄寬度",
            "サイドバーの幅を調整",
            "Redimensionner la barre latérale",
            "साइडबार की चौड़ाई बदलें",
          )}
          width={left()}
          edge="right"
          initial={289}
          onResize={(v) => prefs.left.set(clampWidth(v, 208, leftMax()))}
          onCommit={prefs.commit}
        />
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
            <IconButton
              id="toggle-nav"
              focusRef={ref => { launcher = ref }}
              label={l(
                "打开侧栏",
                "Open sidebar",
                "開啟側欄",
                "サイドバーを開く",
                "Ouvrir la barre latérale",
                "साइडबार खोलें",
              )}
              icon="panel"
              onPress={toggle}
            />
          </If>
          <If when={!!personal.identity()} else={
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
                (c.localText()
                  ? l(
                      "新建本机快速对话",
                      "New local quick chat",
                      "新增本機快速對話",
                      "ローカルのクイックチャットを開始",
                      "Nouvelle discussion rapide locale",
                      "नई स्थानीय त्वरित चैट",
                    )
                  : tr("new_session_c57c30bc"))}
            </Text>
          }>
            <PersonalTitle state={personal} split={split()} />
          </If>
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
            <IconButton id="actors" label={tr("org_child")} icon="cpu" onPress={() => c.inspect("actors")} />
          </If>
          <Commands chat={c} goals={goals} secondaryGoals={secondGoals} reports={personal.reports} split={split()} toggleSplit={toggleSplit} />
          <IconButton
            id="inspector"
            disabled={c.localText()}
            label={tr("inspector_fc48a7f2")}
            icon="right"
            onPress={() => (c.panel() === "session" ? c.dock.close() : c.openPanel("session"))}
          />
        </View>
        <EngineNotice chat={c} service={props.service} />
        <If when={!!props.updates}>
          <UpdateNotice updates={props.updates!} review={() => c.openPanel("settings")} />
        </If>
        <SetupNotices chat={c} />
        <LedgerReminder ledger={personal.ledger} />
        <If
          when={Boolean(c.selected())}
          else={
            <View
              class={welcome() ? "min-h-0 flex-1 justify-end px-4" : "min-h-0 flex-1 justify-center px-4"}
              onLayout={event => introHeight.set(event.bounds.size.height)}
            >
              {/* Measure the space left by the editor, including translated notices and attachment choices. */}
              <If when={!c.base() || introHeight() >= promptHeight()}>
                <View class={welcome() ? "items-center gap-3 pb-7" : "items-center gap-4"}>
                  <If when={welcome() && !c.images.items().length && !c.contextOpen() && introHeight() >= promptHeight() + 52}>
                    <Icon name="brand" size={40} color={token("foreground")} />
                  </If>
                  <Text
                    testID="new-chat-prompt"
                    class={
                      welcome() ? "text-[26px] font-semibold text-foreground" : "text-2xl font-semibold text-foreground"
                    }
                  >
                    {welcome()
                      ? tr("start_a_new_task_625aa91a")
                      : c.base()
                        ? l(
                            "有什么可以帮你？",
                            "How can I help?",
                            "有什麼可以幫你？",
                            "何をお手伝いしましょうか？",
                            "Comment puis-je vous aider ?",
                            "मैं आपकी क्या मदद कर सकता हूँ?",
                          )
                        : nativeText("connectBamboo")}
                  </Text>
                  <If when={!c.base()}>
                    <Button
                      variant="primary"
                      id="open-connection"
                      label={nativeText("setAddress")}
                      onPress={() => c.panel.set("connection")}
                    />
                  </If>
                </View>
              </If>
            </View>
          }
        >
          <Transcript chat={c} personal={personal} />
        </If>
        <If when={Boolean(c.notice() || c.streamNotice() || c.info()?.waiting)}>
          <Text testID="chat-notice" class="px-5 text-sm text-muted-foreground">
            {c.notice() ||
              c.streamNotice() ||
              l(
                "会话等待处理交互请求",
                "This session needs your input",
                "工作階段正在等待你的回應",
                "セッションが入力を待っています",
                "Cette session attend votre réponse",
                "सत्र को आपकी प्रतिक्रिया चाहिए",
              )}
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
        <SecondPane primary={c} chat={props.secondary} goals={secondGoals} close={() => props.split.set(false)} />
      </If>
      <If when={c.panel() === "session" && canDock()}>
        <ResizeHandle
          id="tools-resize"
          label={l(
            "调整工作台宽度",
            "Resize workbench",
            "調整工作台寬度",
            "ワークベンチの幅を調整",
            "Redimensionner le panneau",
            "कार्यस्थान की चौड़ाई बदलें",
          )}
          width={paneWidth()}
          edge="left"
          initial={preferred()}
          onResize={(v) => prefs.right.set(clampWidth(v, 340, rightMax()))}
          onCommit={prefs.commit}
        />
      </If>
      <If when={c.panel() === "session"}>
        {/* Keep the active editor and pending requests mounted while the panel moves. */}
        <View class={canDock() ? "shrink-0 flex-row" : "absolute inset-0 flex-row justify-end"}>
          <If when={!canDock()}>
            <View
              testID="panel-backdrop"
              accessibilityLabel={l(
                "关闭侧栏",
                "Close panel",
                "關閉側欄",
                "パネルを閉じる",
                "Fermer le panneau",
                "पैनल बंद करें",
              )}
              role="button"
              onPress={c.dock.close}
              class="absolute inset-0 bg-black/25"
            />
          </If>
          <SidePanel chat={c} goals={goals} width={paneWidth()} floating={!canDock()} />
        </View>
      </If>
      <If when={!canDockNav() && nav()}>
        <SideSheet title={l("会话侧栏", "Session sidebar", "工作階段側欄", "セッションサイドバー",
          "Liste des sessions", "सत्र साइडबार")} width={Math.min(289, windowSize().width)} dismiss={dismiss}>
          <Navigation chat={c} ledger={personal.ledger} followups={personal.followups} close={closeNav}
            width={Math.min(289, windowSize().width)} collapse={dismiss} />
        </SideSheet>
      </If>
      <If when={secondGoals.opened() && !!secondGoals.entry()}>
        <ProjectGoalPanel scope={secondGoals.entry()!} close={secondGoals.close} />
      </If>
    </View>
  )
}

installTheme()
mount(App)
