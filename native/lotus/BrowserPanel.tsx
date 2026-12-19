import { cleanup, computed, Image, lifecycle, Scroll, signal, Text, View } from "nsh"
import { Input } from "nsh/base"
import { dialogSourceOrigin, limitPromptText } from "../../src/lib/browserDialog"
import type { BrowserState, BrowserInput } from "../../src/services/browser/types"
import { readBrowserProfileReport } from "../../src/services/browser/profileMode"
import type { Conversation } from "./conversation"
import { IconButton } from "./Icons"
import { Button, Modal } from "./ui"
import { request } from "./BambooSession"
import { withPanel, PaneHeading, field, tile, body, muted, jsonBody, safeId, requireRecord } from "./WorkbenchParts"

function numberHeader(r: Response, name: string) {
  const value = r.headers.get(name)
  requireRecord(value !== null && /^\d+$/.test(value) && Number.isSafeInteger(Number(value)))
  return Number(value)
}
export async function browserFrame(response: Response, state: BrowserState, after: number) {
  if (response.status === 204) return null
  const width = numberHeader(response, "X-Viewport-Width"),
    height = numberHeader(response, "X-Viewport-Height")
  const seq = numberHeader(response, "X-Frame-Seq"),
    epoch = numberHeader(response, "X-Page-Epoch")
  const tab = response.headers.get("X-Tab-Id") ?? ""
  if (epoch !== state.page_epoch || (state.active_tab_id ?? "") !== tab) throw Error("页面已切换，请刷新浏览器")
  requireRecord(
    width > 0 && height > 0 && seq > after && response.headers.get("content-type")?.split(";")[0] === "image/jpeg",
  )
  const blob = await response.blob()
  requireRecord(blob.size > 0 && blob.size <= 16 * 1024 * 1024)
  return { seq, epoch, width, height, tab, blob }
}
export function webAddress(value: string) {
  let u: URL
  try {
    u = new URL(value.trim())
  } catch {
    throw Error("请输入完整网址")
  }
  if (!["http:", "https:"].includes(u.protocol) || u.username || u.password)
    throw Error("仅支持不带凭据的 HTTP 或 HTTPS 网址")
  return u.href
}
type Frame = NonNullable<Awaited<ReturnType<typeof browserFrame>>> & { src: string }

