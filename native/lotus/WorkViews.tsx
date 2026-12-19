import { Button, Card, IconButton, PaneHeading, SelectField, TextField, typography } from "../lotus-kit"
import { getUsageDenominator, getUsagePercentage } from "../../src/shared/types/tokenUsage"
import { cleanup, Image, signal, Text, View } from "nsh"
import type { Conversation } from "./conversation"
interface ActorSubtreeSnapshot {
  schema_version: number
  root_actor_id: string
  subtree_actor_id: string
  nodes: {
    actor_id: string
    root_actor_id: string
    title: string
    role: string
    logical_state?: string
    depth: number
    placement_class?: string
    activation?: { status: string }
    local_task?: { state: string }
  }[]
}
interface Orchestration {
  session_id: string
  process_v1?: { steps: { id: string; status: string; phase: string; criteria: number; evidence: number }[] }
}
import type { WorkspaceFileEntry } from "../../src/services/workspace/types"
interface SideChatSnapshot {
  id: string
  model: { model: string }
  turns: { id: string; message: string; quote?: { text: string } | null; status: string; answer: string }[]
}
interface SideChatSource {
  source_generation: string
  side_chat: SideChatSnapshot | null
}
import { saveFile } from "./nativeExport"
import { request } from "./BambooSession"
import { withPanel, jsonBody, safeId, requireRecord } from "./WorkbenchParts"

export function Stats(p: { chat: Conversation }) {
  const usage = () => p.chat.info()?.usage
  const tokens = () => p.chat.info()?.tokenUsage
  const ratio = () => {
    const u = tokens()
    return u ? Math.round(getUsagePercentage(u) * 10) / 10 : 0
  }
  return (
    <If when={!!usage()}>
      <View class="gap-2 border-t border-border pt-3">
        <View class="flex-row justify-between">
          <Text class={typography.subtitle}>当前对话容量</Text>
          <Text class={typography.muted}>{tokens() && getUsageDenominator(tokens()!) ? "预计已用 " + ratio() + "%" : ""}</Text>
        </View>
        <If when={!!usage()?.limit}>
          <View class="h-1.5 overflow-hidden rounded-full bg-muted">
            <View
              class="h-full rounded-full bg-primary"
              style={{ width: `${Math.min(100, Math.max(0, ratio()))}%` as const }}
            />
          </View>
        </If>
        <Text class={typography.muted}>
          {String(tokens()?.contextPressure?.estimatedInputTokens ?? usage()?.total) +
            (tokens() ? " / " + getUsageDenominator(tokens()!) : "") +
            " tokens"}
        </Text>
        <Text class={typography.muted}>
          {"系统 " + usage()?.system + "   ·   摘要 " + usage()?.summary + "   ·   窗口 " + usage()?.window}
        </Text>
        <Text class={typography.muted}>{"推理 " + usage()?.thinking + "   ·   缓存读取 " + usage()?.cached}</Text>
      </View>
    </If>
  )
}

