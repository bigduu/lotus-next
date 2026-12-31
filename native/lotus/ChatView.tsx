import { Button, IconButton, markdownText, type MarkdownSelection } from "../lotus-kit"
import { createTranscriptScroll, rowKey } from "./transcriptScroll"
import { createExcerpt, ExcerptAction } from "./ExcerptAction"
import { isPlainReply } from "./transcriptWindow"
import { SessionMigration } from "./SessionMigration"
import { BackgroundCommand } from "./BackgroundCommand"
import { commandNotice } from "./CommandObservation"
import { LinkedMarkdown } from "./LinkActions"
import { text as localized, localize as l } from "./preferences"
import type { PersonalActions } from "./PersonalAssistant"
import { SupervisorInbox } from "./SupervisorInbox"
import { SupervisorDelivery } from "./SupervisorDelivery"
import type { Delivery } from "./SupervisorPreviews"
import { MessageActions, ResumeTurn } from "./MessageActions"
import {
  Scroll,
  Text,
  View,
  type ViewRef,
  cleanup,
  effect,
  reduceMotion,
  signal,
  token,
} from "nsh"
import type { TranscriptRow } from "./messageProjection"
import type { Conversation } from "./conversation"
import { Attachments, Reasoning, ToolCard } from "./HistoryCards"
import type { Connection } from "./BambooSession"
import { ConversationActions } from "./ConversationActions"
import { createReplyReveal } from "./replyReveal"