// Bamboo owns the browser. Only the current epoch's rendered pixels cross
// the native view. Never deliver input to a different tab or an old frame.
export function BrowserPanel(p: { chat: Conversation }) {
  const io = withPanel(p.chat),
    endpoint = io.root + "browser/sessions/" + safeId(io.ref.session)
  const state = signal<BrowserState | null>(null),
    frame = signal<Frame | null>(null)
  const address = signal(""),
    typing = signal(""),
    bounds = signal({ width: 1, height: 1 }),
    editing = signal(false),
    shared = signal(false)
  const prompt = signal<{ id: string; value: string } | undefined>(undefined),
    confirmClose = signal(false),
    frameError = signal("")
  let nextStateRead = 0
  let version = 0,
    timer: ReturnType<typeof setTimeout> | undefined,
    abort: AbortController | undefined
  // The host viewport can outlive the client that requested it. Fit the whole
  // frame locally without resizing another client's browser session.
  const surface = computed(() => {
    const box = bounds(),
      image = frame()
    if (!image) return box
    const scale = Math.min(box.width / image.width, box.height / image.height)
    return {
      width: Math.max(1, Math.round(image.width * scale)),
      height: Math.max(1, Math.round(image.height * scale)),
    }
  })
  const clear = () => {
    version++
    clearTimeout(timer)
    abort?.abort()
    const prev = frame()
    if (prev) URL.revokeObjectURL(prev.src)
    frame.set(null)
    frameError.set("")
  }
  cleanup(clear)
  function apply(next: BrowserState) {
    requireRecord(
      !!next &&
        typeof next.url === "string" &&
        Number.isSafeInteger(next.page_epoch) &&
        next.page_epoch >= 0 &&
        (!next.tabs ||
          (Array.isArray(next.tabs) && next.tabs.every((t) => t && typeof t.tab_id === "string" && t.tab_id))),
    )
    const old = state()
    if (!old || old.page_epoch !== next.page_epoch || old.active_tab_id !== next.active_tab_id) {
      clear()
      typing.set("")
    }
    if (old?.pending_dialog?.dialog_id !== next.pending_dialog?.dialog_id) prompt.set(undefined)
    if (!editing()) address.set(next.url)
    state.set(next)
  }
  async function poll(id: number) {
    if (id !== version || !io.alive() || !state()) return
    let next = 300
    try {
      if (io.pending() || lifecycle() === "background") {
        next = 800
        return
      }
      // Modal dialogs and tab titles can change without a new JPEG.
      if (Date.now() >= nextStateRead) {
        const latest = await io.read<BrowserState>(endpoint, { cache: "no-store" })
        if (!io.alive() || id !== version || io.pending()) return
        apply(latest)
        nextStateRead = Date.now() + 1500
        if (id !== version) {
          restart()
          return
        }
      }
      const last = frame()?.seq ?? 0
      abort = new AbortController()
      const ctrl = abort
      const deadline = setTimeout(() => ctrl.abort(), 8500)
      try {
        const response = await request(endpoint + "/frame?after=" + last + "&wait_ms=1500", {
          signal: ctrl.signal,
          cache: "no-store",
        })
        if (!io.alive() || version !== id || !state()) return
        const current = state()!
        if (
          response.status !== 204 &&
          (numberHeader(response, "X-Page-Epoch") !== current.page_epoch ||
            (response.headers.get("X-Tab-Id") ?? "") !== (current.active_tab_id ?? ""))
        ) {
          if (!io.pending()) {
            await refresh()
            return
          }
          return
        }
        const image = await browserFrame(response, current, last)
        if (!image || !io.alive() || version !== id) return
        const previous = frame()
        frame.set({ ...image, src: URL.createObjectURL(image.blob) })
        if (previous) URL.revokeObjectURL(previous.src)
        frameError.set("")
      } finally {
        clearTimeout(deadline)
      }
    } catch {
      if (id === version && io.alive()) {
        if (state()?.pending_dialog) state.set({ ...state()!, pending_dialog: null })
        frameError.set("无法读取当前页面画面，请检查 Bamboo 浏览器支持并刷新。")
        return
      }
    } finally {
      if (id === version && io.alive() && !frameError()) timer = setTimeout(() => void poll(id), next)
    }
  }
  const restart = () => {
    ++version
    abort?.abort()
    clearTimeout(timer)
    frameError.set("")
    const current = version
    timer = setTimeout(() => void poll(current), 90)
  }
  const refresh = () =>
    io.run(async () => {
      const current = await io.read<BrowserState>(endpoint)
      apply(current)
      restart()
    })
  const open = (mode: "clean" | "shared") =>
    io.run(async () => {
      const result = await io.read<BrowserState>(endpoint, jsonBody({ profile_mode: mode }, "PUT")).catch((error) => {
        if (error instanceof Error && error.message === "Bamboo 返回 HTTP 503")
          throw Error("当前 Bamboo 的浏览器服务不可用。请检查主机上的浏览器运行环境后重试。")
        throw error
      })
      const profile = readBrowserProfileReport(result)
      if (profile.kind !== "reported" || profile.mode !== mode)
        throw Error("未确认请求的浏览器账户模式，请检查当前会话")
      apply(result)
      restart()
    })
  function act(path: string, data: Record<string, unknown>, done?: () => void) {
    const old = state()
    if (!old || io.pending()) return
    void io.run(async () => {
      try {
        const result = await io.read<BrowserState>(
          endpoint + "/" + path,
          jsonBody({ ...data, expected_epoch: old.page_epoch }),
        )
        apply(result)
        restart()
        done?.()
      } catch (error) {
        if (io.alive() && path === "dialog" && old === state()) {
          clear()
          state.set({ ...old, pending_dialog: null })
          try {
            apply(await io.read<BrowserState>(endpoint, { cache: "no-store" }))
            restart()
          } catch {
            frameError.set("无法核对网页对话框，请刷新。")
          }
        }
        throw error
      }
    })
  }
  const go = () => {
    try {
      const url = webAddress(address())
      editing.set(false)
      act("navigate", { url })
    } catch (e) {
      io.error.set(e instanceof Error ? e.message : "网址无效")
    }
  }
  const ready = () =>
    !!frame() &&
    !frameError() &&
    !io.pending() &&
    !state()?.pending_dialog &&
    frame()?.epoch === state()?.page_epoch &&
    frame()?.tab === (state()?.active_tab_id ?? "")
  const input = (value: BrowserInput, done?: () => void) => {
    if (ready()) act("input", value, done)
  }
  const xy = (x: number, y: number) => ({
    x: Math.max(0, Math.min((frame()?.width ?? 1) - 1, Math.floor((x * (frame()?.width ?? 1)) / surface().width))),
    y: Math.max(0, Math.min((frame()?.height ?? 1) - 1, Math.floor((y * (frame()?.height ?? 1)) / surface().height))),
  })
  const dialog = () => {
    const s = state(),
      d = s?.pending_dialog
    return d && d.page_epoch === s?.page_epoch && d.tab_id === s.active_tab_id ? d : undefined
  }
  const respond = (accept: boolean) => {
    const d = dialog()
    if (d && d.status === "pending" && d.page_epoch === state()?.page_epoch && d.tab_id === state()?.active_tab_id)
      act("dialog", {
        dialog_id: d.dialog_id,
        accept,
        text: accept && d.type === "prompt" && prompt()?.id === d.dialog_id ? prompt()?.value : undefined,
      })
  }
  const profile = () => readBrowserProfileReport(state())
  return (
    <View class="min-h-0 flex-1 gap-2">
      <PaneHeading
        label="浏览器"
        refresh={() => void refresh()}
        pending={io.pending()}
        error={io.error() || frameError()}
      />
      <If when={!state()}>
        <View class={tile}>
          <Text class={body}>在 Bamboo 中打开此会话的浏览器</Text>
          <Text class={muted}>独立模式使用隔离的账户。共享模式可使用其他会话的登录状态。</Text>
          <View class="flex-row gap-2">
            <Button
              id="browser-clean"
              label="独立浏览"
              variant="primary"
              disabled={io.pending()}
              onPress={() => void open("clean")}
            />
            <Button id="browser-shared" label="共享账户" disabled={io.pending()} onPress={() => shared.set(true)} />
          </View>
        </View>
        <If when={shared()}>
          <Modal
            title="使用共享浏览器账户？"
            description="此会话和其他共享会话将共用登录状态。"
            action="使用共享账户"
            cancel={() => shared.set(false)}
            confirm={() => {
              shared.set(false)
              void open("shared")
            }}
          />
        </If>
      </If>
      <If when={!!state()}>
        <View class="flex-row items-center">
          <Text class="min-w-0 flex-1 truncate text-xs text-muted-foreground">
            {(profile().kind === "reported" ? (state()?.storage_shared ? "共享" : "独立") : "未报告账户模式") +
              "   ·   " +
              (state()?.title || state()?.url)}
          </Text>
          <IconButton
            id="new-web-tab"
            icon="plus"
            label="新建标签页"
            onPress={() => act("tabs", {})}
            disabled={io.pending()}
          />
          <IconButton
            id="browser-close"
            icon="close"
            label="关闭浏览器会话"
            onPress={() => confirmClose.set(true)}
            disabled={io.pending()}
          />
        </View>
        <If when={!!state()?.tabs?.length}>
          <Scroll horizontal class="h-8">
            <View class="flex-row gap-1">
              <Each of={state()?.tabs ?? []} key={(t) => t.tab_id}>
                {(t) => (
                  <View
                    class={
                      t().active
                        ? "flex-row items-center rounded-lg bg-accent pl-2"
                        : "flex-row items-center rounded-lg pl-2 hover:bg-accent"
                    }
                  >
                    <View
                      role="button"
                      focusable
                      class="max-w-[128px]"
                      onPress={() => act("tabs/activate", { tab_id: t().tab_id })}
                    >
                      <Text class="truncate text-xs text-foreground">{t().title || t().url || "新标签页"}</Text>
                    </View>
                    <IconButton
                      id={"close-tab-" + t().tab_id}
                      icon="close"
                      label="关闭标签页"
                      onPress={() => act("tabs/close", { tab_id: t().tab_id })}
                    />
                  </View>
                )}
              </Each>
            </View>
          </Scroll>
        </If>
        <View class="flex-row items-center gap-1">
          <IconButton
            id="browser-back"
            label="后退"
            icon="back"
            disabled={!state()?.can_go_back}
            onPress={() => act("history", { direction: "back" })}
          />
          <IconButton
            id="browser-forward"
            label="前进"
            icon="next"
            disabled={!state()?.can_go_forward}
            onPress={() => act("history", { direction: "forward" })}
          />
          <IconButton
            id="browser-reload"
            label="重新加载"
            icon="refresh"
            onPress={() => act("history", { direction: "reload" })}
          />
          <Input
            testID="browser-url"
            class={field}
            accessibilityLabel="地址"
            value={address()}
            onChange={(e) => {
              editing.set(true)
              address.set(e.value)
            }}
            onSubmit={go}
          />
          <IconButton id="browser-go" icon="next" label="打开" onPress={go} />
        </View>
        <View
          class="min-h-0 flex-1 items-center justify-center overflow-hidden rounded-lg bg-muted"
          onLayout={(e) => {
            const { width, height } = e.bounds.size
            bounds.set({ width: Math.max(1, Math.floor(width)), height: Math.max(1, Math.floor(height)) })
          }}
        >
          <View
            testID="browser-surface"
            class="overflow-hidden"
            style={{ width: surface().width, height: surface().height }}
            onPress={(e) => input({ kind: "click", ...xy(e.position.x, e.position.y) })}
            onWheel={(e) =>
              input({
                kind: "scroll",
                ...xy(e.position.x, e.position.y),
                delta_y: Math.round(e.delta.y * (e.deltaMode === "lines" ? 32 : 1)),
                delta_x: Math.round(e.delta.x),
              })
            }
          >
            <If when={!!frame()} else={<Text class="p-2 text-xs text-muted-foreground">正在等待页面…</Text>}>
              <Image src={frame()?.src ?? ""} class="h-full w-full" style={{ objectFit: "fill" }} />
            </If>
          </View>
        </View>
        <View class="flex-row items-center gap-1">
          <Input
            testID="browser-type"
            class={field}
            placeholder="输入到选中的网页控件"
            value={typing()}
            onChange={(e) => typing.set(e.value)}
          />
          <Button
            compact
            id="browser-write"
            label="输入"
            disabled={!ready() || !typing()}
            onPress={() => input({ kind: "type", text: typing() }, () => typing.set(""))}
          />
          <Button
            compact
            id="browser-enter"
            label="回车"
            disabled={!ready()}
            onPress={() => input({ kind: "key", key: "Enter" })}
          />
        </View>
        <If when={dialog()?.status === "pending"}>
          <Modal
            title={dialogSourceOrigin(dialog()?.url ?? "", "网页提示")}
            description={dialog()?.message}
            action="确定"
            cancel={() => respond(false)}
            confirm={() => respond(true)}
            disabled={io.pending()}
          >
            <Button
              compact
              id="refresh-dialog"
              label="重新检查网页提示"
              disabled={io.pending()}
              onPress={() => void refresh()}
            />
            <If when={!!dialog()?.message_truncated}>
              <Text class={muted}>网页提示过长，当前仅显示部分内容。</Text>
            </If>
            <If when={dialog()?.type === "prompt"}>
              <Input
                testID="browser-dialog-input"
                multiline
                disabled={io.pending()}
                class="h-20 rounded-lg border border-input p-2 text-foreground"
                value={prompt()?.value ?? dialog()?.default_value ?? ""}
                onChange={(e) => {
                  const d = dialog()
                  if (d?.type === "prompt") prompt.set({ id: d.dialog_id, value: limitPromptText(e.value) })
                }}
              />
              <If when={!!dialog()?.default_value_truncated}>
                <Text class={muted}>仅显示前 4096 个字符。不修改即可保留完整原值。</Text>
              </If>
            </If>
          </Modal>
        </If>
        <If when={confirmClose()}>
          <Modal
            title="关闭浏览器会话？"
            description="这会关闭当前会话的所有浏览器标签页。"
            action="关闭"
            danger
            cancel={() => confirmClose.set(false)}
            confirm={() => {
              confirmClose.set(false)
              void io.run(async () => {
                await io.read(endpoint, { method: "DELETE" })
                clear()
                state.set(null)
              })
            }}
          />
        </If>
      </If>
    </View>
  )
}
