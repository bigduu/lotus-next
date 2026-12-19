import { isBundledEngine } from "./Transport"
import { localize as l, text as tr } from "./preferences"
import { Button, Card, DialogFrame, IconButton, Modal, PaneHeading, TextField, typography } from "../lotus-kit"
import { cleanup, computed, effect, untracked, type ViewRef, Image, lifecycle, Scroll, signal, Text, View } from "nsh"
import { dialogSourceOrigin, limitPromptText } from "../../src/lib/browserDialog"
import { saveFile } from "./nativeExport"
import { keyInput, samePage, verifiedDom, verifiedScreenshot } from "./BrowserTools"
import type { BrowserState, BrowserInput, BrowserDomSnapshot } from "../../src/services/browser/types"
import { readBrowserProfileReport } from "../../src/services/browser/profileMode"
import type { Conversation } from "./conversation"
import { request } from "./BambooSession"
import { withPanel, jsonBody, safeId, requireRecord } from "./WorkbenchParts"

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
  if (epoch !== state.page_epoch || (state.active_tab_id ?? "") !== tab)
    throw Error(l("页面已切换，请刷新浏览器", "Page changed. Refresh the browser."))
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
    throw Error(l("请输入完整网址", "Enter a full URL."))
  }
  if (!["http:", "https:"].includes(u.protocol) || u.username || u.password)
    throw Error(l("仅支持不带凭据的 HTTP 或 HTTPS 网址", "Use an HTTP or HTTPS URL without credentials."))
  return u.href
}
type Frame = NonNullable<Awaited<ReturnType<typeof browserFrame>>> & { src: string }

