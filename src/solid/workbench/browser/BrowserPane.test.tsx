import { createSignal } from "solid-js"
import { render } from "@solidjs/web"
import { afterEach, beforeEach, expect, it, vi } from "vitest"
import { browserService } from "@services/browser/BrowserService"
import { ApiError } from "@services/api"
import { FileOperationsService } from "@/shared/services/FileOperationsService"
import { BrowserPane } from "./BrowserPane"
import { settleBrowser } from "./browserSessionTestHarness"

vi.mock("@lucide/solid", () => {
  // Vitest externalizes the icon module as server JSX. Keep the DOM fixture
  // on client elements. The built browser cases exercise the real icons.
  const Icon = () => <svg aria-hidden="true" />
  return { ArrowLeft: Icon, ArrowRight: Icon, Camera: Icon, Code2: Icon, ArrowUpRight: Icon, Ellipsis: Icon, CircleUserRound: Icon, Cookie: Icon, Puzzle: Icon, Trash2: Icon, Globe2: Icon, LoaderCircle: Icon, RefreshCw: Icon, X: Icon }
})

vi.mock("@services/browser/BrowserService", () => ({
  browserService: {
    open: vi.fn(),
    get: vi.fn(),
    frame: vi.fn(),
    screenshot: vi.fn(),
    createTab: vi.fn(),
    activateTab: vi.fn(),
    closeTab: vi.fn(),
    respondDialog: vi.fn(),
    input: vi.fn(),
  },
}))

vi.mock("@/shared/services/FileOperationsService", () => ({
  FileOperationsService: { saveBinaryFile: vi.fn() },
}))

let dispose: () => void
let show: (sessionId: string, active?: boolean) => Promise<void>
let host: HTMLDivElement

beforeEach(async () => {
  vi.mocked(browserService.open).mockResolvedValue({
    page_epoch: 1,
    frame_seq: 0,
    url: "https://example.test/",
    title: "Example",
    viewport: { width: 640, height: 480 },
    can_go_back: false,
    can_go_forward: false,
  })
  vi.mocked(browserService.get).mockResolvedValue({
    page_epoch: 1,
    frame_seq: 0,
    url: "https://example.test/",
    title: "Example",
    viewport: { width: 640, height: 480 },
    can_go_back: false,
    can_go_forward: false,
  })
  vi.mocked(browserService.frame).mockImplementation(() => new Promise(() => {}))
  vi.mocked(browserService.screenshot).mockResolvedValue({
    page_epoch: 1,
    blob: { arrayBuffer: async () => Uint8Array.of(0xff, 0xd8, 0xff).buffer } as Blob,
  })
  vi.mocked(FileOperationsService.saveBinaryFile).mockResolvedValue({ filename: "browser-screenshot.jpg", success: true })
  host = document.body.appendChild(document.createElement("div"))
  const [scope, setScope] = createSignal({ sessionId: "sid", active: true })
  show = (sessionId, active = true) => settleBrowser(() => setScope({ sessionId, active }))
  await settleBrowser(() => {
    dispose = render(() => <BrowserPane sessionId={scope().sessionId} active={scope().active} />, host)
  })
})

afterEach(() => {
  dispose()
  host.remove()
  vi.resetAllMocks()
})

it("saves a Bamboo screenshot through the platform file service", async () => {
  await settleBrowser(async () => host.querySelector<HTMLButtonElement>('button[aria-label="保存网页截图"]')?.click())

  expect(browserService.screenshot).toHaveBeenCalledWith("sid", expect.any(AbortSignal))
  expect(FileOperationsService.saveBinaryFile).toHaveBeenCalledWith(
    Uint8Array.of(0xff, 0xd8, 0xff),
    [{ name: "JPEG 图像", extensions: ["jpg"] }],
    expect.stringMatching(/^browser-screenshot-\d+\.jpg$/),
  )
  expect(host.querySelector('[role="alert"]')).toBeNull()
})

it("surfaces a native save failure but treats dialog cancellation as cancellation", async () => {
  vi.mocked(FileOperationsService.saveBinaryFile).mockResolvedValueOnce({
    filename: "",
    success: false,
    error: "permission denied",
  })
  await settleBrowser(async () => host.querySelector<HTMLButtonElement>('button[aria-label="保存网页截图"]')?.click())
  expect(host.querySelector('[role="alert"]')?.textContent).toContain("保存截图失败")

  vi.mocked(FileOperationsService.saveBinaryFile).mockResolvedValueOnce({
    filename: "",
    success: false,
    error: "User cancelled save operation",
  })
  await settleBrowser(async () => host.querySelector<HTMLButtonElement>('button[aria-label="保存网页截图"]')?.click())
  expect(host.querySelector('[role="alert"]')).toBeNull()
})

