import { flush } from "solid-js"
import { render } from "@solidjs/web"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { apiClient, ApiError } from "@services/api"
import { McpService, mcpService } from "@services/mcp"
import { settingsService } from "@services/config/SettingsService"
import { SettingsMcp } from "./SettingsMcp"
import { changeLocale } from "@shared/i18n/runtime"

vi.mock("../../ui/responsive-dialog", () => import("../test/ResponsiveDialog"))
vi.mock("@lucide/solid", () => {
  const Icon = () => <svg aria-hidden="true" />
  return { ChevronRight: Icon, Pencil: Icon, Plus: Icon, RefreshCw: Icon, Trash2: Icon, Upload: Icon, X: Icon }
})
vi.mock("../../ui/switch", () => ({
  Switch: (props: {
    checked: boolean; disabled?: boolean; "aria-label"?: string; onCheckedChange: (checked: boolean) => void;
  }) => <button type="button" role="switch" aria-checked={props.checked ? "true" : "false"}
    aria-label={props["aria-label"]} disabled={props.disabled} onClick={() => props.onCheckedChange(!props.checked)} />,
}))

const disposers: Array<() => void> = []
const schedule = setTimeout

async function settle(action: () => unknown = () => undefined) {
  await action()
  await new Promise<void>((resolve) => schedule(resolve, 0))
  flush()
}
const record = (id: string, type = "stdio", status = "stopped") => ({
  id, name: id, enabled: false, status, config: { id, enabled: false,
    transport: type === "stdio" ? { type, command: "fixture", args: [], env: {} }
      : { type, url: "https://example.test/mcp", headers: [{ name: "Authorization", value: "****...****" }], connect_timeout_ms: 5432 },
  }, runtime: { status, tool_count: status === "ready" ? 1 : 0 },
})
const source = JSON.stringify({ mcpServers: { incoming: { command: "fixture", disabled: true } } })
const success = (mode = "merge", removed = 0) => ({ mode, added: 1, updated: 0, removed, server_ids: ["incoming"] })
const get = vi.fn(); const post = vi.fn(); const put = vi.fn()
const deferred = <T,>() => {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((done) => { resolve = done })
  return { promise, resolve }
}
const button = (name: string) => [...document.querySelectorAll("button")].find((element) => element.textContent?.trim() === name)!
const click = async (name: string) => settle(() => { button(name).click() })
const fill = async (value = source) => settle(() => {
  const input = document.querySelector("textarea")!
  Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(input, value)
  input.dispatchEvent(new Event("input", { bubbles: true }))
})
const replace = async () => settle(() => { document.querySelector<HTMLInputElement>('input[type="radio"][value="replace"]')!.click() })
const confirm = async () => settle(() => { document.querySelector<HTMLInputElement>('input[type="checkbox"]')!.click() })
async function mount() {
  const container = document.body.appendChild(document.createElement("div"))
  const dispose = render(() => <SettingsMcp />, container)
  disposers.push(() => { dispose(); container.remove() })
  await settle()
}
beforeEach(() => {
  get.mockReset().mockResolvedValue({ servers: [record("existing")] })
  post.mockReset().mockResolvedValue(success())
  put.mockReset().mockResolvedValue(undefined)
  vi.spyOn(apiClient, "get").mockImplementation(get)
  vi.spyOn(apiClient, "post").mockImplementation(post)
  vi.spyOn(apiClient, "put").mockImplementation(put)
  vi.spyOn(settingsService, "getTypedSection").mockResolvedValue({ data: {} } as never)
  const service = new McpService()
  vi.spyOn(mcpService, "importServers").mockImplementation(service.importServers.bind(service))
})
afterEach(() => {
  for (const dispose of disposers.splice(0)) dispose()
})

