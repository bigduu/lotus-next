import { text as localized } from "./preferences"
import { MessageActions, ResumeTurn } from "./MessageActions"
import {
  Scroll,
  Text,
  View,
  cleanup,
  effect,
  openUrl,
  reduceMotion,
  signal,
  token,
  untracked,
  type ScrollRef,
  type ViewRef,
} from "nsh"
import { TextView, type TextViewCodeBlock } from "nsh/base"
import type { TranscriptRow } from "./messageProjection"
import type { Conversation } from "./conversation"
import { Attachments, Reasoning, ToolCard } from "./HistoryCards"
import { Button } from "./ui"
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

function FencedCode(props: { block: TextViewCodeBlock }) {
  return (
    <View
      class="w-full min-w-0 gap-1 rounded-xl border border-border p-1.5"
      style={{ backgroundColor: token("sidebar") }}
    >
      <If when={Boolean(props.block.language)}>
        <Text class="h-5 px-1 font-mono text-xs text-muted-foreground">{props.block.language}</Text>
      </If>
      <TextView
        class="w-full min-w-0"
        selectable
        codeBlockLanguageLabel={false}
        document={{ blocks: [{ ...props.block, type: "codeBlock", wrap: false }] }}
        classes={{ codeBlock: "rounded-md border border-border bg-background", codeBlockCode: "font-mono text-sm" }}
        styles={{
          codeBlock: { backgroundColor: token("background"), padding: 0 },
          codeBlockCode: { paddingHorizontal: 12, paddingVertical: 10 },
        }}
        codeBlockActions={[{ id: "copy", label: "复制代码" }]}
      />
    </View>
  )
}

function AssistantText(props: { content: string; live: boolean; id: string }) {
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
    <TextView
      testID={"assistant-" + props.id}
      class="w-full min-w-0"
      selectable
      markdown={visible()}
      options={{ streaming: props.live, html: false, images: false }}
      links="report"
      onLinkPress={(e) => {
        if (/^(?:https?:\/\/|mailto:)/i.test(e.url)) void openUrl(e.url).catch(() => {})
      }}
      classes={{
        paragraph: "text-base text-foreground",
        heading: "font-semibold text-foreground",
        heading1: "text-2xl",
        heading2: "text-xl",
        heading3: "text-lg",
        code: "rounded bg-muted font-mono text-sm",
        codeBlock: "rounded-xl border border-border bg-card",
        codeBlockCode: "font-mono text-sm",
        blockquote: "border-l-2 border-border pl-3 text-muted-foreground",
      }}
      renderCodeBlock={(block) => <FencedCode block={block} />}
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
          <If when={!!props.row.content}>
            <AssistantText id={props.row.id} content={props.row.content} live={props.live} />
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
  if (age >= 0 && age < 60000) return "刚刚"
  if (age >= 0 && age < 3600000) return Math.floor(age / 60000) + "分钟前"
  if (age >= 0 && age < 86400000) return Math.floor(age / 3600000) + "小时前"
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
function MeasuredRow(props: { row: TranscriptRow; chat: InteractiveConversation; anchors: Map<string, ViewRef> }) {
  const key = rowKey(props.row),
    c = props.chat
  cleanup(() => props.anchors.delete(key))
  return (
    <View ref={(ref) => props.anchors.set(key, ref)}>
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
      if (visit === epoch) c.notice.set("无法读取更早的消息，请刷新后重试")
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
    follow = true
    lastOffset = 0
    tail()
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
        c.notice.set("未找到对应的历史消息，请刷新搜索结果")
        return
      }
      await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()))
      if (active()) anchors.get(rowKey(match))?.reveal({ vertical: "center", animated: false })
    } catch {
      if (active()) c.notice.set("无法定位历史消息，请重新搜索")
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
      }}
    >
      <View class="mx-auto w-full max-w-[864px] gap-4 px-4 pt-4 pb-5" onLayout={tail}>
        <If
          when={!!c.lines().window?.before}
          else={
            <If when={c.truncated() && !c.lines().window}>
              <Text class="text-xs text-muted-foreground">当前显示服务返回的最近消息</Text>
            </If>
          }
        >
          <View class="items-center">
            <Button
              id="load-earlier"
              label={paging() ? "读取中…" : "加载更早消息"}
              compact
              disabled={paging()}
              onPress={() => void older()}
            />
          </View>
        </If>
        <If when={c.loading() && !c.rows().length}>
          <Text class="text-sm text-muted-foreground">正在读取会话…</Text>
        </If>
        <If when={Boolean(c.rows().length)}>
          <View class="items-center -mb-2">
            <Text class="text-xs text-muted-foreground">{timeLabel(c.rows()[0]?.created_at)}</Text>
          </View>
        </If>
        <Each of={c.rows()} key={(row) => JSON.stringify([c.base(), c.selected(), rowKey(row)])}>
          {(row) => <MeasuredRow row={row()} chat={c} anchors={anchors} />}
        </Each>
        <If when={c.running() && !c.lines().live.some((m) => Boolean(m.content))}>
          <Text class="text-sm text-muted-foreground">正在生成…</Text>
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
          {() => <ConversationActions chat={c} />}
        </Each>
      </View>
    </Scroll>
  )
}
