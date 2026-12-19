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
} from "nsh"
import { TextView, type TextViewCodeBlock } from "nsh/base"
import type { TranscriptRow } from "./messageProjection"
import type { Conversation } from "./conversation"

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
function Row(props: { row: TranscriptRow; live: boolean }) {
  return (
    <If
      when={props.row.role === "user"}
      else={
        <View class="pl-3.5">
          <AssistantText id={props.row.id} content={props.row.content} live={props.live} />
        </View>
      }
    >
      <View
        selectable
        class="self-end rounded-2xl px-3.5 py-2.5"
        style={{ maxWidth: "85%", backgroundColor: token("user-message-background") }}
      >
        <Text testID={"user-" + props.row.id} class="text-base" style={{ color: token("user-message-foreground") }}>
          {props.row.content}
        </Text>
      </View>
    </If>
  )
}
function timeLabel(iso?: string) {
  if (!iso) return ""
  const value = new Date(iso)
  if (!Number.isFinite(value.getTime())) return ""
  const age = Date.now() - value.getTime()
  return age >= 0 && age < 60000 ? "刚刚" : value.toLocaleString()
}
export function Transcript(props: { chat: Conversation }) {
  const c = props.chat
  let scroll: ScrollRef | undefined,
    follow = true,
    lastOffset = 0,
    scheduled: number | undefined
  function tail() {
    if (!follow || scheduled !== undefined) return
    scheduled = requestAnimationFrame(() => {
      scheduled = undefined
      if (follow) scroll?.scrollToEnd({ animated: false })
    })
  }
  effect(() => {
    c.selected()
    follow = true
    lastOffset = 0
    tail()
  })
  cleanup(() => {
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
        if (nearEnd) follow = true
        else if (e.offset.y < lastOffset) follow = false
        lastOffset = e.offset.y
      }}
    >
      <View class="mx-auto w-full max-w-[864px] gap-4 px-4 pt-4 pb-5" onLayout={tail}>
        <If when={c.truncated()}>
          <Text class="text-xs text-muted-foreground">当前显示服务返回的最近消息</Text>
        </If>
        <If when={c.loading() && !c.rows().length}>
          <Text class="text-sm text-muted-foreground">正在读取会话…</Text>
        </If>
        <If when={Boolean(c.rows().length)}>
          <View class="items-center -mb-2">
            <Text class="text-xs text-muted-foreground">{timeLabel(c.rows()[0]?.created_at)}</Text>
          </View>
        </If>
        <Each of={c.rows()} key={(r) => r.id}>
          {(row) => (
            <Row row={row()} live={c.lines().terminal === null && c.lines().live.some((m) => m.id === row().id)} />
          )}
        </Each>
        <If when={c.running() && !c.lines().live.some((m) => Boolean(m.content))}>
          <Text class="text-sm text-muted-foreground">正在生成…</Text>
        </If>
      </View>
    </Scroll>
  )
}