describe("SettingsMcp JSON import integration", () => {
  it("does not call an unknown initial inventory empty or enable import", async () => {
    get.mockResolvedValue({ servers: { unknown: true } })
    await mount()
    expect(button("导入 JSON").disabled).toBe(true)
    expect(document.body.textContent).not.toContain("暂无 MCP 服务器")
    expect(document.querySelector('[role="alert"]')?.textContent).toContain("无法确认")
    expect(post).not.toHaveBeenCalled()
  })

  it("allows 15-second list reads to complete despite the 10-second automatic polling interval", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] })
    const initial = deferred<unknown>(); const next = deferred<unknown>()
    get.mockReturnValueOnce(initial.promise).mockReturnValueOnce(next.promise)
    await mount()
    await settle(() => { vi.advanceTimersByTime(10_000) })
    expect(get).toHaveBeenCalledTimes(1)
    expect(button("导入 JSON").disabled).toBe(true)
    await settle(() => { vi.advanceTimersByTime(5_000); initial.resolve({ servers: [record("existing")] }) })
    expect(button("导入 JSON").disabled).toBe(false)
    expect(document.body.textContent).toContain("existing")
    await settle(() => { vi.advanceTimersByTime(5_000) })
    expect(get).toHaveBeenCalledTimes(2)
    await settle(() => { vi.advanceTimersByTime(10_000) })
    expect(get).toHaveBeenCalledTimes(2)
    await settle(() => { vi.advanceTimersByTime(5_000); next.resolve({ servers: [record("existing", "streamablehttp", "ready")] }) })
    expect(document.body.textContent).toContain("Streamable HTTP")
    expect(document.body.textContent).toContain("已连接 · 1 工具")
    expect(button("导入 JSON").disabled).toBe(false)
  })

  it("does not let an older read completion release the newer explicit refresh's polling guard", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] })
    const stale = deferred<unknown>(); const fresh = deferred<unknown>()
    get.mockReturnValueOnce(stale.promise).mockReturnValueOnce(fresh.promise)
    await mount()
    await settle(() => { document.querySelector<HTMLButtonElement>('button[aria-label="刷新 MCP 列表"]')!.click() })
    expect(get).toHaveBeenCalledTimes(2)
    await settle(() => { stale.resolve({ servers: [] }) })
    await settle(() => { vi.advanceTimersByTime(10_000) })
    expect(get).toHaveBeenCalledTimes(2)
    expect(button("导入 JSON").disabled).toBe(true)
    await settle(() => { fresh.resolve({ servers: [record("fresh")] }) })
    expect(document.body.textContent).toContain("fresh")
    expect(button("导入 JSON").disabled).toBe(false)
  })

  it("pauses polling during import and fences a late pre-import GET from the refreshed list/runtime", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] })
    const stale = deferred<unknown>(); const mutation = deferred<unknown>()
    await mount()
    get.mockReturnValueOnce(stale.promise).mockResolvedValueOnce({ servers: [record("existing"), record("incoming", "streamablehttp", "ready")] })
    await settle(() => { vi.advanceTimersByTime(10_000) })
    post.mockReturnValueOnce(mutation.promise)
    await click("导入 JSON"); await fill(); await click("导入")
    await settle(() => { vi.advanceTimersByTime(20_000) })
    expect(get).toHaveBeenCalledTimes(2); expect(post).toHaveBeenCalledTimes(1)
    await settle(() => { mutation.resolve(success()) })
    expect(document.querySelector('[aria-label="导入结果"]')?.textContent).toContain("实际服务器列表与运行状态已刷新")
    await settle(() => { stale.resolve({ servers: [record("existing")] }) })
    await click("完成")
    expect(document.body.textContent).toContain("incoming")
    expect(document.body.textContent).toContain("Streamable HTTP")
    expect(document.body.textContent).toContain("已连接 · 1 工具")
    expect(post).toHaveBeenCalledExactlyOnceWith("mcp/servers/import", { ...JSON.parse(source), mode: "merge" })
  })

  it("requires a new Replace confirmation if the final list preflight discovers another ID", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] })
    const stale = deferred<unknown>()
    await mount()
    get.mockReturnValueOnce(stale.promise)
    await settle(() => { vi.advanceTimersByTime(10_000) })
    await click("导入 JSON"); await fill(); await replace(); await confirm()
    get.mockResolvedValueOnce({ servers: [record("existing"), record("newly-discovered")] })
    await click("导入")
    expect(get).toHaveBeenCalledTimes(3)
    expect(post).not.toHaveBeenCalled()
    expect(document.querySelector('[role="alert"]')?.textContent).toContain("列表已变化")
    expect(document.querySelector('[aria-label="将删除的服务器"]')?.textContent).toContain("newly-discovered")
    expect(document.querySelector<HTMLInputElement>('input[type="checkbox"]')?.checked).toBe(false)
    await settle(() => { stale.resolve({ servers: [record("existing")] }) })
    expect(document.querySelector('[aria-label="将删除的服务器"]')?.textContent).toContain("newly-discovered")
    await confirm()
    get.mockResolvedValueOnce({ servers: [record("existing"), record("newly-discovered")] })
      .mockResolvedValueOnce({ servers: [record("incoming")] })
    post.mockResolvedValueOnce(success("replace", 2))
    await click("导入")
    expect(post).toHaveBeenCalledTimes(1)
    expect(document.querySelector('[aria-label="导入结果"]')?.textContent).toContain("删除 2")
  })

  it("does not revive a Replace confirmation when polling changes the inventory and later restores the same IDs", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] })
    await mount(); await click("导入 JSON"); await fill(); await replace(); await confirm()
    expect(button("导入").disabled).toBe(false)
    get.mockResolvedValueOnce({ servers: [record("existing"), record("temporary")] })
    await settle(() => { vi.advanceTimersByTime(10_000) })
    expect(document.querySelector<HTMLInputElement>('input[type="checkbox"]')?.checked).toBe(false)
    get.mockResolvedValueOnce({ servers: [record("existing")] })
    await settle(() => { vi.advanceTimersByTime(10_000) })
    expect(document.querySelector('[aria-label="将删除的服务器"]')?.textContent).not.toContain("temporary")
    expect(document.querySelector<HTMLInputElement>('input[type="checkbox"]')?.checked).toBe(false)
    expect(button("导入").disabled).toBe(true)
    expect(post).not.toHaveBeenCalled()
  })

  it("fails Replace closed when preflight returns a malformed list instead of assuming no removals", async () => {
    await mount(); await click("导入 JSON"); await fill(); await replace(); await confirm()
    get.mockResolvedValueOnce({ servers: null })
    await click("导入")
    expect(post).not.toHaveBeenCalled()
    expect(button("导入").disabled).toBe(true)
    expect(document.body.textContent).toContain("尚未发送导入请求")
    expect(document.querySelector('[aria-label="导入结果"]')).toBeNull()
  })

  it("keeps actual existing rows after rejection and never displays raw backend/runtime secrets", async () => {
    const existing = { ...record("existing", "stdio", "error"), runtime: { status: "error", tool_count: 0, last_error: "SECRET_RUNTIME_MARKER" } }
    get.mockResolvedValue({ servers: [existing] })
    await mount(); expect(document.body.textContent).not.toContain("SECRET_RUNTIME_MARKER")
    await click("导入 JSON"); await fill()
    post.mockRejectedValueOnce(new ApiError("SECRET_IMPORT_MARKER", 400, "Bad Request", "SECRET_IMPORT_MARKER"))
    await click("导入")
    expect(document.body.textContent).toContain("服务器拒绝了导入")
    expect(document.body.textContent).not.toContain("SECRET_IMPORT_MARKER")
    expect(document.querySelector('[aria-label="导入结果"]')).toBeNull()
    await click("取消")
    expect(document.body.textContent).toContain("existing")
    expect(post).toHaveBeenCalledTimes(1)
  })

  it("does not turn a failed post-success list refresh into a successful runtime-refresh claim", async () => {
    await mount(); await click("导入 JSON"); await fill()
    get.mockRejectedValueOnce(new Error("SECRET_LIST_MARKER"))
    await click("导入")
    expect(document.querySelector('[aria-label="导入结果"]')?.textContent).toContain("运行状态将在后台自动刷新")
    expect(document.body.textContent).not.toContain("SECRET_LIST_MARKER")
    expect(post).toHaveBeenCalledTimes(1)
    await click("刷新运行状态")
    expect(post).toHaveBeenCalledTimes(1)
  })

  it("automatically confirms an uncertain import from the authoritative server list", async () => {
    await mount(); await click("导入 JSON"); await fill()
    post.mockRejectedValueOnce(new Error("response interrupted"))
    get.mockResolvedValueOnce({ servers: [record("existing"), { ...record("incoming"), name: undefined }] })
    await click("导入")
    const completion = document.querySelector('[aria-label="导入结果"]')
    expect(completion?.textContent).toContain("导入已确认")
    expect(completion?.textContent).toContain("已自动核对实际服务器列表，导入项已显示")
    expect(document.body.textContent).not.toContain("暂时无法确认")
    expect(post).toHaveBeenCalledTimes(1)
    expect(get).toHaveBeenCalledTimes(2)
  })

  it("restores focus to the scoped import trigger after keyboard cancellation and reopens a clean draft", async () => {
    await mount(); const trigger = button("导入 JSON")
    trigger.focus(); await click("导入 JSON"); await fill()
    await settle(() => { document.activeElement?.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })) })
    await vi.waitFor(() => expect(document.activeElement).toBe(trigger))
    expect(document.querySelector('[role="dialog"]')).toBeNull()
    await click("导入 JSON")
    expect(document.querySelector("textarea")?.value).toBe("")
    expect(document.querySelector<HTMLInputElement>('input[value="merge"]')?.checked).toBe(true)
    expect(post).not.toHaveBeenCalled()
  })

  it("offers only supported transports when creating a server", async () => {
    await mount()
    await click("新增")
    expect(button("stdio(本地进程)")).toBeTruthy()
    expect(button("Streamable HTTP(远程)")).toBeTruthy()
    expect([...document.querySelectorAll("button")].some((button) => button.textContent === "SSE(远程)")).toBe(false)
  })

  it("keeps an imported Streamable HTTP server editable without changing its transport, headers or timeout", async () => {
    get.mockResolvedValue({ servers: [record("remote", "streamablehttp")] })
    await mount()
    await settle(() => { document.querySelector<HTMLButtonElement>('button[aria-label="编辑"]')!.click() })
    expect(button("Streamable HTTP(远程)").getAttribute("aria-pressed")).toBe("true")
    expect([...document.querySelectorAll<HTMLInputElement>("input")].some((input) => input.value === "https://example.test/mcp")).toBe(true)
    await click("保存")
    expect(put).toHaveBeenCalledExactlyOnceWith("mcp/servers/remote", {
      config: expect.objectContaining({ transport: {
        type: "streamable_http", url: "https://example.test/mcp", headers: [{ name: "Authorization" }], connect_timeout_ms: 5432,
      } }),
      credential_changes: { env: {}, headers: { Authorization: { action: "keep" } } },
    })
  })
});

