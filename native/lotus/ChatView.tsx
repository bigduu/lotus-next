import { Button } from "../lotus-kit"
import { SessionMigration } from "./SessionMigration"
import { BackgroundCommand } from "./BackgroundCommand"
import { commandNotice } from "./CommandObservation"
import { LinkedMarkdown } from "./LinkActions"
import { text as localized, localize as l } from "./preferences"
import { SupervisorInbox } from "./SupervisorInbox"
import { MessageActions, ResumeTurn } from "./MessageActions"
import {
  Scroll,
  Text,
  View,
  cleanup,
  effect,
  reduceMotion,
  signal,
  token,
  untracked,
  type ScrollRef,
  type ViewRef,
} from "nsh"
import type { TranscriptRow } from "./messageProjection"
import type { Conversation } from "./conversation"
import { Attachments, Reasoning, ToolCard } from "./HistoryCards"
import type { Connection } from "./BambooSession"
import { ConversationActions } from "./ConversationActions"

const segmenter =
  typeof Intl !== "undefined" && typeof Intl.Segmenter === "function"
    ? new Intl.Segmenter(undefined, { granularity: "grapheme" })
    : null
// In runtimes without a segmenter, split only between unambiguous ASCII or Han characters.
// Other scripts, combining marks, emoji and joined sequences travel together.
const ordinary = /^[\x20-\x7e\u3400-\u9fff]$/u
export function nextPrefix(source: string, start: number): number {
  const remaining = source.length - start
  if (remaining < 2) return source.length
  const wanted = Math.max(1, Math.ceil(remaining / 7)),
    tail = source.slice(start)
  if (segmenter) {
    for (const part of segmenter.segment(tail)) {
      const end = part.index + part.segment.length
      if (end >= wanted) return start + end
    }
  } else {
    for (let i = wanted; i < tail.length; i++) {
      if (ordinary.test(tail[i - 1]) && ordinary.test(tail[i])) return start + i
    }
  }
  return source.length
}

