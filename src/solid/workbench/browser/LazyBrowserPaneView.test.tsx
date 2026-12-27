import { createSignal, Show } from "solid-js"
import { render, type ComponentProps } from "@solidjs/web"
import { afterEach, beforeEach, expect, it, vi } from "vitest"
import { uiText } from "@shared/i18n/text"
import { createLazyBrowserSession, LazyBrowserPaneView } from "./LazyBrowserPaneView"
import type { BrowserPaneView } from "./BrowserPane"
import { settleBrowser } from "./browserSessionTestHarness"

type Runtime = ReturnType<typeof createLazyBrowserSession>
let runtime: Runtime
type Module = { BrowserPaneView: typeof BrowserPaneView }
type Request = { loadView: () => Promise<Module>; sessionId: string }
let host: HTMLDivElement
let dispose: () => void
let change: (request: Request | null) => void
const actions = { openDefault: vi.fn(), openProfile: vi.fn(), closeProfile: vi.fn(), requestEntryOpen: vi.fn() }
const browser = { ...actions, hasPendingDialog: () => false } as unknown as ComponentProps<typeof BrowserPaneView>["browser"]
const show = (loadView: Request["loadView"], sessionId = "a") => settleBrowser(() => change({ loadView, sessionId }))
const content = vi.fn((props: ComponentProps<typeof BrowserPaneView>) => <p>Browser {props.sessionId}</p>)

const createSession = vi.fn(() => browser)

beforeEach(() => {
  host = document.body.appendChild(document.createElement("div"))
  const [request, setRequest] = createSignal<Request | null>(null)
  change = setRequest
  dispose = render(() => {
    runtime = createLazyBrowserSession(() => request()?.sessionId ?? null, () => !!request(), async () => ({
      ...await request()!.loadView(), createBrowserSession: createSession,
    }))
    return <Show when={request()}>{(current) => (
      <LazyBrowserPaneView sessionId={current().sessionId} active runtime={runtime} />
    )}</Show>
  }, host)
})
afterEach(() => {
  dispose()
  host.remove()
  vi.restoreAllMocks()
  vi.clearAllMocks()
})
const noActions = () => { for (const fn of Object.values(actions)) expect(fn).not.toHaveBeenCalled() }

it("keeps a visible loading state without creating or closing a browser", async () => {
  const loader = vi.fn(() => new Promise<Module>(() => {}))
  await show(loader)
  expect(host.querySelector('[role="status"]')?.textContent).toBe(uiText("loading_4927a53b"))
  expect(loader).toHaveBeenCalledTimes(1); expect(content).not.toHaveBeenCalled(); noActions()
})

it("renders current chat props rather than the chat that began a delayed import", async () => {
  let finish!: (module: Module) => void
  const loader = vi.fn(() => new Promise<Module>((resolve) => { finish = resolve }))
  await show(loader, "a")
  runtime.requestEntryOpen("a", () => true)
  await show(loader, "b")
  await settleBrowser(async () => finish({ BrowserPaneView: content }))
  expect(host.textContent).toBe("Browser b"); expect(loader).toHaveBeenCalledTimes(1); noActions()
})

it("contains a failed chunk and retries only loading on explicit user intent", async () => {
  vi.spyOn(console, "error").mockImplementation(() => {})
  const loader = vi.fn<() => Promise<Module>>().mockRejectedValueOnce(new Error("synthetic chunk failure")).mockResolvedValue({ BrowserPaneView: content })
  await show(loader)
  expect(host.querySelector('[role="alert"]')?.textContent).toContain(uiText("browser_view_load_failed"))
  expect(loader).toHaveBeenCalledTimes(1); noActions()
  await settleBrowser(async () => host.querySelector<HTMLButtonElement>("button")!.click())
  expect(host.textContent).toBe("Browser a"); expect(loader).toHaveBeenCalledTimes(2); noActions()
})

it("does not render a late loaded view after the pane is dismissed", async () => {
  let finish!: (module: Module) => void
  await show(() => new Promise<Module>((resolve) => { finish = resolve }))
  runtime.requestEntryOpen("a", () => true)
  await settleBrowser(() => change(null))
  await settleBrowser(async () => finish({ BrowserPaneView: content }))
  expect(host.textContent).toBe(""); expect(content).not.toHaveBeenCalled(); noActions()
})

it("uses one controller and delivers only the current entry click across the initial download", async () => {
  let finish!: (module: Module) => void
  const loader = vi.fn(() => new Promise<Module>(resolve => { finish = resolve }))
  expect(runtime.browser()).toBeUndefined()
  expect(createSession).not.toHaveBeenCalled()
  await show(loader)
  const superseded = vi.fn(), admitted = vi.fn()
  runtime.requestEntryOpen("a", () => true, superseded)
  runtime.requestEntryOpen("a", () => true, admitted)
  await settleBrowser(() => finish({ BrowserPaneView: content }))
  expect(superseded).not.toHaveBeenCalled()
  expect(admitted).toHaveBeenCalledTimes(1)
  expect(actions.requestEntryOpen).toHaveBeenCalledExactlyOnceWith("a")
  await settleBrowser(() => change(null))
  await show(loader, "b")
  expect(loader).toHaveBeenCalledTimes(1)
  expect(createSession).toHaveBeenCalledTimes(1)
  expect(host.textContent).toBe("Browser b")
  expect(actions.requestEntryOpen).toHaveBeenCalledTimes(1)
})

it("drops a superseded entry in the same session", async () => {
  let finish!: (module: Module) => void
  await show(() => new Promise<Module>(resolve => { finish = resolve }))
  runtime.requestEntryOpen("a", () => false)
  await settleBrowser(() => finish({ BrowserPaneView: content }))
  expect(runtime.browser()).toBe(browser)
  noActions()
})

it("drops an entry when its download fails and retries the read only", async () => {
  let reject!: (error: Error) => void
  const loader = vi.fn<() => Promise<Module>>()
    .mockImplementationOnce(() => new Promise((_resolve, fail) => { reject = fail }))
    .mockResolvedValue({ BrowserPaneView: content })
  await show(loader)
  runtime.requestEntryOpen("a", () => true)
  await settleBrowser(() => reject(new Error("download failed")))
  expect(createSession).not.toHaveBeenCalled()
  await settleBrowser(() => host.querySelector<HTMLButtonElement>("button")!.click())
  expect(runtime.browser()).toBe(browser)
  noActions()
})

it("does not create a controller if the shell was disposed during import", async () => {
  let finish!: (module: Module) => void
  await show(() => new Promise<Module>(resolve => { finish = resolve }))
  runtime.requestEntryOpen("a", () => true)
  dispose()
  dispose = () => {}
  await settleBrowser(() => finish({ BrowserPaneView: content }))
  expect(createSession).not.toHaveBeenCalled()
  noActions()
})