it("announces the Enable action for a disabled MCP switch in English", async () => {
  await mount()
  await settle(() => changeLocale("en-US"))
  const toggle = document.querySelector('[role="switch"][aria-label="Enable"]')!
  expect(toggle).not.toBeNull()
  expect(toggle.getAttribute("aria-checked")).toBe("false")
  expect(document.querySelector('[role="switch"][aria-label="Enabled"]')).toBeNull()
})

describe("MCP runtime status and reconnect", () => {
  const idle = { ...record("worker"), enabled: true }
  const reconnect = () => button("重新连接")
  const badge = () => document.querySelector('[data-slot="badge"]')?.textContent

  it.each([
    [{ ...idle, status: undefined, runtime: undefined }, "已启用 · 未连接", true],
    [idle, "已启用 · 未连接", true],
    [{ ...idle, runtime: { status: "stopped", disconnected_at: "2026-12-12T12:00:00Z" } }, "已停止", true],
    [record("off"), "已禁用", false],
    [{ ...idle, runtime: { status: "new-status" } }, "状态未知", false],
    [{ ...idle, runtime: { status: "connecting" } }, "连接中", false],
    [{ ...idle, runtime: { status: "ready", tool_count: 3 } }, "已连接 · 3 工具", false],
    [{ ...idle, runtime: { status: "degraded", tool_count: 1 } }, "降级 · 1 工具", true],
    [{ ...idle, runtime: { status: "error" } }, "连接失败", true],
  ] as const)("displays the observed connection state for %j", async (server, label, retry) => {
    get.mockResolvedValue({ servers: [server] })
    await mount()
    expect(badge()).toBe(label)
    expect(Boolean(reconnect())).toBe(retry)
    expect(post).not.toHaveBeenCalled()
  })

  it.each([
    ["Timeout error: SECRET", "连接超时"],
    ["Transport error: SECRET", "通信失败"],
    ["Invalid configuration: SECRET", "请检查服务器配置"],
    ["Max reconnection attempts reached", "自动重连次数上限"],
    ["SECRET", "详细错误已隐藏"],
  ])("only renders safe categories for %s", async (last_error, hint) => {
    get.mockResolvedValue({ servers: [{ ...idle, runtime: { status: "error", last_error } }] })
    await mount()
    expect(document.body.textContent).toContain(hint)
    expect(document.body.innerHTML).not.toContain("SECRET")
  })

  it.each([
    [], [record("worker")], [{ ...idle, runtime: { status: "ready" } }],
    [{ ...idle, runtime: { status: "connecting" } }],
    [{ ...idle, config: { ...idle.config, transport: { type: "stdio", command: "changed" } } }],
  ].map((servers) => ({ servers })))("never restarts a changed target %j", async (next) => {
    get.mockResolvedValueOnce({ servers: [idle] }).mockResolvedValue(next)
    await mount()
    await click("重新连接")
    expect(post).not.toHaveBeenCalled()
    expect(document.querySelector('[role="alert"]')?.textContent).toContain("无法确认重连")
  })

  it("does not call connect if the fresh read fails", async () => {
    get.mockResolvedValueOnce({ servers: [idle] }).mockRejectedValue(new Error("SECRET"))
    await mount()
    await click("重新连接")
    expect(post).not.toHaveBeenCalled()
    expect(badge()).toBe("状态未知")
    expect(reconnect().disabled).toBe(true)
    expect(document.body.innerHTML).not.toContain("SECRET")
  })

  it("does not claim connection from an acknowledgement without a confirmed inventory", async () => {
    get.mockResolvedValueOnce({ servers: [idle] }).mockResolvedValueOnce({ servers: [idle] })
      .mockRejectedValueOnce(new Error("SECRET"))
    post.mockResolvedValueOnce({ server_id: "worker", message: "Connected" })
    await mount()
    await click("重新连接")
    expect(post).toHaveBeenCalledExactlyOnceWith("mcp/servers/worker/connect")
    expect(badge()).toBe("状态未知")
    expect(document.querySelector('[role="alert"]')?.textContent).toContain("无法确认重连")
    expect(document.body.innerHTML).not.toContain("SECRET")
  })

  it("shows connecting through the first enable request and reconciles a rejection", async () => {
    const pending = deferred<unknown>()
    post.mockReturnValueOnce(pending.promise)
    await mount()
    await settle(() => document.querySelector<HTMLButtonElement>('[role="switch"]')!.click())
    expect(badge()).toBe("连接中")
    expect(post).toHaveBeenCalledExactlyOnceWith("mcp/servers/existing/connect")
    await settle(() => pending.resolve({ server_id: "existing", error: "SECRET" }))
    expect(badge()).toBe("已禁用")
    expect(document.body.innerHTML).not.toContain("SECRET")
  })
})