it("clears save errors on chat switch and ignores a previous chat's delayed failure", async () => {
  vi.mocked(FileOperationsService.saveBinaryFile).mockResolvedValueOnce({
    filename: "",
    success: false,
    error: "permission denied",
  })
  await settleBrowser(async () => host.querySelector<HTMLButtonElement>('button[aria-label="保存网页截图"]')?.click())
  expect(host.querySelector('[role="alert"]')?.textContent).toContain("保存截图失败")

  await show("second-chat")
  expect(host.querySelector('[role="alert"]')).toBeNull()

  let finishSave!: (result: { filename: string; success: boolean; error: string }) => void
  vi.mocked(FileOperationsService.saveBinaryFile).mockImplementationOnce(() => new Promise((resolve) => {
    finishSave = resolve
  }))
  await settleBrowser(async () => host.querySelector<HTMLButtonElement>('button[aria-label="保存网页截图"]')?.click())
  expect(FileOperationsService.saveBinaryFile).toHaveBeenCalledTimes(2)

  await show("third-chat")
  await settleBrowser(async () => finishSave({ filename: "", success: false, error: "permission denied" }))
  expect(host.querySelector('[role="alert"]')).toBeNull()
})

it("focuses a pending prompt while letting app controls keep focus and keyboard input", async () => {
  const pending = {
    page_epoch: 8, frame_seq: 1, active_tab_id: "tab-a",
    url: "https://example.test/", title: "Example",
    viewport: { width: 640, height: 480 }, can_go_back: false, can_go_forward: false,
    pending_dialog: {
      dialog_id: "a".repeat(24), tab_id: "tab-a", page_epoch: 8,
      url: "javascript:untrusted()", type: "prompt" as const,
      message: "Enter a value", message_truncated: false,
      default_value: "shown prefix", default_value_truncated: true,
      expires_at_ms: Date.now() + 30_000, status: "pending" as const,
    },
  }
  vi.mocked(browserService.open).mockResolvedValueOnce(pending)
  vi.mocked(browserService.get).mockResolvedValue(pending)
  await show("prompt-chat")

  const modal = host.querySelector<HTMLDivElement>('[role="dialog"]')!
  expect(modal.textContent).toContain("来自 未知网页")
  const prompt = host.querySelector<HTMLTextAreaElement>('textarea[aria-label="弹窗输入"]')!
  const accept = Array.from(modal.querySelectorAll("button")).find((button) => button.textContent === "确定")!
  expect(document.activeElement).toBe(prompt)
  expect(modal.getAttribute("aria-modal")).toBe("false")
  expect(host.querySelector<HTMLButtonElement>('button[aria-label="查看 DOM"]')?.disabled).toBe(true)
  expect(host.querySelector<HTMLButtonElement>('button[aria-label="保存网页截图"]')?.disabled).toBe(true)
  expect(host.querySelector<HTMLInputElement>('input[aria-label="网页地址"]')?.disabled).toBe(true)
  const browserInput = host.querySelector<HTMLTextAreaElement>('textarea[aria-label="网页键盘输入"]')!
  expect(browserInput.disabled).toBe(true)

  const tab = new KeyboardEvent("keydown", { key: "Tab", bubbles: true, cancelable: true })
  await settleBrowser(async () => {
    accept.focus()
    accept.dispatchEvent(tab)
  })
  expect(tab.defaultPrevented).toBe(false)

  const outside = document.body.appendChild(document.createElement("textarea"))
  outside.setAttribute("aria-label", "消息")
  await settleBrowser(async () => outside.focus())
  const typed = new KeyboardEvent("keydown", { key: "a", bubbles: true, cancelable: true })
  outside.dispatchEvent(typed)
  expect(document.activeElement).toBe(outside)
  expect(typed.defaultPrevented).toBe(false)
  await settleBrowser(async () => browserInput.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })))
  expect(browserService.input).not.toHaveBeenCalled()

  vi.mocked(browserService.get).mockResolvedValueOnce({ ...pending, pending_dialog: undefined })
  await show("another-chat")
  expect(document.activeElement).toBe(outside)
  outside.remove()
})

