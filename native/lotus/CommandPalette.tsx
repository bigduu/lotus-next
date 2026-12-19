import { runProjectDream, canDream, dreamRunning } from "./ProjectDream"
import { DialogFrame, Icon, IconButton, Menu, TextField, type Choice } from "../lotus-kit"
import { loopback } from "./LocalChat"
import { cleanup, effect, keymap, Scroll, signal, Text, View, windowSize } from "nsh"
import { request } from "./BambooSession"
import { jsonBody } from "./WorkbenchParts"
import { saveTranscript } from "./nativeExport"
import type { Conversation } from "./conversation"
import { roomFeature } from "./DiscussionService"

type Match = { session_id: string; message_id: string; session_title: string; content_preview: string }
export function validMatches(data: unknown): Match[] {
  if (
    !Array.isArray(data) ||
    data.some(
      (item) =>
        !item ||
        typeof item.session_id !== "string" ||
        !item.session_id ||
        !item.message_id ||
        typeof item.message_id !== "string" ||
        typeof item.session_title !== "string" ||
        typeof item.content_preview !== "string",
    )
  )
    throw Error("搜索响应无效")
  return data
}
function Search(p: { chat: Conversation; close: () => void; commands: () => Choice[]; run: (id: string) => void }) {
  const c = p.chat,
    query = signal(""),
    matches = signal<Match[]>([]),
    message = signal("")
  const term = () => query().trim().toLowerCase()
  const actions = () => p.commands().filter((a) => !a.disabled && (a.label + a.id).toLowerCase().includes(term()))
  const sessions = () =>
    c
      .list()
      .filter((s) => !term() || s.id.toLowerCase().includes(term()) || s.title?.toLowerCase().includes(term()))
      .slice(0, 40)
  effect(() => {
    const q = query().trim(),
      origin = c.base()
    matches.set([])
    message.set("")
    if (!origin || !q || !c.capabilities().includes("sessions.content_search.v1")) return
    if (Array.from(q).length > 256) {
      message.set("正文搜索最多支持 256 个字符")
      return
    }
    const abort = new AbortController()
    const timer = setTimeout(async () => {
      message.set("正在搜索会话内容…")
      try {
        const data = await (
          await request(origin + "/api/v1/sessions/content/search", {
            ...jsonBody({ query: q }),
            signal: AbortSignal.any([abort.signal, AbortSignal.timeout(8000)]),
            cache: "no-store",
          })
        ).json()
        if (!abort.signal.aborted) {
          matches.set(validMatches(data?.matches))
          message.set(matches().length ? "会话内容" : "没有匹配的消息")
        }
      } catch {
        if (!abort.signal.aborted) message.set("暂时无法搜索会话内容")
      }
    }, 240)
    cleanup(() => {
      clearTimeout(timer)
      abort.abort()
    })
  })
  function choose(id: string, message?: string) {
    p.close()
    c.select(id)
    if (message && c.selected() === id) c.searchJump.set({ session: id, message })
  }
  return (
    <DialogFrame title="搜索会话和命令" variant="palette" onDismiss={p.close}>
      <View testID="command-palette" class="shrink gap-1 rounded-2xl border border-border bg-popover p-2 shadow-lg">
        <View class="flex-row items-center gap-2 border-b border-border px-3">
          <Icon name="search" />
          <TextField
            autoFocus
            testID="command-query"
            placeholder="搜索会话、消息或命令…"
            variant="plain"
            class="h-11 min-w-0 flex-1 text-base"
            value={query()}
            onChange={(e) => query.set(e.value)}
            onSubmit={() => {
              if (actions().length) p.run(actions()[0].id)
              else if (sessions().length) choose(sessions()[0].id)
              else if (matches().length) choose(matches()[0].session_id, matches()[0].message_id)
            }}
          />
          <IconButton id="close-command" label="关闭" icon="close" onPress={p.close} />
        </View>
        <Scroll class="min-h-0 shrink" style={{ maxHeight: Math.min(470, windowSize().height - 124) }}>
          <If when={!!message()}>
            <Text class="px-3 py-2 text-xs text-muted-foreground">{message()}</Text>
          </If>
          <Each of={matches()} key={(m) => m.session_id + "/" + m.message_id}>
            {(m) => (
              <View
                testID={"found-" + m().message_id}
                role="button"
                focusable
                onPress={() => choose(m().session_id, m().message_id)}
                class="gap-1 rounded-lg px-3 py-2 hover:bg-accent focus:bg-accent"
              >
                <Text class="truncate text-sm font-medium text-foreground">{m().session_title}</Text>
                <Text class="truncate text-xs text-muted-foreground">{m().content_preview}</Text>
              </View>
            )}
          </Each>
          <Each of={actions()} key={(a) => a.id}>
            {(a) => (
              <View
                role="button"
                focusable
                class="h-9 flex-row items-center gap-2 rounded-lg px-3 hover:bg-accent focus:bg-accent"
                testID={"command-" + a().id}
                onPress={() => p.run(a().id)}
              >
                <Icon name="next" size={14} />
                <Text class="text-sm text-foreground">{a().label}</Text>
              </View>
            )}
          </Each>
          <If when={sessions().length > 0}>
            <Text class="px-3 py-2 text-xs text-muted-foreground">会话</Text>
          </If>
          <Each of={sessions()} key={(s) => s.id}>
            {(s) => (
              <View
                role="button"
                focusable
                class="h-9 flex-row items-center gap-2 rounded-lg px-3 hover:bg-accent focus:bg-accent"
                onPress={() => choose(s().id)}
              >
                <Icon name="chat" size={14} />
                <Text class="min-w-0 flex-1 truncate text-sm text-foreground">{s().title || "未命名会话"}</Text>
              </View>
            )}
          </Each>
        </Scroll>
      </View>
    </DialogFrame>
  )
}
export function Commands(p: { chat: Conversation; split: boolean; toggleSplit: () => void }) {
  const c = p.chat,
    open = signal(false),
    search = c.palette,
    exporting = signal(false)
  const active = () => !!c.selected(),
    locked = () => c.connecting() || c.busy()
  const options = (): Choice[] => [
    { id: "search", label: "搜索会话和命令    ⌘K" },
    { id: "new", label: "新建会话    ⌘N", disabled: !c.base() || locked() },
    ...(loopback(c.base()) ? [{ id: "local", label: "新建本机快速对话", disabled: locked() }] : []),
    { id: "context", label: "技能与提示词", disabled: c.localText() || !c.owner() || locked() },
    { id: "projects", label: "项目与工作区", disabled: !c.base() || locked() },
    ...(c.owner() && c.features().includes(roomFeature) ? [{ id: "discussions", label: "讨论组" }] : []),
    {
      id: "split",
      label: p.split ? "收起分屏" : "分屏对话",
      disabled: windowSize().width < 900 || !c.base() || locked(),
    },
    { id: "side", label: "侧聊", disabled: c.localText() || !active() || !c.features().includes("session_side_chat") },
    { id: "files", label: "工作区文件", disabled: c.localText() || !active() },
    { id: "review", label: "审查更改", disabled: c.localText() || !active() },
    { id: "actors", label: "子代理", disabled: c.localText() || !active() },
    { id: "tasks", label: "任务依赖图", disabled: c.localText() || !active() },
    ...(canDream(c) ? [{ id: "dream", label: "运行 Project Dream", disabled: dreamRunning(c) || locked() }] : []),
    { id: "workflows", label: "工作流", disabled: c.localText() || !active() },
    { id: "browser", label: "浏览器", disabled: c.localText() || !active() },
    { id: "reload", label: "重新载入会话", disabled: !active() || locked() },
    { id: "md", label: "导出 Markdown", disabled: !active() || exporting() || c.loading() || c.running() },
    { id: "pdf", label: "导出 PDF", disabled: !active() || exporting() || c.loading() || c.running() },
    { id: "settings", label: "系统设置    ⌘," },
  ]
  const close = () => search.set(false)
  let disposed = false
  cleanup(() => {
    disposed = true
  })
  async function save(kind: "md" | "pdf") {
    const origin = c.base(),
      sid = c.selected()
    const same = () => !disposed && origin === c.base() && sid === c.selected() && !c.running()
    exporting.set(true)
    try {
      c.notice.set("正在准备导出…")
      const rows = await c.exportRows()
      const ok = await saveTranscript(c.info()?.title || "Lotus", rows, kind, same)
      if (same()) c.notice.set(ok ? "已导出对话" : "")
    } catch (e) {
      if (same()) c.notice.set(e instanceof Error ? e.message : "未能导出会话")
    } finally {
      exporting.set(false)
    }
  }
  const run = (key: string) => {
    if (!options().some((v) => v.id === key && !v.disabled)) return
    close()
    switch (key) {
      case "dream":
        void runProjectDream(c)
        break
      case "search":
        search.set(true)
        break
      case "local":
        c.startLocalChat()
        break
      case "new":
        c.select("")
        break
      case "split":
        p.toggleSplit()
        break
      case "context":
        c.contextOpen.set(true)
        break
      case "projects":
        c.openProjects()
        break
      case "discussions":
      case "settings":
        c.panel.set(key)
        break
      case "reload":
        c.reloadSession(c.selected())
        break
      case "md":
      case "pdf":
        void save(key)
        break
      case "side":
      case "actors":
      case "tasks":
      case "review":
      case "files":
      case "workflows":
      case "browser":
        c.inspect(key)
        break
    }
  }
  cleanup(
    keymap.bind(
      { "mod+k": () => run("search"), "mod+n": () => run("new"), "mod+,": () => run("settings") },
      { when: "always" },
    ),
  )
  return (
    <View>
      <Menu
        id="chat-menu"
        open={open()}
        setOpen={open.set}
        align="end"
        width={239}
        trigger={
          <View
            role="button"
            testID="more-chat"
            accessible
            focusable
            accessibilityLabel="更多操作"
            class="size-8 items-center justify-center rounded-lg hover:bg-accent"
          >
            <Icon name="more" />
          </View>
        }
        options={options()}
        choose={run}
      />
      <If when={search()}>
        <Search chat={c} close={close} commands={() => options().filter((o) => o.id !== "search")} run={run} />
      </If>
    </View>
  )
}