// Bamboo owns the browser. Only the current epoch's rendered pixels cross
// the native view. Never deliver input to a different tab or an old frame.
export function BrowserPanel(p: { chat: Conversation }) {
  if (isBundledEngine(p.chat.base()))
    return (
      <Card>
        <Text class={typography.body}>{l("此本地引擎未配备浏览器", "This local engine has no browser runtime")}</Text>
        <Text class={typography.muted}>
          {l(
            "链接可用系统浏览器打开。要在工作台内浏览，请连接已启用浏览器服务的 Bamboo。",
            "Open links in the system browser, or connect to a Bamboo host with browser support to browse inside the workbench.",
          )}
        </Text>
      </Card>
    )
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
  const dom = signal<BrowserDomSnapshot | null>(null),
    message = signal("")
  let pageView: ViewRef | undefined
  const queue: { page: BrowserState; value: BrowserInput; done?: () => void }[] = []
  let sending = false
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
    queue.length = 0
    dom.set(null)
    message.set("")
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
    if (!old || !samePage(old, next)) {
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
        frameError.set(
          l(
            "无法读取当前页面画面，请检查 Bamboo 浏览器支持并刷新。",
            "No browser frame. Check browser support on Bamboo and refresh.",
          ),
        )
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
          throw Error(
            l(
              "当前 Bamboo 的浏览器服务不可用。请检查主机上的浏览器运行环境后重试。",
              "Browser service unavailable. Check the Bamboo host and try again.",
            ),
          )
        throw error
      })
      const profile = readBrowserProfileReport(result)
      if (profile.kind !== "reported" || profile.mode !== mode)
        throw Error(l("未确认请求的浏览器账户模式，请检查当前会话", "Could not verify the requested browser profile."))
      apply(result)
      restart()
    })
  // Link confirmation belongs to a single conversation. Never silently switch the user's profile.
  effect(() => {
    const req = p.chat.browserRequest()
    if (!req || req.session !== io.ref.session || req.base !== io.ref.base || io.pending()) return
    untracked(() => {
      p.chat.browserRequest.set(null)
      void io.run(async () => {
        const url = webAddress(req.url)
        const current = await io.read<BrowserState>(endpoint, jsonBody({}, "PUT"))
        apply(current)
        restart()
        if (current.pending_dialog) throw Error(l("请先处理当前网页对话框", "Resolve the open page dialog first."))
        const next = await io.read<BrowserState>(
          endpoint + "/tabs",
          jsonBody({ expected_epoch: current.page_epoch, url }),
        )
        apply(next)
        restart()
      })
    })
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
            frameError.set(l("无法核对网页对话框，请刷新。", "Could not verify the page dialog. Refresh and retry."))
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
      io.error.set(e instanceof Error ? e.message : l("网址无效", "Invalid URL"))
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
    const page = state()
    if (!page || dom() || (!ready() && !sending) || queue.length >= 128) return
    queue.push({ page, value, done })
    if (sending) return
    sending = true
    void io.run(async () => {
      try {
        while (io.alive() && queue.length) {
          const item = queue.shift()!
          if (!samePage(item.page, state()) || state()?.pending_dialog) break
          const result = await io.read<BrowserState>(
            endpoint + "/input",
            jsonBody({ ...item.value, expected_epoch: item.page.page_epoch }),
          )
          apply(result)
          if (samePage(item.page, result)) item.done?.()
        }
      } finally {
        queue.length = 0
        sending = false
        if (io.alive()) restart()
      }
    })
  }
  const capture = (kind: "dom" | "screenshot") =>
    io.run(async () => {
      const page = state()
      if (!page || page.pending_dialog) return
      message.set("")
      const response = await io.send(endpoint + "/" + kind, { cache: "no-store" })
      const valid = () => io.alive() && samePage(page, state()) && !state()?.pending_dialog
      const reconfirm = async () => {
        if (!valid()) return false
        const latest = await io.read<BrowserState>(endpoint, { cache: "no-store" })
        if (!valid()) return false
        apply(latest)
        return valid()
      }
      if (kind === "dom") {
        const snapshot = verifiedDom(page, await response.json())
        if (await reconfirm()) dom.set(snapshot)
      } else {
        const data = await verifiedScreenshot(page, response)
        if (valid() && (await saveFile("Lotus-" + Date.now(), "jpg", data, reconfirm)) && valid())
          message.set(l("截图已保存", "Screenshot saved"))
      }
    })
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
        label={tr("browser_e19c3b9e")}
        refresh={() => void refresh()}
        pending={io.pending()}
        error={io.error() || frameError()}
      />
      <If when={!state()}>
        <Card variant="panel">
          <Text class={typography.body}>
            {l("在 Bamboo 中打开此会话的浏览器", "Open a Bamboo browser for this session")}
          </Text>
          <Text class={typography.muted}>
            {l(
              "独立模式使用隔离的账户。共享模式可使用其他会话的登录状态。",
              "An isolated profile starts separately. A shared profile can reuse sign-ins from other sessions.",
            )}
          </Text>
          <View class="flex-row gap-2">
            <Button
              id="browser-clean"
              label={l("独立浏览", "Isolated browser", "獨立瀏覽", "独立ブラウザー", "Navigation isolée", "अलग ब्राउज़र")}
              variant="primary"
              disabled={io.pending()}
              onPress={() => void open("clean")}
            />
            <Button
              id="browser-shared"
              label={tr("browser_profile_shared")}
              disabled={io.pending()}
              onPress={() => shared.set(true)}
            />
          </View>
        </Card>
        <If when={shared()}>
          <Modal
            title={l("使用共享浏览器账户？", "Use the shared browser profile?")}
            description={l(
              "此会话和其他共享会话将共用登录状态。",
              "This session will share sign-ins with other sessions on this profile.",
            )}
            action={l("使用共享账户", "Use shared profile")}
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
            {(profile().kind === "reported"
              ? state()?.storage_shared
                ? tr("browser_shared_badge")
                : l("独立", "Isolated")
              : l("未报告账户模式", "Profile unknown")) +
              "   ·   " +
              (state()?.title || state()?.url)}
          </Text>
          <IconButton
            id="browser-dom"
            icon="terminal"
            label={tr("view_dom_9d10b578")}
            disabled={io.pending() || !!dialog()}
            onPress={() => void capture("dom")}
          />
          <IconButton
            id="browser-screenshot"
            icon="download"
            label={l(
              "保存页面截图",
              "Save screenshot",
              "儲存網頁截圖",
              "スクリーンショットを保存",
              "Enregistrer la capture",
              "स्क्रीनशॉट सहेजें",
            )}
            disabled={io.pending() || !!dialog()}
            onPress={() => void capture("screenshot")}
          />
          <IconButton
            id="new-web-tab"
            icon="plus"
            label={l("新建标签页", "New tab", "新增分頁", "新しいタブ", "Nouvel onglet", "नया टैब")}
            onPress={() => act("tabs", {})}
            disabled={io.pending()}
          />
          <IconButton
            id="browser-close"
            icon="close"
            label={l("关闭浏览器会话", "Close browser session")}
            onPress={() => confirmClose.set(true)}
            disabled={io.pending()}
          />
        </View>
        <If when={!!message()}>
          <Text class={typography.muted}>{message()}</Text>
        </If>
        <If when={!!dom() && !dialog()}>
          <DialogFrame title="DOM" variant="preview" onDismiss={() => dom.set(null)}>
            <View class="shrink gap-2 rounded-2xl border border-border bg-card p-4">
              <View class="flex-row items-center">
                <Text class="min-w-0 flex-1 truncate text-sm font-medium text-foreground">
                  {"DOM  ·  " + (dom()?.title || dom()?.url)}
                </Text>
                <IconButton
                  id="close-dom"
                  icon="close"
                  label={l("关闭 DOM", "Close DOM")}
                  onPress={() => dom.set(null)}
                />
              </View>
              <Scroll class="shrink rounded-lg bg-muted">
                <View selectable>
                  <Text testID="browser-snapshot" class="p-3 font-mono text-xs text-foreground">
                    {dom()?.snapshot}
                  </Text>
                </View>
              </Scroll>
            </View>
          </DialogFrame>
        </If>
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
                      <Text class="truncate text-xs text-foreground">
                        {t().title || t().url || tr("new_tab_9c5d3416")}
                      </Text>
                    </View>
                    <IconButton
                      id={"close-tab-" + t().tab_id}
                      icon="close"
                      label={l("关闭标签页", "Close tab", "關閉分頁", "タブを閉じる", "Fermer l’onglet", "टैब बंद करें")}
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
            label={tr("back_2d1d8c1e")}
            icon="back"
            disabled={!state()?.can_go_back}
            onPress={() => act("history", { direction: "back" })}
          />
          <IconButton
            id="browser-forward"
            label={tr("forward_d681c6e2")}
            icon="next"
            disabled={!state()?.can_go_forward}
            onPress={() => act("history", { direction: "forward" })}
          />
          <IconButton
            id="browser-reload"
            label={tr("startup_reload")}
            icon="refresh"
            onPress={() => act("history", { direction: "reload" })}
          />
          <TextField
            testID="browser-url"
            variant="inline"
            accessibilityLabel={l("地址", "Address", "網址", "アドレス", "Adresse", "पता")}
            value={address()}
            onChange={(e) => {
              editing.set(true)
              address.set(e.value)
            }}
            onSubmit={go}
          />
          <IconButton id="browser-go" icon="next" label={tr("open_c771248e")} onPress={go} />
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
            focusable
            ref={(node) => {
              pageView = node
            }}
            captureKeys="all"
            accessibilityLabel={tr("page_keyboard_input_98214c0a")}
            onPress={(e) => {
              pageView?.focus()
              input({ kind: "click", ...xy(e.position.x, e.position.y) })
            }}
            onKeyDown={(e) => {
              const v = keyInput(e)
              if (v) input(v)
            }}
            onContextMenu={(e) => input({ kind: "click", button: "right", ...xy(e.position.x, e.position.y) })}
            onAuxClick={(e) => {
              if (e.button === "middle") input({ kind: "click", button: "middle", ...xy(e.position.x, e.position.y) })
            }}
            onWheel={(e) =>
              input({
                kind: "scroll",
                ...xy(e.position.x, e.position.y),
                delta_y: Math.round(e.delta.y * (e.deltaMode === "lines" ? 32 : 1)),
                delta_x: Math.round(e.delta.x),
              })
            }
          >
            <If
              when={!!frame()}
              else={
                <Text class="p-2 text-xs text-muted-foreground">{l("正在等待页面…", "Waiting for the page…")}</Text>
              }
            >
              <Image src={frame()?.src ?? ""} class="h-full w-full" style={{ objectFit: "fill" }} />
            </If>
          </View>
        </View>
        <View class="flex-row items-center gap-1">
          <TextField
            testID="browser-type"
            variant="inline"
            placeholder={l("输入到选中的网页控件", "Type into the selected field")}
            value={typing()}
            onChange={(e) => typing.set(e.value)}
          />
          <Button
            compact
            id="browser-write"
            label={tr("usage_input")}
            disabled={!ready() || !typing()}
            onPress={() => input({ kind: "type", text: typing() }, () => typing.set(""))}
          />
          <Button
            compact
            id="browser-enter"
            label={l("回车", "Enter")}
            disabled={!ready()}
            onPress={() => input({ kind: "key", key: "Enter" })}
          />
        </View>
        <If when={dialog()?.status === "pending"}>
          <Modal
            title={dialogSourceOrigin(dialog()?.url ?? "", tr("web_alert_f078f281"))}
            description={dialog()?.message}
            action={tr("ok_fac2a67a")}
            cancel={() => respond(false)}
            confirm={() => respond(true)}
            disabled={io.pending()}
          >
            <Button
              compact
              id="refresh-dialog"
              label={l("重新检查网页提示", "Check dialog again")}
              disabled={io.pending()}
              onPress={() => void refresh()}
            />
            <If when={!!dialog()?.message_truncated}>
              <Text class={typography.muted}>
                {l("网页提示过长，当前仅显示部分内容。", "This page dialog is truncated.")}
              </Text>
            </If>
            <If when={dialog()?.type === "prompt"}>
              <TextField
                testID="browser-dialog-input"
                variant="textarea"
                disabled={io.pending()}
                class="h-20 p-2"
                value={prompt()?.value ?? dialog()?.default_value ?? ""}
                onChange={(e) => {
                  const d = dialog()
                  if (d?.type === "prompt") prompt.set({ id: d.dialog_id, value: limitPromptText(e.value) })
                }}
              />
              <If when={!!dialog()?.default_value_truncated}>
                <Text class={typography.muted}>
                  {l(
                    "仅显示前 4096 个字符。不修改即可保留完整原值。",
                    "Only the first 4096 characters are shown. Leave unchanged to keep the original.",
                  )}
                </Text>
              </If>
            </If>
          </Modal>
        </If>
        <If when={confirmClose()}>
          <Modal
            title={l("关闭浏览器会话？", "Close browser session?")}
            description={l("这会关闭当前会话的所有浏览器标签页。", "This closes every browser tab in this session.")}
            action={tr("discussion_guest_close")}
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