type PickExcerpt = (event: MarkdownSelection) => void
function AssistantText(props: { chat: InteractiveConversation; content: string; live: boolean; id: string; notice: boolean; select: PickExcerpt }) {
  const visible = signal(props.live ? "" : props.content)
  const reveal = createReplyReveal(visible.set)
  effect(() => reveal.update(props.content, props.live && !reduceMotion()))
  cleanup(reveal.stop)
  return (
    <LinkedMarkdown
      chat={props.chat}
      allowImages
      id={"assistant-" + props.id}
      onSelectionChange={props.select}
      content={visible()}
      streaming={props.live}
      answers={!props.live && !props.notice && props.content === visible() ? props.chat : undefined}
    />
  )
}
function Row(props: { chat: InteractiveConversation; row: TranscriptRow; live: boolean; target: Connection; select: PickExcerpt }) {
  return (
    <If
      when={props.row.role === "user"}
      else={
        <View class="gap-2 pl-3.5">
          <Each
            of={props.row.reasoning || props.row.reasoningRef ? [props.row.reasoningRef || "inline"] : []}
            key={(key) => key}
          >
            {() => <Reasoning target={props.target} row={props.row} />}
          </Each>
          <If when={!!commandNotice(props.row)}>
            <BackgroundCommand chat={props.chat} row={props.row} />
          </If>
          <If when={!!props.row.content && !commandNotice(props.row)}>
            <AssistantText chat={props.chat} id={props.row.id} content={props.row.content} live={props.live}
              select={props.select} notice={!!props.row.runtimeNotice} />
          </If>
          <If when={!!props.row.images?.length}>
            <Attachments images={props.row.images!} />
          </If>
          <Each of={props.row.tools || []} key={(t) => t.id}>
            {(tool) => <ToolCard call={tool()} />}
          </Each>
          <If when={props.row.totalTokens !== undefined && !props.live}>
            <Text class="text-xs text-muted-foreground" testID={"tokens-" + props.row.id}>
              {localized("turn_token_count").replace(
                "{{count, number}}",
                props.row.totalTokens?.toLocaleString() ?? "",
              )}
            </Text>
          </If>
        </View>
      }
    >
      <View class="flex-row justify-end">
        <If when={!!props.row.content}>
          <MessageActions chat={props.chat} row={props.row} />
        </If>
        <View
          selectable
          onSelectionChange={props.select}
          class="self-end gap-2 rounded-2xl px-3.5 py-2.5"
          style={{ maxWidth: "85%", backgroundColor: token("user-message-background") }}
        >
          <If when={!!props.row.images?.length}>
            <Attachments images={props.row.images!} />
          </If>
          <If when={!!props.row.content}>
            <Text testID={"user-" + props.row.id} class="text-base" style={{ color: token("user-message-foreground") }}>
              {props.row.content}
            </Text>
          </If>
        </View>
      </View>
    </If>
  )
}
function timeLabel(iso?: string) {
  if (!iso) return ""
  const value = new Date(iso)
  if (!Number.isFinite(value.getTime())) return ""
  const age = Date.now() - value.getTime()
  if (age >= 0 && age < 60000) return localized("just_now_de6785d9")
  if (age >= 0 && age < 3600000)
    return localized(Math.floor(age / 60000) === 1 ? "minutes_ago_700ed992_one" : "minutes_ago_700ed992_other").replace(
      "{{v0}}",
      String(Math.floor(age / 60000)),
    )
  if (age >= 0 && age < 86400000)
    return localized(Math.floor(age / 3600000) === 1 ? "hours_ago_c8f8001b_one" : "hours_ago_c8f8001b_other").replace(
      "{{v0}}",
      String(Math.floor(age / 3600000)),
    )
  return value.toLocaleString()
}
export type InteractiveConversation = Conversation & {
  images?: {
    items: () => { id: string; name: string; base64: string; type: string; size: number }[]
    replace: (values: never[]) => void
    loading: () => boolean
  }
  prompt?: () => string
  skillIds?: () => string[]
  command?: { (): { id: number; text: string } | null; set: (v: null) => void }
  refreshCurrent?: () => void
  loadOlder?: () => Promise<void>
  features?: () => string[]
}
function MeasuredRow(props: {
  row: TranscriptRow
  chat: InteractiveConversation
  pane: ReturnType<typeof createTranscriptScroll>
  excerpt: ReturnType<typeof createExcerpt>
}) {
  const key = rowKey(props.row),
    c = props.chat
  const live = () => c.lines().terminal === null && c.lines().live.some((m) => m.id === props.row.id)
  const eligible = () => isPlainReply(props.row) && !live() && !commandNotice(props.row)
  const cell = eligible() ? props.pane.cell(key) : undefined
  const state = () => cell?.state() && eligible() ? cell.state() : null
  function select(event: MarkdownSelection) {
    const row = props.row, scope = c.sideTarget?.()
    props.excerpt.select(key, event, !scope || c.sideIntent() || live() || row.historyIndex === undefined
      ? undefined : text => {
        if (c.sideTarget() === scope) c.askInSide(row, text)
      })
  }
  let anchor: ViewRef | undefined
  cleanup(() => { if (anchor) props.pane.forget(key, anchor) })
  return (
    <View
      style={{ minHeight: state()?.height }}
      onFocusIn={cell?.pin}
      onTouchStartCapture={cell?.pin}
      ref={ref => {
        anchor = ref
        props.pane.register(key, ref)
      }}
      onLayout={({ bounds }) => props.pane.measure(key, { top: bounds.origin.y, height: bounds.size.height }, props.row)}
    >
      <If when={!state()?.hidden} else={
        <View class="absolute inset-0" role="text" accessible testID={"transcript-text-" + props.row.id}
          accessibilityLabel={markdownText(props.row.content, true)} />
      }>
        <Row
          chat={c}
          row={props.row}
          target={{ base: c.base(), session: c.selected() }}
          live={live()}
          select={select}
        />
      </If>
      <If when={props.row.role === "assistant" && !!props.row.content}>
        <MessageActions chat={c} row={props.row} />
      </If>
    </View>
  )
}
export function Transcript(props: { chat: InteractiveConversation; personal?: PersonalActions }) {
  const c = props.chat
  const pane = createTranscriptScroll(c)
  const excerpt = createExcerpt()
  const timeline = () => c.supervisor?.display(c.rows(), c.lines().window) ?? c.rows()
  return (
    <View class="min-h-0 flex-1">
      <Scroll
        ref={pane.bind}
        testID="transcript"
        class="min-h-0 flex-1"
        onLayout={({ bounds }) => pane.viewportLayout(bounds.size.height)}
        onScroll={e => { excerpt.close(); pane.onScroll(e) }}
        onScrollDragStart={pane.beginGesture}
        onScrollDragEnd={pane.endGesture}
        onMomentumStart={pane.beginGesture}
        onMomentumEnd={pane.endGesture}
        onScrollEnd={pane.endGesture}
        onWheel={(e) => {
          if (e.delta.y) pane.noteInput()
        }}
        onKeyDown={({ key }) => {
          if (["Home", "End", "PageUp", "PageDown", "ArrowUp", "ArrowDown"].includes(key)) pane.noteInput()
        }}
      >
        <View class="mx-auto w-full max-w-[864px] gap-4 px-4 pt-4 pb-5" onLayout={({ bounds }) => pane.contentLayout(bounds.size.height)}>
          <If
            when={!!c.lines().window?.before}
            else={
              <If when={c.truncated() && !c.lines().window}>
                <Text class="text-xs text-muted-foreground">
                  {l(
                    "当前显示服务返回的最近消息",
                    "Showing recent messages from the server",
                    "目前顯示伺服器傳回的近期訊息",
                    "サーバーから取得した最近のメッセージを表示中",
                    "Affichage des derniers messages du serveur",
                    "सर्वर के हाल के संदेश दिखाए जा रहे हैं",
                  )}
                </Text>
              </If>
            }
          >
            <View class="items-center">
              <Button
                id="load-earlier"
                label={pane.paging() ? localized("loading_earlier_messages") : localized("load_earlier_messages")}
                compact
                disabled={pane.paging()}
                onPress={() => void pane.older()}
              />
            </View>
          </If>
          <If when={c.loading() && !c.rows().length}>
            <Text class="text-sm text-muted-foreground">{localized("loading_4927a53b")}</Text>
          </If>
          <If when={Boolean(c.rows().length)}>
            <View class="items-center -mb-2">
              <Text class="text-xs text-muted-foreground">{timeLabel(c.rows()[0]?.created_at)}</Text>
            </View>
          </If>
          <Each of={timeline()} key={row => JSON.stringify("role" in row
            ? [c.base(), c.selected(), rowKey(row)] : [c.base(), c.selected(), "delivery", row.id])}>
            {row => {
              if (!("role" in row())) return <SupervisorDelivery row={row() as Delivery} />
              return <MeasuredRow row={row() as TranscriptRow} chat={c} pane={pane} excerpt={excerpt} />
            }}
          </Each>
          <If when={c.running() && !c.lines().live.some((m) => Boolean(m.content))}>
            <Text class="text-sm text-muted-foreground">
              {l("正在生成…", "Generating…", "正在產生…", "生成中…", "Génération en cours…", "जवाब तैयार हो रहा है…")}
            </Text>
          </If>
          <If when={c.selected() === "bamboo-default-supervisor"}>
            <SupervisorInbox chat={c} personal={props.personal} />
          </If>
          <ResumeTurn chat={c} />
          <Each
            of={
              c.base() && c.selected() && c.info() && !c.info()?.localText
                ? [JSON.stringify([c.base(), c.selected(), (c.info() as { birth?: string })?.birth])]
                : []
            }
            key={(key) => key}
          >
            {() => (
              <>
                <If
                  when={
                    c.info()?.compatibility === "legacy_compatible" ||
                    (!!c.info()?.compatibility && c.info()?.executionAllowed === false)
                  }
                >
                  <SessionMigration chat={c} />
                </If>
                <ConversationActions chat={c} />
              </>
            )}
          </Each>
        </View>
      </Scroll>
      <ExcerptAction id="side-ask-selected" label={localized("side_chat_ask_selection")} selection={excerpt} />
      <If when={!pane.following() && !!c.rows().length}>
        <View class="absolute bottom-3 right-4">
          <IconButton
            id="transcript-latest"
            label={localized("scroll_to_bottom_2b05ff67")}
            icon="down"
            primary
            onPress={pane.latest}
          />
        </View>
      </If>
    </View>
  )
}
