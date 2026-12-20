import { product } from "./Product"
import { browserText } from "./BrowserLabels"
import { BrowserTabs, BrowserToolbar, type PanelControls } from "./BrowserToolbar"
import { BrowserManagement } from "./BrowserManagement"
import { browserTarget } from "./BrowserBridge"
import { browserAccess, browserEnabled } from "./Transport"
import { localize as l, text as tr } from "./preferences"
import {
  Button,
  Card,
  DialogFrame,
  IconButton,
  Modal,
  PaneHeading,
  TextField,
  TextInputSurface,
  typography,
} from "../lotus-kit"
import {
  cleanup,
  computed,
  effect,
  untracked,
  Clipboard,
  type KeyEvent,
  Image,
  lifecycle,
  pixelRatio,
  Scroll,
  signal,
  Text,
  View,
} from "nsh"
import { dialogSourceOrigin, limitPromptText } from "../../src/lib/browserDialog"
import { saveFile } from "./nativeExport"
import { keyInput, samePage, verifiedDom, verifiedScreenshot } from "./BrowserTools"
import type { BrowserState, BrowserInput, BrowserDomSnapshot } from "../../src/services/browser/types"
import { readBrowserProfileReport } from "../../src/services/browser/profileMode"
import type { Conversation } from "./conversation"
import { BambooResponseError, request } from "./BambooSession"
import { settledBrowserImage } from "./BrowserPresentation"
import { browserViewportForPane } from "../../src/lib/browserViewport"
import { PanelError, withPanel, jsonBody, safeId, requireRecord } from "./WorkbenchParts"

// The final close waits for Chromium to flush the shared profile. Bamboo
// allows 35 seconds to confirm exit before declaring the writer unavailable.
const browserLifecycleTimeout = 45_000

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
  if (epoch !== state.page_epoch || (state.active_tab_id ?? "") !== tab) throw Error(browserText("pageChanged"))
  requireRecord(
    width > 0 &&
      height > 0 &&
      state.viewport?.width === width &&
      state.viewport.height === height &&
      seq > after &&
      response.headers.get("content-type")?.split(";")[0] === "image/jpeg",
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
    throw Error(browserText("fullURL"))
  }
  if (!["http:", "https:"].includes(u.protocol) || u.username || u.password) throw Error(browserText("noCredentials"))
  return u.href
}
type Frame = NonNullable<Awaited<ReturnType<typeof browserFrame>>> & { src: string }