export function Actors(p: { chat: Conversation }) {
  const io = withPanel(p.chat),
    tree = signal<ActorSubtreeSnapshot | null>(null),
    plan = signal<Orchestration | null>(null)
  const load = () =>
    io.run(async () => {
      const id = safeId(io.ref.session)
      const result = await io.read<ActorSubtreeSnapshot>(io.root + "actors/" + id + "/snapshot?subtree_id=" + id, {
        headers: { Accept: "application/vnd.bamboo.actor-snapshot.v2+json, application/json;q=0.9" },
      })
      requireRecord(
        [1, 2].includes(result.schema_version) &&
          result.root_actor_id === io.ref.session &&
          result.subtree_actor_id === io.ref.session &&
          Array.isArray(result.nodes) &&
          result.nodes.length <= 256 &&
          result.nodes.every(
            (n) =>
              n.root_actor_id === io.ref.session &&
              typeof n.actor_id === "string" &&
              typeof n.title === "string" &&
              Number.isSafeInteger(n.depth) &&
              n.depth >= 0,
          ),
      )
      tree.set(result)
    })
  const process = () =>
    io.run(async () => {
      const result = await io.read<Orchestration>(io.url + "/orchestration")
      requireRecord(
        result?.session_id === io.ref.session && (!result.process_v1 || Array.isArray(result.process_v1.steps)),
      )
      plan.set(result)
    })
  void load()
  return (
    <View class="gap-2">
      <PaneHeading label="代理与子任务" refresh={load} pending={io.pending()} error={io.error()} />
      <Each of={tree()?.nodes ?? []} key={(n) => n.actor_id}>
        {(n) => (
          <Card variant="panel" style={{ marginLeft: Math.min(n().depth, 4) * 12 }}>
            <Text class={typography.subtitle}>{n().title || n().actor_id}</Text>
            <Text class={typography.muted}>
              {[
                n().role === "root" ? "主会话" : "子代理",
                n().logical_state,
                n().placement_class,
                n().activation?.status,
                n().local_task?.state,
              ]
                .filter(Boolean)
                .join("  ·  ")}
            </Text>
            <Text class={typography.muted}>{n().actor_id}</Text>
          </Card>
        )}
      </Each>
      <Button compact id="process-plan" label="查看编排进度" disabled={io.pending()} onPress={process} />
      <If when={!!plan() && !plan()?.process_v1?.steps.length}>
        <Text class={typography.muted}>暂无流程计划</Text>
      </If>
      <Each of={plan()?.process_v1?.steps ?? []} key={(s) => s.id}>
        {(s) => (
          <Card variant="panel">
            <Text class={typography.subtitle}>{s().id + "   ·   " + s().status}</Text>
            <Text class={typography.body}>{s().phase}</Text>
            <Text class={typography.muted}>{"条件 " + s().criteria + "   ·   证据 " + s().evidence}</Text>
          </Card>
        )}
      </Each>
    </View>
  )
}
type Preview = { name: string; image?: string; text?: string; pdf?: Uint8Array }
export function Files(p: { chat: Conversation }) {
  const io = withPanel(p.chat),
    files = signal<WorkspaceFileEntry[]>([]),
    filter = signal(""),
    preview = signal<Preview | null>(null),
    loaded = signal(false)
  const workspace = () => p.chat.info()?.workspace ?? ""
  const show = () => files().filter((f) => f.path.toLowerCase().includes(filter().trim().toLowerCase()))
  const clear = () => {
    const current = preview()
    if (current?.image) URL.revokeObjectURL(current.image)
    preview.set(null)
  }
  cleanup(clear)
  const load = () =>
    io.run(async () => {
      if (!workspace() || !p.chat.owner()) throw Error("请先选择有工作目录的会话，并确认访问权限")
      const rows = await io.read<WorkspaceFileEntry[]>(
        io.root + "workspace/files",
        jsonBody({ path: workspace(), max_depth: 3, max_entries: 500, include_hidden: false }),
      )
      requireRecord(
        Array.isArray(rows) &&
          rows.every(
            (r) => r && typeof r.path === "string" && typeof r.name === "string" && typeof r.is_directory === "boolean",
          ),
      )
      clear()
      files.set(rows)
      loaded.set(true)
    })
  const view = (item: WorkspaceFileEntry) =>
    io.run(async () => {
      const info = p.chat.info()
      if (
        !info?.workspace ||
        !info.created ||
        !p.chat.owner() ||
        !p.chat.capabilities().includes("sessions.file_preview.v1")
      )
        throw Error("服务没有提供文件预览权限")
      const result = await request(
        io.url + "/file-preview",
        jsonBody({
          expected_created_at: info.created,
          expected_workspace: info.workspace,
          expected_project_id: info.projectId || null,
          path: item.path,
        }),
      )
      const mime = result.headers.get("content-type")?.split(";")[0]
      const blob = await result.blob()
      if (!io.alive() || info.workspace !== workspace()) return
      requireRecord(blob.size <= 24 * 1024 * 1024)
      clear()
      if (mime === "text/plain") preview.set({ name: item.name, text: await blob.text() })
      else if (mime && /^image\/(png|jpeg|gif|webp)$/.test(mime))
        preview.set({ name: item.name, image: URL.createObjectURL(blob) })
      else if (mime === "application/pdf")
        preview.set({ name: item.name, pdf: new Uint8Array(await blob.arrayBuffer()) })
      else throw Error("暂不支持此格式")
    })
  if (workspace() && p.chat.owner()) void load()
  return (
    <View class="gap-2">
      <PaneHeading label={preview()?.name || "工作区文件"} pending={io.pending()} error={io.error()} refresh={load} />
      <Text class={typography.muted}>{workspace() || "此会话没有工作目录"}</Text>
      <If
        when={!!preview()}
        else={
          <View class="gap-2">
            <View class="flex-row">
              <TextField
                testID="file-filter"
                placeholder="筛选文件"
                variant="inline"
                value={filter()}
                onChange={(e) => filter.set(e.value)}
              />
            </View>
            <If when={loaded() && !show().length}>
              <Text class={typography.muted}>没有匹配的文件</Text>
            </If>
            <Each of={show()} key={(f) => f.path}>
              {(f) => (
                <View class="flex-row items-center gap-1 rounded-lg px-1 hover:bg-accent">
                  <View
                    class="min-w-0 flex-1 gap-0.5 py-2"
                    role="button"
                    focusable
                    testID={"file-" + f().path}
                    disabled={io.pending()}
                    onPress={() => {
                      if (f().is_directory) filter.set(f().path.replace(/\/$/, "") + "/")
                      else void view(f())
                    }}
                  >
                    <Text class={typography.body}>{(f().is_directory ? "▸  " : "") + f().name}</Text>
                    <Text class="truncate text-xs text-muted-foreground">{f().path}</Text>
                  </View>
                  <IconButton
                    id={"cite-" + f().path}
                    icon="plus"
                    label="引用路径"
                    disabled={p.chat.busy()}
                    onPress={() => p.chat.draft.update((d) => d + (d ? " " : "") + "@" + f().path + " ")}
                  />
                </View>
              )}
            </Each>
          </View>
        }
      >
        <Button compact id="files-back" label="返回文件列表" onPress={clear} />
        <If when={!!preview()?.image}>
          <Image src={preview()?.image ?? ""} class="h-[320px] w-full" style={{ objectFit: "contain" }} />
        </If>
        <If when={!!preview()?.pdf}>
          <Button
            id="save-pdf-file"
            label="保存 PDF"
            onPress={() =>
              void io.run(async () => {
                const data = preview()
                if (data?.pdf) await saveFile(data.name, "pdf", data.pdf)
              })
            }
          />
        </If>
        <If when={preview()?.text !== undefined}>
          <Text testID="file-preview" class="rounded-lg bg-muted p-3 font-mono text-xs text-foreground">
            {preview()?.text}
          </Text>
        </If>
      </If>
    </View>
  )
}