function AssistantText(props: { chat: InteractiveConversation; content: string; live: boolean; id: string }) {
  const visible = signal(props.live ? "" : props.content)
  let target = "",
    frame: number | undefined,
    last = 0
  function cancel() {
    if (frame !== undefined) cancelAnimationFrame(frame)
    frame = undefined
  }
  function tick(now: number) {
    frame = undefined
    const current = visible()
    if (current === target) return
    if (now - last >= 25 || !current.length) {
      last = now
      visible.set(target.slice(0, nextPrefix(target, current.length)))
    }
    if (visible() !== target) frame = requestAnimationFrame(tick)
  }
  effect(() => {
    const text = props.content,
      animate = props.live && !reduceMotion()
    untracked(() => {
      target = text
      if (!animate || !target.startsWith(visible())) {
        cancel()
        visible.set(text)
        return
      }
      if (!visible() && target) visible.set(target.slice(0, nextPrefix(target, 0)))
      if (visible() !== target && frame === undefined) frame = requestAnimationFrame(tick)
    })
  })
  cleanup(cancel)
  return (
    <LinkedMarkdown
      chat={props.chat}
      allowImages
      id={"assistant-" + props.id}
      content={visible()}
      streaming={props.live}
    />
  )
}
function Row(props: { chat: InteractiveConversation; row: TranscriptRow; live: boolean; target: Connection }) {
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
            <AssistantText chat={props.chat} id={props.row.id} content={props.row.content} live={props.live} />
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
function rowKey(row: TranscriptRow) {
  return JSON.stringify([row.historyIndex ?? "live", row.id])
}
type RowBounds = { top: number; height: number }
type ReadingPosition = { row: string; offset: number; lifetime?: string; start: number }
const positions = new WeakMap<Conversation, Map<string, ReadingPosition>>()
function MeasuredRow(props: {
  row: TranscriptRow
  chat: InteractiveConversation
  anchors: Map<string, ViewRef>
  bounds: Map<string, RowBounds>
}) {
  const key = rowKey(props.row),
    c = props.chat
  cleanup(() => {
    props.anchors.delete(key)
    props.bounds.delete(key)
  })
  return (
    <View
      ref={(ref) => props.anchors.set(key, ref)}
      onLayout={({ bounds }) => props.bounds.set(key, { top: bounds.origin.y, height: bounds.size.height })}
    >
      <Row
        chat={c}
        row={props.row}
        target={{ base: c.base(), session: c.selected() }}
        live={c.lines().terminal === null && c.lines().live.some((m) => m.id === props.row.id)}
      />
      <If when={props.row.role === "assistant" && !!props.row.content}>
        <MessageActions chat={c} row={props.row} />
      </If>
    </View>
  )
}
export function Transcript(props: { chat: InteractiveConversation }) {
  const c = props.chat
  let scroll: ScrollRef | undefined,
    follow = true,
    lastOffset = 0,
    scheduled: number | undefined
  const anchors = new Map<string, ViewRef>()
  const bounds = new Map<string, RowBounds>()
  const saved = positions.get(c) ?? new Map<string, ReadingPosition>()
  positions.set(c, saved)
  const session = () => JSON.stringify([c.base(), c.selected()])
  const lifetime = () => c.info()?.birth ?? c.info()?.created
  let pending: ReadingPosition | undefined
  function remember() {
    if (!c.selected() || c.loading() || pending || paging() || c.searchJump?.()) return
    if (follow) {
      saved.delete(session())
      return
    }
    const visible = c.rows().find((row) => {
      const rect = bounds.get(rowKey(row))
      return !!rect && rect.top + rect.height > lastOffset
    })
    if (!visible) return
    const row = rowKey(visible)
    saved.delete(session())
    saved.set(session(), {
      row,
      offset: lastOffset - bounds.get(row)!.top,
      lifetime: lifetime(),
      start: c.lines().window?.start ?? 0,
    })
    if (saved.size > 96) saved.delete(saved.keys().next().value!)
  }
  async function restore(mark: ReadingPosition) {
    const epoch = visit
    const active = () => epoch === visit && !c.searchJump?.() && lifetime() === mark.lifetime
    paging.set(true)
    follow = false
    let restored = false
    try {
      const seen = new Set<string>()
      while (active() && (c.lines().window?.start ?? 0) > mark.start) {
        const before = c.lines().window?.before
        if (!before || seen.has(before)) break
        seen.add(before)
        await c.loadOlder()
      }
      if (!active()) return
      await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()))
      if (!active()) return
      const target = await anchors.get(mark.row)?.measure()
      if (active() && target) {
        lastOffset = Math.max(0, target.bounds.origin.y + mark.offset)
        scroll?.scrollTo({ y: lastOffset, animated: false })
        restored = true
      }
    } catch {
      if (active())
        c.notice.set(
          l(
            "无法恢复上次阅读位置，请重新加载历史",
            "Couldn’t restore your reading position. Reload the history.",
            "無法還原上次閱讀位置，請重新載入記錄。",
            "前回の閲覧位置を復元できません。履歴を再読み込みしてください。",
            "Impossible de rétablir votre position de lecture. Rechargez l’historique.",
            "आपकी पिछली पढ़ने की जगह नहीं मिली। इतिहास फिर से लोड करें।",
          ),
        )
    } finally {
      if (epoch === visit) {
        paging.set(false)
        if (!restored && !c.searchJump?.()) {
          saved.delete(session())
          follow = true
          tail()
        }
      }
    }
  }
  const paging = signal(false)
  let visit = 0
  async function older() {
    if (paging() || !c.loadOlder || !c.lines().window?.before) return
    const epoch = visit,
      first = c.rows()[0]
    paging.set(true)
    follow = false
    try {
      const row = first && anchors.get(rowKey(first))
      const oldY = (await row?.measure())?.pagePosition.y
      if (visit !== epoch) return
      await c.loadOlder()
      if (visit !== epoch || oldY === undefined) return
      // Anchor the same historical occurrence, not an estimated average row height.
      const newY = (await row?.measure())?.pagePosition.y
      if (visit === epoch && newY !== undefined && newY !== oldY)
        scroll?.scrollTo({ y: Math.max(0, lastOffset + newY - oldY), animated: false })
    } catch {
      if (visit === epoch) c.notice.set(localized("load_earlier_messages_failed"))
    } finally {
      if (visit === epoch) paging.set(false)
    }
  }
  function tail() {
    if (!follow || scheduled !== undefined) return
    scheduled = requestAnimationFrame(() => {
      scheduled = undefined
      if (follow) scroll?.scrollToEnd({ animated: false })
    })
  }
  effect(() => {
    c.selected()
    c.base()
    visit++
    paging.set(false)
    pending = saved.get(session())
    follow = !pending
    lastOffset = 0
    tail()
  })
  effect(() => {
    c.selected()
    c.base()
    if (c.loading() || !pending) return
    const mark = pending
    pending = undefined
    if (!c.searchJump?.()) untracked(() => void restore(mark))
  })
  async function findMessage(destination: { session: string; message: string }) {
    const epoch = visit
    const active = () => visit === epoch && c.selected() === destination.session && c.searchJump?.() === destination
    const item = () => c.rows().find((row) => row.id === destination.message)
    const seen = new Set<string>()
    paging.set(true)
    follow = false
    try {
      while (active() && !item()) {
        const before = c.lines().window?.before
        if (!before || seen.has(before) || !c.loadOlder) break
        seen.add(before)
        await c.loadOlder()
      }
      if (!active()) return
      const match = item()
      if (!match) {
        c.notice.set(
          l(
            "未找到对应的历史消息，请刷新搜索结果",
            "Message not found. Refresh the search results.",
            "找不到對應訊息，請重新整理搜尋結果。",
            "該当するメッセージが見つかりません。検索結果を更新してください。",
            "Message introuvable. Actualisez les résultats de recherche.",
            "संदेश नहीं मिला। खोज नतीजे रीफ़्रेश करें।",
          ),
        )
        return
      }
      await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()))
      if (active()) anchors.get(rowKey(match))?.reveal({ vertical: "center", animated: false })
    } catch {
      if (active())
        c.notice.set(
          l(
            "无法定位历史消息，请重新搜索",
            "Couldn’t locate the message. Search again.",
            "無法找到歷史訊息，請重新搜尋。",
            "メッセージを特定できません。再検索してください。",
            "Impossible de retrouver le message. Relancez la recherche.",
            "संदेश नहीं मिल सका। फिर से खोजें।",
          ),
        )
    } finally {
      if (active()) c.searchJump.set(null)
      if (visit === epoch) paging.set(false)
    }
  }
  effect(() => {
    const destination = c.searchJump?.()
    if (destination && !c.loading() && !paging() && destination.session === c.selected())
      untracked(() => void findMessage(destination))
  })
  cleanup(() => {
    visit++
    if (scheduled !== undefined) cancelAnimationFrame(scheduled)
  })
  return (
    <Scroll
      ref={(v) => {
        scroll = v
      }}
      testID="transcript"
      class="min-h-0 flex-1"
      onScroll={(e) => {
        const nearEnd = e.contentSize.height - e.offset.y - e.size.height <= 64
        if (nearEnd && !paging()) follow = true
        else if (e.offset.y < lastOffset) follow = false
        lastOffset = e.offset.y
        remember()
      }}
    >
      <View class="mx-auto w-full max-w-[864px] gap-4 px-4 pt-4 pb-5" onLayout={tail}>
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
              label={paging() ? localized("loading_earlier_messages") : localized("load_earlier_messages")}
              compact
              disabled={paging()}
              onPress={() => void older()}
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
        <Each of={c.rows()} key={(row) => JSON.stringify([c.base(), c.selected(), rowKey(row)])}>
          {(row) => <MeasuredRow row={row()} chat={c} anchors={anchors} bounds={bounds} />}
        </Each>
        <If when={c.running() && !c.lines().live.some((m) => Boolean(m.content))}>
          <Text class="text-sm text-muted-foreground">
            {l("正在生成…", "Generating…", "正在產生…", "生成中…", "Génération en cours…", "जवाब तैयार हो रहा है…")}
          </Text>
        </If>
        <If when={c.selected() === "bamboo-default-supervisor" && c.owner?.()}>
          <SupervisorInbox chat={c} />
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
  )
}