it("clears the dialog overlay after a transient state failure when the model answers it", async () => {
  const current = {
    page_epoch: 8, frame_seq: 1, active_tab_id: "tab-a",
    url: "https://example.test/", title: "Example",
    viewport: { width: 640, height: 480 }, can_go_back: false, can_go_forward: false,
  }
  const pending = {
    ...current,
    pending_dialog: {
      dialog_id: "a".repeat(24), tab_id: "tab-a", page_epoch: 8,
      url: current.url, type: "alert" as const,
      message: "Page question", message_truncated: false,
      default_value: "", default_value_truncated: false,
      expires_at_ms: Date.now() + 30_000, status: "pending" as const,
    },
  }
  let resolveModel!: (next: typeof current) => void
  const modelResponse = new Promise<typeof current>((resolve) => { resolveModel = resolve })
  vi.mocked(browserService.open).mockResolvedValue(pending)
  vi.mocked(browserService.get)
    .mockResolvedValueOnce(pending)
    .mockRejectedValueOnce(new ApiError("temporarily unavailable", 503, "Unavailable"))
    .mockImplementation(() => modelResponse)

  await show("recovering-dialog")
  expect(host.querySelector("[data-browser-dialog]")).not.toBeNull()

  await settleBrowser(async () => {
    await vi.waitFor(() => expect(browserService.get).toHaveBeenCalledTimes(4), { timeout: 3000 })
  })
  expect(host.querySelector("[data-browser-dialog]")).not.toBeNull()
  expect(host.querySelector('[role="alert"]')).toBeNull()

  await settleBrowser(async () => resolveModel(current))
  expect(host.querySelector("[data-browser-dialog]")).toBeNull()
  expect(host.querySelector('[role="alert"]')).toBeNull()
  expect(browserService.get).toHaveBeenCalledTimes(4)
})

it("keeps browser controls in one toolbar without a nested tab strip", () => {
  const pane = host.querySelector("section[data-browser-pane]")
  expect(pane?.getAttribute("data-browser-pane")).toBe("true")
  expect(pane?.querySelector("[data-browser-viewport]")).not.toBeNull()
  expect(host.querySelector("[data-browser-empty]")).toBeNull()
  expect(host.querySelector('nav[aria-label="浏览器标签列表"]')).toBeNull()
  expect(host.querySelector('button[aria-label="新建标签页"]')).toBeNull()
  expect(host.querySelector('input[aria-label="网页地址"]')).not.toBeNull()
})

it("shows a focused address entry instead of browser chrome when no page exists", async () => {
  vi.mocked(browserService.get).mockResolvedValueOnce({
    page_epoch: 3, frame_seq: 0, active_tab_id: null, tabs: [],
    url: "", title: "", viewport: { width: 640, height: 480 },
    can_go_back: false, can_go_forward: false,
  })
  await show("empty-chat")

  const pane = host.querySelector("section[data-browser-empty]")
  expect(pane?.getAttribute("data-browser-empty")).toBe("true")
  expect(pane?.textContent).toContain("还没有打开网页")
  expect(host.querySelector("[data-browser-pane]")).toBeNull()
  expect(host.querySelector<HTMLInputElement>('input[aria-label="网页地址"]')).toBe(document.activeElement)
  expect(host.querySelector('button[aria-label="后退"]')).toBeNull()
  expect(host.querySelector("[data-browser-viewport]")).toBeNull()
})

it("does not present a cached mode as current when the canonical reread fails", async () => {
  vi.mocked(browserService.get).mockResolvedValueOnce({
    page_epoch: 3, frame_seq: 0, active_tab_id: null, tabs: [], url: "", title: "",
    viewport: { width: 640, height: 480 }, can_go_back: false, can_go_forward: false,
    profile_mode: "shared", storage_shared: true,
  })
  await show("profile-read")
  expect(host.textContent).toContain("当前模式：共享账户")
  await show("profile-read", false)
  vi.mocked(browserService.get).mockRejectedValueOnce(new ApiError("unavailable", 503, "Unavailable"))
  await show("profile-read")
  expect(host.textContent).not.toContain("当前模式：")
  expect(host.querySelector("select")).toBeNull()
  expect(host.textContent).toContain("暂不能选择")
})

it("keeps the tools menu open when WebKit transfers focus to the workbench on mouse down", async () => {
  const trigger = host.querySelector<HTMLButtonElement>('button[aria-label="浏览器工具"]')!
  await settleBrowser(() => trigger.click())
  expect(trigger.getAttribute("aria-expanded")).toBe("true")
  await settleBrowser(() => { host.dispatchEvent(new FocusEvent("focusin", { bubbles: true })) })
  expect(trigger.getAttribute("aria-expanded")).toBe("true")
  await settleBrowser(() => host.querySelector<HTMLInputElement>("input")!.focus())
  expect(trigger.getAttribute("aria-expanded")).toBe("false")
})