function verifySource(s: SideChatSource) {
  const chat = s?.side_chat
  requireRecord(
    typeof s?.source_generation === "string" &&
      !!s.source_generation &&
      (chat === null ||
        (!!chat?.id &&
          Array.isArray(chat.turns) &&
          chat.turns.every(
            (t) => t && typeof t.id === "string" && typeof t.message === "string" && typeof t.answer === "string",
          ))),
  )
  return s
}
export function SideChat(p: { chat: Conversation }) {
  const io = withPanel(p.chat),
    endpoint = io.url + "/side-chat"
  const source = signal<SideChatSource | null>(null),
    question = p.chat.sideQuestion,
    quote = p.chat.sideQuote,
    previous = p.chat.sideIntent
  const turns = () => source()?.side_chat?.turns ?? []
  const last = () => turns().at(-1)
  const writing = () => last()?.status === "running"
  let scheduled: ReturnType<typeof setTimeout> | undefined
  const reconcile = (value: SideChatSource) => {
    const sent = previous()
    if (!sent || !io.alive()) return
    if (sent.generation !== value.source_generation || (sent.chatId && sent.chatId !== value.side_chat?.id)) {
      previous.set(undefined)
      io.error.set("侧聊已切换，请核对草稿后再发送。")
      return
    }
    if (value.side_chat?.turns.some((t) => t.id === sent.id)) {
      previous.set(undefined)
      if (sent.question === question().trim() && sent.quote === quote()) {
        question.set("")
        quote.set("")
      }
    }
  }
  cleanup(() => clearTimeout(scheduled))
  const read = async () => {
    const value = verifySource(await io.read<SideChatSource>(endpoint))
    reconcile(value)
    source.set(value)
    clearTimeout(scheduled)
    if (writing()) scheduled = setTimeout(() => void load(), 1500)
  }
  const load = () => io.run(read)
  const selected = () => p.chat.rows().find((m) => m.id === quote())
  const send = () =>
    io.run(async () => {
      const s = source(),
        text = question().trim(),
        row = selected()
      if (!s || writing() || !text || p.chat.routingStale()) return
      const encoder = new TextEncoder()
      if (encoder.encode(text).length > 4096 || (row && encoder.encode(row.content).length > 4096))
        throw Error("提问和引用各不能超过 4096 字节")
      const payload = {
        source_generation: s.source_generation,
        expected_chat_id: s.side_chat?.id ?? null,
        previous_turn_id: last()?.id ?? null,
        message: text,
        quote: row ? { message_id: row.id, text: row.content } : undefined,
      }
      const signature = JSON.stringify(payload)
      const retry = previous()
      if (retry && retry.signature !== signature && retry.question === text && retry.quote === quote()) {
        await read()
        if (previous()) throw Error("上次发送结果尚未确认，请先核对侧聊记录或修改草稿。")
        return
      }
      const intent =
        retry?.signature === signature
          ? retry
          : {
              signature,
              id: crypto.randomUUID(),
              generation: s.source_generation,
              chatId: payload.expected_chat_id,
              question: text,
              quote: quote(),
            }
      previous.set(intent)
      const response = await io.read<{ side_chat: SideChatSnapshot }>(
        endpoint + "/turns",
        jsonBody({ ...payload, id: intent.id }),
      )
      requireRecord(
        !!response?.side_chat?.id &&
          (!s.side_chat || response.side_chat.id === s.side_chat.id) &&
          response.side_chat.turns.some((t) => t.id === intent.id),
      )
      source.set(verifySource({ ...s, side_chat: response.side_chat }))
      reconcile(source()!)
      await read()
    })
  const stop = () =>
    io.run(async () => {
      const chat = source()?.side_chat,
        turn = last()
      if (!chat || !turn || !writing()) return
      const receipt = await io.send(endpoint + "/runs/" + safeId(turn.id) + "/stop", jsonBody({ chat_id: chat.id }))
      requireRecord(receipt.status === 202 || receipt.status === 204)
      await read()
    })
  void load()
  return (
    <View class="gap-3">
      <PaneHeading label="侧聊" refresh={load} pending={io.pending()} error={io.error()} />
      <If when={!turns().length}>
        <Text class={typography.muted}>围绕本次对话追问，侧聊内容独立保存。</Text>
      </If>
      <Each of={turns()} key={(t) => t.id}>
        {(t) => (
          <View class="gap-2">
            <If when={!!t().quote}>
              <Text class="border-l-2 border-border pl-2 text-xs text-muted-foreground">{t().quote?.text}</Text>
            </If>
            <Text class="self-end rounded-xl bg-muted p-3 text-sm text-foreground">{t().message}</Text>
            <Text class={typography.body}>{t().answer || (t().status === "running" ? "正在生成…" : t().status)}</Text>
          </View>
        )}
      </Each>
      <SelectField
        compact
        id="quote-message"
        label="引用消息"
        value={quote()}
        onChange={quote.set}
        options={[
          { value: "", label: "不引用消息" },
          ...p.chat
            .rows()
            .filter((m) => m.content && (m.role === "assistant" || m.role === "user"))
            .slice(-20)
            .reverse()
            .map((m) => ({ value: m.id, label: m.content.slice(0, 42) })),
        ]}
      />
      <TextField
        variant="textarea"
        testID="side-question"
        placeholder="在侧聊中提问…"
        value={question()}
        disabled={io.pending() || writing()}
        onChange={(e) => question.set(e.value)}
        class="h-20"
      />
      <View class="flex-row items-center justify-between">
        <Text class={typography.muted}>{source()?.side_chat?.model?.model ?? ""}</Text>
        <Button
          id="side-send"
          label={writing() ? "停止" : "发送"}
          variant="primary"
          disabled={!source() || io.pending() || (!writing() && (!question().trim() || p.chat.routingStale()))}
          onPress={() => void (writing() ? stop() : send())}
        />
      </View>
    </View>
  )
}