// Bamboo owns the browser. Only the current epoch's rendered pixels cross
// the native view. Never deliver input to a different tab or an old frame.
type PanelProps = PanelControls & { chat: Conversation; width: number }
export function BrowserPanel(p: PanelProps) {
  return (
    <If
      when={browserEnabled(p.chat.base())}
      else={
        <View class="min-h-0 flex-1">
          <View class="h-10 flex-row items-center border-b border-border bg-muted px-2">
            <Text class="min-w-0 flex-1 truncate px-2 text-xs font-medium text-foreground">
              {tr("browser_e19c3b9e")}
            </Text>
            {p.switcher}
            {p.controls}
          </View>
          <Scroll class="min-h-0 flex-1">
            <View class="p-4">
              <Card>
                <Text class={typography.body}>{browserText("noRuntime")}</Text>
                <Text class={typography.muted}>{browserText("runtimeAdvice")}</Text>
              </Card>
            </View>
          </Scroll>
        </View>
      }
    >
      <BrowserSurface {...p} />
    </If>
  )
}
function BrowserSurface(p: PanelProps) {
  const io = withPanel(p.chat),
    endpoint = io.root + "browser/sessions/" + safeId(io.ref.session)
  const state = signal<BrowserState | null>(null),
    frame = signal<Frame | null>(null)
  const address = signal(""),
    composing = signal(false),
    bounds = signal({ width: 1, height: 1 }),
    editing = signal(false),
    resizing = signal(false),
    managing = signal(false),
    shared = signal(false)
  const prompt = signal<{ id: string; value: string } | undefined>(undefined),
    confirmClose = signal(false),
    frameError = signal("")
  const dom = signal<BrowserDomSnapshot | null>(null),
    message = signal("")
  type Edit = BrowserInput | { kind: "copy" } | { kind: "paste" }
  const queue: { page: BrowserState; value: Edit; focus: number }[] = []
  let clipboardTask: AbortController | undefined
  let focus = 0
  function leavePage() {
    focus++
    clipboardTask?.abort()
  }
  // AppKit may deliver the activating shortcut while the window is
  // inactive. Revoke every pending edit when the app loses activation.
  effect(() => {
    if (lifecycle() !== "active") leavePage()
  })
  let sending = false
  let nextStateRead = 0
  let version = 0,
    timer: ReturnType<typeof setTimeout> | undefined,
    abort: AbortController | undefined
  let settleTimer: ReturnType<typeof setTimeout> | undefined
  let settleRequest: AbortController | undefined
  const cancelStill = () => {
    clearTimeout(settleTimer)
    settleRequest?.abort()
    settleRequest = undefined
  }
  // Keep the last verified frame proportional while the new viewport is in flight.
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
    cancelStill()
    queue.length = 0
    leavePage()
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
    if (!io.alive()) return
    requireRecord(
      !!next &&
        typeof next.url === "string" &&
        Number.isSafeInteger(next.page_epoch) &&
        next.page_epoch >= 0 &&
        (!next.tabs ||
          (Array.isArray(next.tabs) && next.tabs.every((t) => t && typeof t.tab_id === "string" && t.tab_id))),
    )
    const old = state()
    if (
      !old ||
      !samePage(old, next) ||
      old.viewport?.width !== next.viewport?.width ||
      old.viewport?.height !== next.viewport?.height ||
      old.device_scale_factor !== next.device_scale_factor
    ) {
      clear()
      composing.set(false)
    }
    if (old?.pending_dialog?.dialog_id !== next.pending_dialog?.dialog_id) prompt.set(undefined)
    if (old?.active_tab_id !== next.active_tab_id) editing.set(false)
    if (!editing()) address.set(next.url)
    state.set(next)
    p.chat.browserAttached.set(true)
  }
  function display(image: Omit<Frame, "src">) {
    const previous = frame()
    const next = { ...image, src: URL.createObjectURL(image.blob) }
    frame.set(next)
    if (previous) URL.revokeObjectURL(previous.src)
    return next
  }
  function settle(id: number, page: BrowserState, first: Frame) {
    const active = () =>
      io.alive() &&
      id === version &&
      !io.pending() &&
      !frameError() &&
      lifecycle() !== "background" &&
      frame() === first &&
      samePage(page, state()) &&
      !state()?.pending_dialog
    settleTimer = setTimeout(async () => {
      if (!active()) return
      const controller = new AbortController()
      settleRequest = controller
      const init = { cache: "no-store", signal: controller.signal } as const
      try {
        const still = await settledBrowserImage(
          page,
          first,
          active,
          () => io.send(endpoint + "/screenshot", init, 4500),
          () => io.read<BrowserState>(endpoint, init, 4500),
        )
        if (still && active()) display({ ...first, blob: still })
      } catch {
        // Without screenshot support the regular frame stream remains authoritative.
      } finally {
        if (settleRequest === controller) settleRequest = undefined
      }
    }, 520)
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
        const first = !frame()
        cancelStill()
        const painted = display(image)
        frameError.set("")
        if (first) settle(id, current, painted)
      } finally {
        clearTimeout(deadline)
      }
    } catch {
      if (id === version && io.alive()) {
        if (state()?.pending_dialog) state.set({ ...state()!, pending_dialog: null })
        frameError.set(browserText("readFailed"))
        return
      }
    } finally {
      if (id === version && io.alive() && !frameError()) timer = setTimeout(() => void poll(id), next)
    }
  }
  const restart = () => {
    cancelStill()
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
  // Maximizing the dock and switching tools remount this surface. Read a
  // previously attached page again, without creating or changing a profile.
  if (p.chat.browserAttached() && !p.chat.browserRequest()) void refresh()
  const open = (mode: "clean" | "shared") =>
    io.run(async () => {
      const result = await io
        .read<BrowserState>(endpoint, jsonBody({ profile_mode: mode }, "PUT"), browserLifecycleTimeout)
        .catch((error) => {
          if (error instanceof BambooResponseError && error.status === 503)
            throw new PanelError(() => browserText("unavailable"))
          throw error
        })
      const profile = readBrowserProfileReport(result)
      if (profile.kind !== "reported" || profile.mode !== mode)
        throw new PanelError(() => browserText("unknownRequest"))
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
        const current = await io.read<BrowserState>(endpoint, jsonBody({}, "PUT"), browserLifecycleTimeout)
        apply(current)
        restart()
        if (current.pending_dialog) throw Error(browserText("dismissDialog"))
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
      if (path === "viewport") resizing.set(true)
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
            frameError.set(browserText("checkDialog"))
          }
        }
        throw error
      } finally {
        if (path === "viewport") resizing.set(false)
      }
    })
  }
  const go = () => {
    try {
      const url = webAddress(address())
      editing.set(false)
      act("navigate", { url })
    } catch (e) {
      io.error.set(e instanceof Error ? e.message : browserText("badURL"))
    }
  }
  const ready = () =>
    !!frame() &&
    !frameError() &&
    !io.pending() &&
    !state()?.pending_dialog &&
    frame()?.width === state()?.viewport?.width &&
    frame()?.height === state()?.viewport?.height &&
    frame()?.epoch === state()?.page_epoch &&
    frame()?.tab === (state()?.active_tab_id ?? "")
  const canFit = () =>
    ready() &&
    !composing() &&
    !managing() &&
    !confirmClose() &&
    !state()?.native_view_id &&
    bounds().width >= 160 &&
    bounds().height >= 120
  // Only the desktop supervisor can authorize tracking the pane on the
  // bundled engine. A remote or older engine still needs an explicit Fit.
  const paneTarget = computed(() => {
    const tab = state()?.active_tab_id
    if (!tab || !browserAccess(io.ref.base) || !canFit() || dom() || editing() || lifecycle() === "background")
      return ""
    const { width, height } = bounds()
    return JSON.stringify([tab, width, height, pixelRatio()])
  })
  let fitted = ""
  let resize: ReturnType<typeof setTimeout> | undefined
  cleanup(() => clearTimeout(resize))
  effect(() => {
    const next = paneTarget()
    clearTimeout(resize)
    if (!next || next === fitted) return
    resize = setTimeout(() => {
      if (!io.alive() || next !== paneTarget() || sending) return
      // A capped or rejected size must not create a loop on each frame.
      fitted = next
      fit()
    }, 180)
  })
  function caret() {
    const page = state(),
      point = page?.text_caret
    if (
      !page ||
      !point ||
      ![point.x, point.y, point.height].every(Number.isFinite) ||
      point.x < 0 ||
      point.y < 0 ||
      point.height <= 0 ||
      point.x > page.viewport.width ||
      point.y > page.viewport.height ||
      point.height > page.viewport.height
    )
      return undefined
    const scale = surface().height / page.viewport.height
    return { x: (point.x * surface().width) / page.viewport.width, y: point.y * scale, height: point.height * scale }
  }
  function keyboard(e: KeyEvent) {
    const key = e.key.toLowerCase()
    if (e.modifiers.platform && !e.modifiers.alt && !e.modifiers.control) {
      if (key === "c" && !e.modifiers.shift) return input({ kind: "copy" })
      if (key === "v") return input({ kind: "paste" })
    }
    const v = keyInput(e)
    if (v) input(v)
  }
  const input = (value: Edit) => {
    const page = state()
    if (!page || dom() || (!ready() && !sending) || queue.length >= 128) return
    queue.push({ page, value, focus })
    if (sending) return
    sending = true
    void io.run(async () => {
      try {
        while (io.alive() && queue.length) {
          const item = queue.shift()!
          if (!samePage(item.page, state()) || state()?.pending_dialog) break
          // Serialize shortcuts with selection and cursor changes, including
          // a paste immediately following a copy on a slow browser host.
          let edit = item.value
          const bridge = browserAccess(io.ref.base)
          const current = () =>
            io.alive() &&
            samePage(item.page, state()) &&
            item.page.url === state()?.url &&
            !state()?.pending_dialog &&
            item.focus === focus &&
            !dom() &&
            !managing() &&
            !confirmClose() &&
            lifecycle() !== "background"
          if (edit.kind === "copy") {
            if (!bridge || !current()) continue
            const task = new AbortController()
            clipboardTask = task
            const result = await bridge(
              io.ref.session,
              item.page,
              { action: "copy" },
              p.chat.preferences.prefs().locale,
              task.signal,
            )
            if (
              !task.signal.aborted &&
              current() &&
              browserAccess(io.ref.base) === bridge &&
              result.ok &&
              "text" in result &&
              result.text
            )
              await Clipboard.writeText(result.text)
            clipboardTask = undefined
            continue
          }
          if (edit.kind === "paste") {
            if (!current()) continue
            const text = await Clipboard.readText()
            if (!text || !current() || browserAccess(io.ref.base) !== bridge) continue
            edit = { kind: "type", text }
          }
          const result = await io.read<BrowserState>(
            endpoint + "/input",
            jsonBody({ ...edit, expected_epoch: item.page.page_epoch }),
          )
          apply(result)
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
        if (valid() && (await saveFile(product() + "-" + Date.now(), "jpg", data, reconfirm)) && valid())
          message.set(browserText("saved"))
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
  function fit() {
    if (!canFit()) return
    const page = state()!
    const target = browserViewportForPane(bounds(), page.device_scale_factor === undefined ? undefined : pixelRatio())
    if (
      target.width !== page.viewport?.width ||
      target.height !== page.viewport?.height ||
      target.device_scale_factor !== page.device_scale_factor
    )
      act("viewport", { ...target })
  }
  return (
    <View class="min-h-0 flex-1">
      <BrowserTabs
        page={state()}
        switcher={p.switcher}
        controls={p.controls}
        pending={io.pending()}
        onActivate={(tab_id) => act("tabs/activate", { tab_id })}
        onClose={(tab_id) => act("tabs/close", { tab_id })}
        onAdd={() => act("tabs", {})}
      />
      <If when={!state()}>
        <Scroll class="min-h-0 flex-1">
          <View class="gap-2 p-4">
            <PaneHeading
              label={tr("browser_profile_label")}
              refresh={() => void refresh()}
              pending={io.pending()}
              error={io.error() || frameError()}
            />
            <Card variant="panel">
              <Text class={typography.body}>{browserText("open")}</Text>
              <Text class={typography.muted}>{browserText("separation")}</Text>
              <View class={p.width < 430 ? "gap-2" : "flex-row flex-wrap gap-2"}>
                <Button
                  id="browser-clean"
                  label={l(
                    "独立浏览",
                    "Isolated browser",
                    "獨立瀏覽",
                    "独立ブラウザー",
                    "Navigation isolée",
                    "अलग ब्राउज़र",
                  )}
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
          </View>
        </Scroll>
        <If when={shared()}>
          <Modal
            title={browserText("shareConfirm")}
            description={browserText("shareWarning")}
            action={browserText("useShared")}
            cancel={() => shared.set(false)}
            confirm={() => {
              shared.set(false)
              void open("shared")
            }}
          />
        </If>
      </If>
      <If when={!!state()}>
        <BrowserToolbar
          page={state()!}
          width={p.width}
          address={address()}
          onChange={(value) => {
            editing.set(true)
            address.set(value)
          }}
          go={go}
          history={(direction) => act("history", { direction })}
          pending={io.pending()}
          canFit={canFit()}
          onFit={fit}
          onRefresh={() => void refresh()}
          onCapture={(kind) => void capture(kind)}
          onEnd={() => confirmClose.set(true)}
        >
          <If when={!!browserAccess(io.ref.base) && ready() && !!browserTarget(io.ref.session, state())}>
            <BrowserManagement
              session={io.ref.session}
              page={state()!}
              locale={p.chat.preferences.prefs().locale}
              bridge={browserAccess(io.ref.base)!}
              onOpenChange={(open) => managing.set(open)}
              read={(signal) => io.read<BrowserState>(endpoint, { cache: "no-store", signal })}
            />
          </If>
        </BrowserToolbar>
        <If when={!!io.error() || !!frameError()}>
          <View class="flex-row items-center gap-1 border-b border-border px-2">
            <Text testID="panel-error" class="min-w-0 flex-1 text-sm text-destructive">
              {io.error() || frameError()}
            </Text>
            <IconButton
              id="reload-pane"
              icon="refresh"
              label={tr("browser_profile_refresh")}
              onPress={() => void refresh()}
              disabled={io.pending()}
            />
          </View>
        </If>
        <If when={!!message()}>
          <Text class="px-2 py-1 text-xs text-muted-foreground">{message()}</Text>
        </If>
        <If when={!!dom() && !dialog()}>
          <DialogFrame title="DOM" variant="preview" onDismiss={() => dom.set(null)}>
            <View class="shrink gap-2 rounded-2xl border border-border bg-card p-4">
              <View class="flex-row items-center">
                <Text class="min-w-0 flex-1 truncate text-sm font-medium text-foreground">
                  {"DOM  ·  " + (dom()?.title || dom()?.url)}
                </Text>
                <IconButton id="close-dom" icon="close" label={browserText("closeDOM")} onPress={() => dom.set(null)} />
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
        <View
          testID="browser-viewport"
          class="min-h-0 flex-1 items-center justify-center overflow-hidden bg-muted"
          onLayout={(e) => {
            const { width, height } = e.bounds.size
            bounds.set({ width: Math.max(1, Math.floor(width)), height: Math.max(1, Math.floor(height)) })
          }}
        >
          <TextInputSurface
            id="browser-surface"
            label={tr("page_keyboard_input_98214c0a")}
            width={surface().width}
            height={surface().height}
            context={JSON.stringify([state()?.active_tab_id, state()?.page_epoch, state()?.pending_dialog?.dialog_id])}
            caret={caret()}
            onLeave={leavePage}
            onComposing={(active) => composing.set(active)}
            onPress={(point) => input({ kind: "click", ...xy(point.x, point.y) })}
            onText={(text) => input({ kind: "type", text })}
            onKey={keyboard}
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
            <If when={!!frame()} else={<Text class="p-2 text-xs text-muted-foreground">{browserText("waiting")}</Text>}>
              <Image
                testID="browser-frame"
                src={frame()?.src ?? ""}
                class="h-full w-full"
                style={{ objectFit: "fill" }}
              />
            </If>
          </TextInputSurface>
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
              label={browserText("recheck")}
              disabled={io.pending()}
              onPress={() => void refresh()}
            />
            <If when={!!dialog()?.message_truncated}>
              <Text class={typography.muted}>{browserText("truncated")}</Text>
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
                <Text class={typography.muted}>{browserText("promptLimit")}</Text>
              </If>
            </If>
          </Modal>
        </If>
        <If when={confirmClose()}>
          <Modal
            title={browserText("confirmEnd")}
            description={browserText("closeAll")}
            action={tr("discussion_guest_close")}
            danger
            cancel={() => confirmClose.set(false)}
            confirm={() => {
              confirmClose.set(false)
              void io.run(async () => {
                await io.read(endpoint, { method: "DELETE" }, browserLifecycleTimeout)
                clear()
                if (io.alive()) p.chat.browserAttached.set(false)
                state.set(null)
              })
            }}
          />
        </If>
      </If>
    </View>
  )
}
