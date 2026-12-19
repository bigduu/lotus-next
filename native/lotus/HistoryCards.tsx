import { Button, Modal } from "../lotus-kit"
import { request } from "./BambooSession"
import { cleanup, effect, Image, signal, Text, View, windowSize, type JSX } from "nsh"
import { loadReasoning } from "./ConversationHistory"
import type { Connection } from "./BambooSession"
import type { ToolActivity, TranscriptRow } from "./messageProjection"

async function localImage(src: string) {
  if (src.startsWith("data:image/")) return src
  const response = await request(src)
  const type = response.headers.get("Content-Type")?.split(";")[0].trim().toLowerCase()
  const limit = 8 * 1024 * 1024
  if (!type || !/^image\/(?:png|jpeg|gif|webp)$/.test(type) || Number(response.headers.get("Content-Length")) > limit)
    throw Error()
  const bytes = new Uint8Array(await response.arrayBuffer())
  if (!bytes.length || bytes.length > limit) throw Error()
  let encoded = ""
  for (let offset = 0; offset < bytes.length; offset += 12288)
    encoded += btoa(String.fromCharCode(...bytes.subarray(offset, offset + 12288)))
  return "data:" + type + ";base64," + encoded
}
function ImageTile(props: { src: string; index: number }) {
  const enlarged = signal(false),
    failed = signal(false),
    source = signal("")
  effect(() => {
    let active = true
    source.set("")
    failed.set(false)
    void localImage(props.src)
      .then((url) => {
        if (active) source.set(url)
      })
      .catch(() => {
        if (active) failed.set(true)
      })
    return () => {
      active = false
    }
  })
  return (
    <View>
      <If when={!failed()} else={<Text class="text-xs text-muted-foreground">附件不可用</Text>}>
        <View
          role="button"
          accessible
          accessibilityLabel="查看图片"
          focusable
          onPress={() => enlarged.set(true)}
          class="overflow-hidden rounded-xl border border-border bg-muted hover:opacity-85"
        >
          <If
            when={source()}
            else={
              <View class="h-24 w-32 items-center justify-center">
                <Text class="text-xs text-muted-foreground">载入图片…</Text>
              </View>
            }
          >
            <Image
              src={source()}
              class="h-24 w-32 object-contain"
              onError={() => failed.set(true)}
              accessibilityLabel={"图片附件 " + (props.index + 1)}
            />
          </If>
        </View>
      </If>
      <If when={enlarged()}>
        <Modal
          title="图片附件"
          action="完成"
          width={760}
          confirm={() => enlarged.set(false)}
          cancel={() => enlarged.set(false)}
        >
          <Image
            src={source()}
            class="w-full object-contain"
            style={{ height: Math.max(80, Math.min(windowSize().height * 0.9 - 170, 550)) }}
          />
        </Modal>
      </If>
    </View>
  )
}
export function Attachments(props: { images: string[] }) {
  return (
    <View class="flex-row flex-wrap gap-2">
      <Each of={props.images} key={(_url, i) => i}>
        {(src, index) => <ImageTile src={src()} index={index()} />}
      </Each>
    </View>
  )
}
function Disclosure(props: {
  id: string
  label: string
  status?: string
  onOpen?: () => void
  children?: JSX.Element
}) {
  const open = signal(false)
  return (
    <View class="w-full rounded-xl border border-border bg-card">
      <View
        testID={props.id}
        role="button"
        accessible
        focusable
        accessibilityLabel={props.label}
        accessibilityState={{ expanded: open() }}
        onPress={() => {
          open.set(!open())
          if (open()) props.onOpen?.()
        }}
        class="min-h-9 min-w-0 flex-row items-center gap-2 rounded-xl px-3 py-2 hover:bg-accent"
      >
        <Text class="text-sm text-muted-foreground">{open() ? "⌄" : "›"}</Text>
        <Text class="min-w-0 flex-1 truncate text-sm font-medium text-foreground">{props.label}</Text>
        <If when={!!props.status}>
          <Text class="text-xs text-muted-foreground">{props.status}</Text>
        </If>
      </View>
      <If when={open()}>
        <View selectable class="gap-2 px-3 pb-3">
          {props.children}
        </View>
      </If>
    </View>
  )
}
export function ToolCard(props: { call: ToolActivity }) {
  const tool = () => props.call
  return (
    <Disclosure
      id={"tool-" + tool().id}
      label={tool().name}
      status={tool().result === undefined ? "未返回" : tool().failed ? "失败" : "已返回"}
    >
      <If
        when={tool().hidden}
        else={
          <View class="gap-2">
            <If when={!!tool().arguments}>
              <Text class="text-xs text-muted-foreground">参数</Text>
              <Text class="font-mono text-xs text-foreground">{tool().arguments}</Text>
            </If>
            <If when={tool().result !== undefined}>
              <Text class="text-xs text-muted-foreground">结果</Text>
              <Text class={tool().failed ? "font-mono text-xs text-destructive" : "font-mono text-xs text-foreground"}>
                {tool().result || "无文本输出"}
              </Text>
              <If when={!!tool().images?.length}>
                <Attachments images={tool().images!} />
              </If>
            </If>
            <If when={!tool().arguments && tool().result === undefined}>
              <Text class="text-xs text-muted-foreground">暂无结果</Text>
            </If>
          </View>
        }
      >
        <Text class="text-xs text-muted-foreground">已隐藏可能包含敏感信息的参数和结果。</Text>
      </If>
    </Disclosure>
  )
}
export function Reasoning(props: { row: TranscriptRow; target: Connection }) {
  const body = signal(""),
    failed = signal(false),
    busy = signal(false)
  let alive = true
  cleanup(() => {
    alive = false
  })
  async function fetchRecord() {
    const ref = props.row.reasoningRef
    if (!ref || busy() || body()) return
    failed.set(false)
    busy.set(true)
    try {
      const result = await loadReasoning(props.target, ref)
      if (alive && props.row.reasoningRef === ref) body.set(result)
    } catch {
      if (alive) failed.set(true)
    } finally {
      if (alive) busy.set(false)
    }
  }
  return (
    <Disclosure
      id={"reasoning-" + props.row.id}
      label="思考过程"
      onOpen={() => void fetchRecord()}
      status={busy() ? "正在读取…" : ""}
    >
      <If
        when={failed()}
        else={<Text class="text-sm leading-5 text-muted-foreground">{props.row.reasoning || body()}</Text>}
      >
        <Button id="retry-reasoning" label="重新读取思考记录" compact onPress={() => void fetchRecord()} />
      </If>
    </Disclosure>
  )
}