it("allows an existing dotted server ID to reconnect without relaxing creation rules", async () => {
  const existing = { ...record("nova.desktop"), enabled: true }
  get.mockResolvedValue({ servers: [existing] })
  post.mockResolvedValueOnce({ server_id: existing.id })
  await mount()
  await click("重新连接")
  expect(post).toHaveBeenCalledExactlyOnceWith("mcp/servers/nova.desktop/connect")
})

describe("Skill over MCP", () => {
  const envelope = (enabled: boolean, servers: string[]) => ({
    status: "healthy", data: { skills: { skill_over_mcp: { enabled, servers } } },
    revision: 1, loaded_at: "", source_path: "", source_kind: "", last_error: null,
  })
  const toggle = (name: string) => document.querySelector<HTMLButtonElement>(`[role="switch"][aria-label="${name}"]`)!
  const fields = (patch: unknown) => ({ skills: { skill_over_mcp: patch } })

  it("preserves the per-server selection across master toggles and only patches the edited field", async () => {
    get.mockResolvedValue({ servers: [record("docs"), record("git")] })
    vi.mocked(settingsService.getTypedSection).mockResolvedValue(envelope(false, ["docs"]))
    const patch = vi.spyOn(settingsService, "patchTypedSection")
      .mockResolvedValueOnce(envelope(true, ["docs"]))
      .mockResolvedValueOnce(envelope(true, ["docs", "git"]))
      .mockResolvedValueOnce(envelope(false, ["docs", "git"]))
    await mount()
    const master = "Skill over MCP"
    const docs = "通过 Skill 调用 · docs"
    const git = "通过 Skill 调用 · git"
    expect(toggle(docs).disabled).toBe(true)
    expect(toggle(docs).getAttribute("aria-checked")).toBe("true")
    await settle(() => toggle(master).click())
    expect(toggle(git).disabled).toBe(false)
    await settle(() => toggle(git).click())
    await settle(() => toggle(master).click())
    expect(toggle(git).disabled).toBe(true)
    expect(toggle(git).getAttribute("aria-checked")).toBe("true")
    expect(patch.mock.calls).toEqual([
      ["tools-skills", fields({ enabled: false }), fields({ enabled: true })],
      ["tools-skills", fields({ servers: ["docs"] }), fields({ servers: ["docs", "git"] })],
      ["tools-skills", fields({ enabled: true }), fields({ enabled: false })],
    ])
    expect(post).not.toHaveBeenCalled()
  })

  it("does not report a failed write as active or render remote error details", async () => {
    vi.mocked(settingsService.getTypedSection).mockResolvedValue(envelope(false, []))
    vi.spyOn(settingsService, "patchTypedSection").mockRejectedValue(new Error("private-body"))
    await mount()
    await settle(() => toggle("Skill over MCP").click())
    expect(toggle("Skill over MCP").getAttribute("aria-checked")).toBe("false")
    expect(document.body.textContent).toContain("无法确认 Skill over MCP")
    expect(document.body.textContent).not.toContain("private-body")
  })
})
