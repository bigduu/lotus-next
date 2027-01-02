import { createContext, flush, Show, useContext } from "solid-js"
import { render, type JSX } from "@solidjs/web"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { apiClient, ApiError } from "@services/api"
import type { InstalledPluginView, JianduSetupReport, NovaAppSetupReport } from "@services/plugin"
import { changeLocale } from "@shared/i18n/runtime"
import { SettingsPlugins } from "./SettingsPlugins"
import { officialSource } from "@/lib/settings/officialPlugins"
const fixtureSource = officialSource("nova", "0.3.2")!

vi.mock("../../ui/responsive-dialog", () => import("../test/ResponsiveDialog"))
vi.mock("@lucide/solid", () => {
  const Icon = () => <svg aria-hidden="true" />
  const icons = ["AlertTriangle", "Blocks", "Copy", "Database", "Download", "ExternalLink", "Link2", "Monitor",
    "PackageCheck", "Play", "Plus", "RefreshCw", "RotateCw", "ShieldCheck", "Trash2"]
  return Object.fromEntries(icons.map((name) => [name, Icon]))
})
vi.mock("../../ui/tabs", () => {
  const SelectedTab = createContext<{ value: () => string; select: (value: string) => void }>()
  type Children = { children: JSX.Element }
  type Tab = Children & { value: string }
  return {
    Tabs: (props: Tab & { onValueChange: (value: string) => void }) =>
      <SelectedTab value={{ value: () => props.value, select: props.onValueChange }}>{props.children}</SelectedTab>,
    TabsList: (props: Children) => <div role="tablist">{props.children}</div>,
    TabsTrigger: (props: Tab) => {
      const selected = useContext(SelectedTab)
      return <button type="button" role="tab" aria-selected={selected.value() === props.value ? "true" : "false"}
        onClick={() => selected.select(props.value)}>{props.children}</button>
    },
    TabsContent: (props: Tab) => <Show when={useContext(SelectedTab).value() === props.value}>
      <div role="tabpanel">{props.children}</div>
    </Show>,
  }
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
const nova = (): InstalledPluginView => ({
  id: "nova", name: "Nova Desktop Automation", version: fixtureSource.version, status: "installed",
  source: fixtureSource, registered: { mcp_server_ids: ["nova"], skill_dirs: ["nova-grounding"] },
})
const server = (enabled = false, status = "stopped") => ({
  id: "nova", name: "Nova Desktop Automation", enabled,
  config: { id: "nova", enabled, transport: { type: "stdio", command: "/plugins/nova/nova", args: ["mcp"], env: {} } },
  runtime: { status, tool_count: status === "ready" ? 3 : 0 },
})
let inventory: InstalledPluginView[]
let servers: ReturnType<typeof server>[]
const get = vi.fn(); const post = vi.fn(); const remove = vi.fn()
const copy = vi.hoisted(() => vi.fn())
vi.mock("@shared/utils/clipboard", () => ({ copyText: copy }))
const jianduReport = (ready = false): JianduSetupReport => ({
  plugin_id: "jiandu", host: { os: "linux", arch: "x86_64", libc: "2.35", supported: true, reason: null },
  release: { version: "0.3.2", manifest_url: "https://fixture.invalid/jiandu.tar.gz", sha256: "a".repeat(64) },
  trust: { trusted: true, reason: null }, install: { available: !ready, reason: ready ? "already_installed" : null },
  installed: { state: ready ? "ready" : "missing", version: ready ? "0.3.2" : null, reason: null },
  external_client: ready ? { command: "/fixture/jiandu/bin/linux/jiandu", args: ["--data-dir", '/srv/custom memory/"active"'] } : null,
})
const jianduDesktop = (version?: string): JianduSetupReport => {
  const path = "/Applications/Jiandu.app"
  const update = Boolean(version && version !== "0.10.2")
  return {
    ...jianduReport(), host: { os: "macos", arch: "x86_64", libc: null, supported: true, reason: null },
    desktop: {
      artifact: { artifact_id: "desktop-release", version: "0.10.2", url: "https://fixture.invalid/Jiandu.zip",
        sha256: "f".repeat(64), signing: "ad_hoc", install_mode: "local_ad_hoc", development: true },
      app: version ? { state: "installed", path, version, signing: "ad_hoc", development: true } : { state: "missing", path },
      install: { available: !version, reason: version ? "app_not_missing" : null },
      update: { available: update, reason: update ? null : version ? "app_not_older" : "app_not_installed" },
    },
  }
}
const novaAppReport = (installed = false): NovaAppSetupReport => ({
  plugin_id: "nova", host: { os: "macos", arch: "aarch64", supported: true, reason: null },
  connector: { state: "verified", version: "0.3.1", reason: null }, capability: { supported: true, reason: null },
  app: installed ? { success: true, state: "installed", message: "Verified app", next_action: "Open and grant permissions",
    path: "/Applications/Nova.app", version: "0.3.1", signing: "ad_hoc", development: true, connector_compatible: true }
    : { success: true, state: "missing", message: "No app", next_action: "Explicit installation" },
  install: { available: !installed, reason: installed ? "app_not_missing" : null },
  artifact: { artifact_id: "fixture-reviewed-app", version: "0.3.1", url: "https://fixture.invalid/app.zip", sha256: "a".repeat(64), signing: "ad_hoc", install_mode: "local_ad_hoc", development: true },
  manual_guidance: "Open the app and grant permissions manually", desktop_server_id: "nova", desktop_readiness: "not_tested",
})
const updatableNova = (): NovaAppSetupReport => {
  const report = novaAppReport(true)
  report.app = { ...report.app!, version: "0.3.0", connector_compatible: false }
  report.update = { available: true, reason: null }
  return report
}
const missingNovaPlugin = (): NovaAppSetupReport => ({
  ...novaAppReport(), app: null, desktop_server_id: null,
  connector: { state: "missing", version: null, reason: "connector_missing" },
  capability: { supported: false, reason: "connector_missing" },
  install: { available: false, reason: "connector_missing" },
})
const untrustedJiandu = (): JianduSetupReport => ({
  ...jianduReport(), trust: { trusted: false, reason: "publisher_not_trusted" },
  install: { available: false, reason: "publisher_not_trusted" },
  trust_action: { available: true, reason: null, expected_revision: 7,
    publisher: { label: "jiandu (bigduu official)", algorithm: "ed25519", public_key: "ab".repeat(32) } },
})
const trustedJiandu = (): JianduSetupReport => ({
  ...jianduReport(), trust_action: { ...untrustedJiandu().trust_action!, available: false, reason: "publisher_already_trusted", expected_revision: 8 },
})
let novaAppSetup: NovaAppSetupReport | null
let jianduSetup: JianduSetupReport | null
const deferred = <T,>() => {
  let resolve!: (value: T) => void
  let reject!: (reason: unknown) => void
  const promise = new Promise<T>((done, fail) => { resolve = done; reject = fail })
  return { promise, resolve, reject }
}
const button = (name: string) => [...document.querySelectorAll<HTMLButtonElement>("button")]
  .find((element) => element.textContent?.trim() === name)!
const clickElement = async (element: HTMLElement) => settle(() => {
  element.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, button: 0 }))
  element.click()
})
const click = (name: string) => clickElement(button(name))
const tab = (name: string) => [...document.querySelectorAll<HTMLElement>('[role="tab"]')]
  .find((element) => element.textContent?.trim().startsWith(name))!
const installed = () => clickElement(tab("已接入"))
const fill = async (input: HTMLInputElement, value: string) => settle(() => {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value)
  input.dispatchEvent(new Event("input", { bubbles: true }))
})
async function mount() {
  const container = document.body.appendChild(document.createElement("div"))
  const dispose = render(() => <SettingsPlugins />, container)
  disposers.push(() => { dispose(); container.remove() })
  await settle()
}
beforeEach(() => {
  inventory = []; servers = []
  jianduSetup = null; novaAppSetup = null
  copy.mockReset().mockResolvedValue(undefined)
  get.mockReset().mockImplementation(async (path) => {
    if (path === "plugins/nova/app") {
      if (!novaAppSetup) throw new ApiError("Not Found", 404, "Not Found")
      return novaAppSetup
    }
    if (path === "plugins/jiandu/setup") {
      if (!jianduSetup) throw new ApiError("Not Found", 404, "Not Found")
      return jianduSetup
    }
    return path === "plugins" ? { plugins: inventory } : { servers }
  })
  post.mockReset().mockImplementation(async (path) => {
    if (path === "plugins/install") inventory = [nova()]
    if (path === "mcp/servers/nova/connect") servers = [server(true, "ready")]
    if (path === "mcp/servers/nova/disconnect") servers = [server(false)]
    return nova()
  })
  remove.mockReset().mockImplementation(async () => { inventory = []; servers = [] })
  vi.spyOn(apiClient, "getOnce").mockImplementation(async (path) => {
    const id = path.split("/")[2]
    return { id, version: id === "nova" ? novaAppSetup?.npm_version ?? "0.3.2" : "0.3.2" }
  })
  vi.spyOn(apiClient, "postOnce").mockImplementation(async (path, body, options) => {
    expect(options).toEqual({ logicalTimeoutMs: path.includes("/app/") ? 360_000 : 180_000 })
    return post(path, body)
  })
  vi.spyOn(apiClient, "get").mockImplementation(get)
  vi.spyOn(apiClient, "post").mockImplementation(post)
  vi.spyOn(apiClient, "delete").mockImplementation(remove)
})
afterEach(() => {
  for (const dispose of disposers.splice(0)) dispose()
  vi.useRealTimers()
})

describe("official plugin center", () => {
  it("reviews the publisher and Bamboo host before adoption, with a mutation-free cancel", async () => {
    jianduSetup = untrustedJiandu()
    await mount()
    expect(button("接入 Jiandu").disabled).toBe(true)
    await click("信任 Jiandu 官方发布者")
    const dialog = document.querySelector('[role="dialog"]')!
    expect(dialog.textContent).toContain("运行 Bamboo 的电脑")
    expect(dialog.textContent).toContain("jiandu (bigduu official)")
    expect(dialog.textContent).toContain("ab".repeat(32))
    expect(dialog.textContent).toContain(jianduSetup.release!.manifest_url)
    expect(post).not.toHaveBeenCalled()
    await click("取消")
    expect(document.querySelector('[role="dialog"]')).toBeNull()
    expect(post).not.toHaveBeenCalled()
  })

  it("enables installation only after fresh setup confirms the reviewed publisher was saved", async () => {
    jianduSetup = untrustedJiandu()
    post.mockImplementationOnce(async () => { jianduSetup = trustedJiandu() })
    await mount(); await click("信任 Jiandu 官方发布者"); await click("确认信任发布者")
    expect(post).toHaveBeenCalledExactlyOnceWith("plugins/official/jiandu/trust", { expected_revision: 7, expected_public_key: "ab".repeat(32) })
    expect(button("接入 Jiandu").disabled).toBe(false)
    expect(document.querySelector('[role="alert"]')).toBeNull()
  })

  it("does not infer saved trust from a successful POST alone", async () => {
    jianduSetup = untrustedJiandu()
    await mount(); await click("信任 Jiandu 官方发布者"); await click("确认信任发布者")
    expect(button("接入 Jiandu").disabled).toBe(true)
    expect(document.querySelector('[role="alert"]')?.textContent).toContain("尚未确认 Jiandu 发布者信任已保存")
    expect(post).toHaveBeenCalledTimes(1)
  })

  it("keeps the reviewed revision fixed and surfaces a concurrent configuration conflict", async () => {
    jianduSetup = untrustedJiandu()
    await mount(); await click("信任 Jiandu 官方发布者")
    jianduSetup = { ...untrustedJiandu(), trust_action: { ...untrustedJiandu().trust_action!, expected_revision: 9 } }
    post.mockRejectedValueOnce(new ApiError("Conflict", 409, "Conflict"))
    await click("确认信任发布者")
    expect(post).toHaveBeenCalledExactlyOnceWith("plugins/official/jiandu/trust", { expected_revision: 7, expected_public_key: "ab".repeat(32) })
    expect(button("接入 Jiandu").disabled).toBe(true)
    expect(document.querySelector('[role="alert"]')?.textContent).toContain("信任设置已变更")
  })

  it("reconciles a lost trust response by polling without another POST or automatic installation", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] })
    jianduSetup = untrustedJiandu()
    await mount(); await click("信任 Jiandu 官方发布者")
    post.mockImplementationOnce(async () => { jianduSetup = trustedJiandu(); throw new Error("response lost") })
    get.mockImplementationOnce(async () => ({ plugins: [] }))
    get.mockImplementationOnce(async () => ({ servers: [] }))
    get.mockRejectedValueOnce(new Error("setup temporarily unavailable"))
    await click("确认信任发布者")
    expect(button("接入 Jiandu").disabled).toBe(true)
    await settle(() => { vi.advanceTimersByTime(10_000) })
    expect(button("接入 Jiandu").disabled).toBe(false)
    expect(document.querySelector('[role="alert"]')).toBeNull()
    expect(post).toHaveBeenCalledTimes(1)
  })

  it("offers no trust shortcut for a blocked source", async () => {
    jianduSetup = { ...untrustedJiandu(), trust_action: { ...untrustedJiandu().trust_action!, available: false, reason: "source_not_trusted" } }
    await mount()
    expect(button("信任 Jiandu 官方发布者")).toBeUndefined()
    expect(button("接入 Jiandu").disabled).toBe(true)
    expect(document.body.textContent).toContain("来源不在服务端允许列表")
    expect(post).not.toHaveBeenCalled()
  })

  it.each([
    ["memory_root_overlaps_plugin", "请将记忆目录移出 Jiandu 插件安装目录后刷新"],
    ["memory_root_unavailable", "无法确认记忆目录安全性"],
    ["artifact_unavailable", "尚无已接受的插件版本"],
  ])("preserves %s installation guidance after publisher trust is satisfied", async (reason, message) => {
    jianduSetup = { ...trustedJiandu(), install: { available: false, reason },
      installed: { state: reason === "artifact_unavailable" ? "missing" : "unverified", version: null, reason: reason === "artifact_unavailable" ? null : reason },
      release: reason === "artifact_unavailable" ? null : trustedJiandu().release }
    await mount()
    expect(document.body.textContent).toContain(message)
    expect(button("接入 Jiandu").disabled).toBe(true)
    expect(button("信任 Jiandu 官方发布者")).toBeUndefined()
    expect(post).not.toHaveBeenCalled()
  })
  it("describes shared memory and disables the connector on legacy Bamboo", async () => {
    await mount()
    const card = document.querySelector('article[aria-label="Jiandu"]')!
    expect(card.textContent).toContain("在 Jiandu.app 中")
    expect(card.textContent).toContain("其他 MCP 客户端")
    expect(card.querySelector("button")?.disabled).toBe(true)
    expect(card.querySelector("a")?.href).toBe("https://github.com/bigduu/Jiandu/releases")
    expect(card.querySelector('a[href*="npmjs.com"]')).toBeNull()
    expect(card.textContent).toContain("请先更新服务")
    expect(document.body.textContent).toContain("桌面操作需运行 Nova.app")
    expect(document.body.textContent).toContain("运行 Bamboo 的电脑")
    expect(post).not.toHaveBeenCalled()
    await installed()
    expect(document.body.textContent).toContain("尚未接入应用")
  })

  it("offers only the plugin before Nova is installed", async () => {
    novaAppSetup = missingNovaPlugin()
    await mount()
    const card = document.querySelector('article[aria-label="Nova"]')!
    expect(card.querySelectorAll("button")).toHaveLength(1)
    expect(button("接入 Nova").disabled).toBe(false)
    expect(card.textContent).toContain("Windows 可直接使用内置服务")
    expect(card.textContent).not.toContain("桌面权限")
    expect(post).not.toHaveBeenCalled()
  })

  it("separates the current plugin from an incompatible companion and a connected server", async () => {
    inventory = [nova()]
    servers = [server(true, "ready")]
    novaAppSetup = novaAppReport(true)
    novaAppSetup.connector.version = inventory[0].version
    novaAppSetup.app = { ...novaAppSetup.app!, connector_compatible: false }
    await mount()
    expect(document.body.textContent).not.toContain("版本不匹配")
    await click("管理 Nova")
    const card = document.querySelector('li[aria-label="Nova"]')!
    expect(card.textContent).toContain("Bamboo 集成已是最新版本")
    expect(card.textContent).toContain("已连接")
    expect(card.querySelector("h4")?.textContent).toContain("Nova.app v0.3.1")
    expect(card.textContent).toContain("请手动将 Nova.app 更新")
    expect(card.querySelector('a[href*="github.com"]')?.getAttribute("href")).toBe("https://github.com/bigduu/Nova/releases/tag/v0.3.2")
    expect(card.textContent).not.toContain("桌面连接尚未验证或已禁用")
    expect(card.querySelector("details")?.textContent).toContain("Bamboo 集成 v0.3.2")
    expect(card.querySelector("details")?.textContent).not.toContain("aarch64 · v")
    expect(button("重连 Nova 桌面连接")).toBeUndefined()
    expect(post).not.toHaveBeenCalled()
  })

  it("uses the pinned verified package source and prevents duplicate clicks during installation", async () => {
    const pending = deferred<unknown>()
    post.mockReturnValueOnce(pending.promise)
    await mount()
    await click("接入 Nova")
    expect(button("安装中…").disabled).toBe(true)
    expect(button("高级安装").disabled).toBe(true)
    await click("安装中…")
    expect(post).toHaveBeenCalledExactlyOnceWith("plugins/install", { source: { type: "npm", package: "@bigduu/nova-plugin", version: "0.3.2" } })
    await settle(() => { inventory = [nova()]; pending.resolve(nova()) })
    expect(button("管理 Nova").disabled).toBe(false)
    expect(document.querySelector('[role="alert"]')).toBeNull()
    await click("管理 Nova")
    expect(document.querySelector('li[aria-label="Nova"]')).not.toBeNull()
  })

  it("shows a safe failure and allows a deliberate retry after confirming the inventory", async () => {
    post.mockRejectedValueOnce(new ApiError("SECRET_INSTALL_DETAILS", 500, "Internal Server Error"))
    await mount(); await click("接入 Nova")
    expect(document.querySelector('[role="alert"]')?.textContent).toContain("可再次安装")
    expect(document.body.textContent).not.toContain("SECRET_INSTALL_DETAILS")
    expect(button("接入 Nova").disabled).toBe(false)
    await click("接入 Nova")
    expect(post).toHaveBeenCalledTimes(2)
    expect(button("管理 Nova")).toBeDefined()
    expect(document.querySelector('[role="alert"]')).toBeNull()
  })

  it("reconciles an uncertain install response with the actual installed list before offering a retry", async () => {
    post.mockImplementationOnce(async () => { inventory = [nova()]; throw new Error("response lost") })
    await mount(); await click("接入 Nova")
    expect(button("管理 Nova")).toBeDefined()
    expect(document.querySelector('[role="alert"]')).toBeNull()
    expect(post).toHaveBeenCalledTimes(1)
  })

  it("clears an uncertain install error when a later inventory poll confirms the package", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] })
    post.mockImplementationOnce(async () => { inventory = [nova()]; throw new Error("response lost") })
    await mount()
    get.mockImplementationOnce(async () => { throw new Error("inventory unavailable") })
    await click("接入 Nova")
    expect(document.body.textContent).toContain("安装结果尚未确认")
    expect(button("接入 Nova").disabled).toBe(true)
    await settle(() => { vi.advanceTimersByTime(10_000) })
    expect(button("管理 Nova")).toBeDefined()
    expect(document.querySelector('[role="alert"]')).toBeNull()
    expect(post).toHaveBeenCalledTimes(1)
  })

  it("does not confirm a lost install response from an incomplete installation", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] })
    post.mockImplementationOnce(async () => {
      inventory = [{ ...nova(), status: "installing" }]
      throw new Error("response lost")
    })
    await mount(); await click("接入 Nova")
    expect(document.querySelector('[role="alert"]')?.textContent).toContain("安装结果尚未确认")
    await settle(() => { vi.advanceTimersByTime(10_000) })
    expect(document.querySelector('[role="alert"]')?.textContent).toContain("安装结果尚未确认")
    inventory = [nova()]
    await settle(() => { vi.advanceTimersByTime(10_000) })
    expect(document.querySelector('[role="alert"]')).toBeNull()
    expect(post).toHaveBeenCalledTimes(1)
  })

  it("does not turn a malformed inventory into an empty list or an enabled install action", async () => {
    get.mockImplementation(async (path) => path === "plugins" ? { plugins: { unknown: true } } : { servers: [] })
    await mount()
    expect(button("接入 Nova").disabled).toBe(true)
    expect(button("高级安装").disabled).toBe(true)
    await installed()
    expect(document.body.textContent).not.toContain("尚未接入应用")
    expect(document.querySelector('[role="alert"]')?.textContent).toContain("无法确认")
    get.mockImplementation(async (path) => path === "plugins" ? { plugins: [] } : { servers: [] })
    await click("重试")
    expect(document.body.textContent).toContain("尚未接入应用")
  })

  it("blocks reinstall if post-install inventory reconciliation fails", async () => {
    await mount()
    get.mockImplementation(async (path) => {
      if (path === "plugins") throw new Error("offline")
      return { servers: [] }
    })
    await click("接入 Nova")
    expect(button("接入 Nova").disabled).toBe(true)
    expect(document.body.textContent).toContain("无法确认已安装插件列表")
    expect(post).toHaveBeenCalledTimes(1)
  })

  it("shows existing package and connection state without declaring desktop permissions ready", async () => {
    inventory = [nova()]; servers = [server(true, "ready")]
    await mount()
    expect(button("接入 Nova")).toBeUndefined()
    await click("管理 Nova")
    expect(document.body.textContent).toContain("已连接")
    expect(document.body.textContent).toContain("尚未验证桌面权限")
    expect(document.body.textContent).toContain("尚不支持 Nova.app 设置")
    expect(post).not.toHaveBeenCalled()
  })

  it.each([
    ["stopped", "已启用 · 未连接"],
    ["ready", "已连接"],
    ["connecting", "连接中"],
    ["degraded", "降级"],
    ["error", "连接失败"],
    ["future-state", "状态未知"],
  ])("renders an enabled MCP connection with status %s without connecting", async (status, label) => {
    inventory = [nova()]; servers = [server(true, status)]
    await mount(); await installed()
    const toggle = document.querySelector('[role="switch"]')!
    expect(toggle.getAttribute("aria-checked")).toBe("true")
    expect(toggle.parentElement?.querySelector('[data-slot="badge"]')?.textContent).toBe(label)
    expect(post).not.toHaveBeenCalled()
  })

  it("updates actual MCP enable and connection state through the existing APIs", async () => {
    inventory = [nova()]; servers = [server()]
    await mount(); await installed()
    const toggle = () => document.querySelector<HTMLElement>('[role="switch"]')!
    expect(toggle().getAttribute("aria-checked")).toBe("false")
    await clickElement(toggle())
    expect(post).toHaveBeenLastCalledWith("mcp/servers/nova/connect")
    expect(toggle().getAttribute("aria-checked")).toBe("true")
    expect(document.body.textContent).toContain("已连接")
    await clickElement(toggle())
    expect(post).toHaveBeenLastCalledWith("mcp/servers/nova/disconnect")
    expect(toggle().getAttribute("aria-checked")).toBe("false")
    expect(document.body.textContent).toContain("已禁用")
  })

  it("keeps MCP runtime failure separate from successful package inventory", async () => {
    inventory = [{ ...nova(), version: "0.3.1" }]
    get.mockImplementation(async (path) => {
      if (path === "mcp/servers") throw new Error("unavailable")
      return { plugins: inventory }
    })
    await mount(); await installed()
    expect(document.body.textContent).toContain("无法确认连接状态")
    expect(document.querySelector('[role="switch"]')).toBeNull()
    expect(button("更新").disabled).toBe(false)
  })

  it("reconciles a failed connection action without optimistically enabling the server", async () => {
    inventory = [nova()]; servers = [server()]
    post.mockRejectedValueOnce(new Error("SECRET_RUNTIME_ERROR"))
    await mount(); await installed()
    await clickElement(document.querySelector<HTMLElement>('[role="switch"]')!)
    expect(document.querySelector('[role="switch"]')?.getAttribute("aria-checked")).toBe("false")
    expect(document.querySelector('[role="alert"]')?.textContent).toContain("无法确认连接变更结果")
    expect(document.body.textContent).not.toContain("SECRET_RUNTIME_ERROR")
  })

  it.each([true, false])("clears a lost toggle response when fresh runtime confirms enabled=%s", async (enabled) => {
    inventory = [nova()]; servers = [server(!enabled)]
    post.mockImplementationOnce(async () => { servers = [server(enabled)]; throw new Error("response lost") })
    await mount(); await installed()
    await clickElement(document.querySelector<HTMLElement>('[role="switch"]')!)
    expect(document.querySelector('[role="switch"]')?.getAttribute("aria-checked")).toBe(String(enabled))
    expect(document.querySelector('[role="alert"]')).toBeNull()
    expect(post).toHaveBeenCalledTimes(1)
  })

  it.each(["unknown", "unchanged"])("retains an uncertain toggle after %s runtime until a later poll confirms it", async (initialRead) => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] })
    inventory = [nova()]; servers = [server()]
    post.mockImplementationOnce(async () => { servers = [server(true)]; throw new Error("response lost") })
    await mount(); await installed()
    get.mockImplementationOnce(async () => ({ plugins: inventory }))
    get.mockImplementationOnce(async () => {
      if (initialRead === "unknown") throw new Error("runtime unavailable")
      return { servers: [server()] }
    })
    await clickElement(document.querySelector<HTMLElement>('[role="switch"]')!)
    expect(document.querySelector('[role="alert"]')?.textContent).toContain("无法确认连接变更结果")
    await settle(() => { vi.advanceTimersByTime(10_000) })
    expect(document.querySelector('[role="switch"]')?.getAttribute("aria-checked")).toBe("true")
    expect(document.querySelector('[role="alert"]')).toBeNull()
    expect(post).toHaveBeenCalledTimes(1)
  })

  it("does not let an older install intent clear a newer toggle error", async () => {
    const other = { ...nova(), id: "other", name: "Other Plugin" }
    inventory = [other]; servers = [server()]
    post.mockImplementationOnce(async () => { inventory = [other, nova()]; throw new Error("response lost") })
    await mount()
    get.mockImplementationOnce(async () => { throw new Error("inventory unavailable") })
    await click("接入 Nova")
    expect(document.body.textContent).toContain("安装结果尚未确认")
    inventory = [other, { ...nova(), status: "installing" }]
    await click("刷新")
    await installed()
    inventory = [other, nova()]
    post.mockRejectedValueOnce(new Error("connection failed"))
    await clickElement(document.querySelector<HTMLElement>('[role="switch"]')!)
    expect(document.querySelector('[role="alert"]')?.textContent).toContain("无法确认连接变更结果")
  })

  it("does not let an older toggle intent clear a newer install error", async () => {
    inventory = [nova()]; servers = [server()]
    post.mockRejectedValueOnce(new Error("connection failed"))
    await mount(); await installed()
    await clickElement(document.querySelector<HTMLElement>('[role="switch"]')!)
    inventory = []
    await click("刷新")
    await clickElement(tab("发现"))
    post.mockRejectedValueOnce(new Error("installation failed"))
    await click("接入 Nova")
    expect(document.querySelector('[role="alert"]')?.textContent).toContain("安装结果尚未确认")
    servers = [server(true)]
    await click("刷新")
    expect(document.querySelector('[role="alert"]')?.textContent).toContain("安装结果尚未确认")
  })

  it.each([
    ["0.3.7", "@bigduu/nova-plugin"],
    ["0.3.8", "@bigduu/nova"],
    ["0.3.10", "@bigduu/nova"],
    ["0.4.0", "@bigduu/nova"],
  ])("uses the matching Nova package for Bamboo's %s target and displays its receipt", async (version, pkg) => {
    novaAppSetup = missingNovaPlugin()
    vi.spyOn(apiClient, "getOnce").mockResolvedValue({ id: "nova", version })
    const source = { type: "npm" as const, package: pkg, version }
    post.mockImplementationOnce(async () => {
      inventory = [{ ...nova(), version, source }]
      return inventory[0]
    })
    await mount()
    expect(document.querySelector('article[aria-label="Nova"] a')?.getAttribute("href")).toBe("https://github.com/bigduu/Nova/releases")
    expect(document.querySelector(`a[href="https://www.npmjs.com/package/${pkg}/v/${version}"]`)).not.toBeNull()
    await click("接入 Nova")
    expect(post).toHaveBeenCalledExactlyOnceWith("plugins/install", { source })
    await installed()
    expect(document.body.textContent).toContain(`npm · ${pkg}@${version}`)
    expect(button("更新").disabled).toBe(true)
  })

  it("moves legacy Nova installs to the unified package and waits for the updated receipt", async () => {
    inventory = [nova()]
    vi.spyOn(apiClient, "getOnce").mockResolvedValue({ id: "nova", version: "0.3.8" })
    post.mockImplementationOnce(async () => {
      // A matching version with a stale pre-migration source is insufficient.
      inventory = [{ ...nova(), version: "0.3.8" }]
      return inventory[0]
    })
    await mount(); await installed(); await click("更新")
    const dialog = document.querySelector('[role="dialog"]')!
    expect(dialog.querySelector("input")?.value).toBe("@bigduu/nova@0.3.8")
    await clickElement([...dialog.querySelectorAll<HTMLButtonElement>("button")].at(-1)!)
    expect(post).toHaveBeenCalledExactlyOnceWith("plugins/nova/update", {
      source: { type: "npm", package: "@bigduu/nova", version: "0.3.8" },
    })
    expect(dialog.textContent).toContain("未确认 nova v0.3.8")
  })

  it("does not mark a CLI-only Nova package as an official connector", async () => {
    inventory = [{ ...nova(), name: "Legacy CLI", source: { ...fixtureSource, package: "@bigduu/nova" } }]
    await mount()
    expect(document.querySelector('article[aria-label="Legacy CLI"]')).not.toBeNull()
  })

  it.each(["0.3.2-beta.1", "0.3.2-rc.2+build.4", "0.3.1+build.1"])("offers stable updates to %s", async (version) => {
    inventory = [{ ...nova(), version, source: { ...fixtureSource, version } }]
    await mount(); await installed(); await click("更新")
    expect(document.querySelector<HTMLInputElement>('[role="dialog"] input')?.value).toBe("@bigduu/nova-plugin@0.3.2")
  })

  it.each(["0.3.2", "0.3.2+build.1", "0.4.0", "0.4.0-beta.1"])("never offers the same or an older release to %s", async (version) => {
    inventory = [{ ...nova(), version }]
    await mount(); await installed()
    expect(button("更新").disabled).toBe(true)
    expect(document.body.textContent).toContain(version.startsWith("0.3.2") ? "已是最新版本" : "当前源仅提供更旧")
    expect(post).not.toHaveBeenCalled()
  })

  it("prefills a newer Jiandu version across a minor version boundary and checks the actual receipt", async () => {
    inventory = [{ ...nova(), id: "jiandu", name: "Jiandu", source: officialSource("jiandu", "0.9.0")!, version: "0.9.0" }]
    vi.spyOn(apiClient, "getOnce").mockResolvedValue({ id: "jiandu", version: "0.10.0" })
    await mount(); await installed(); await click("更新")
    const dialog = document.querySelector('[role="dialog"]')!
    expect(dialog.querySelector("input")?.value).toBe("@bigduu/jiandu-plugin@0.10.0")
    await clickElement([...dialog.querySelectorAll<HTMLButtonElement>("button")].at(-1)!)
    expect(post).toHaveBeenCalledExactlyOnceWith("plugins/jiandu/update", { source: officialSource("jiandu", "0.10.0") })
    expect(dialog.textContent).toContain("未确认 jiandu v0.10.0")
  })

  it("does not guess a target when discovery fails for one publisher", async () => {
    jianduSetup = jianduReport()
    vi.spyOn(apiClient, "getOnce").mockImplementation(async (path) => {
      if (path.endsWith("nova/release")) throw new Error("timeout")
      return { id: "jiandu", version: "2.17.3" }
    })
    await mount()
    expect(button("接入 Nova").disabled).toBe(true)
    expect(button("接入 Jiandu").disabled).toBe(false)
    expect(document.body.textContent).toContain("2.17.3")
    expect(document.body.textContent).toContain("无法确认最新版本")
    expect(post).not.toHaveBeenCalled()
  })

  it("lets users dismiss a slow update and reports failure without a second POST", async () => {
    inventory = [{ ...nova(), version: "0.3.1" }]
    const pending = deferred<unknown>()
    post.mockReturnValueOnce(pending.promise)
    await mount(); await installed(); await click("更新")
    await clickElement([...document.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')].at(-1)!)
    await click("在后台继续")
    expect(document.querySelector('[role="dialog"]')).toBeNull()
    await clickElement(tab("发现"))
    expect(document.body.textContent).toContain("正在处理插件")
    await settle(() => pending.reject(new Error("failed download")))
    expect(document.body.textContent).toContain("failed download")
    expect(button("高级安装").disabled).toBe(false)
    expect(post).toHaveBeenCalledTimes(1)
  })

  it("allows Escape while removing and reconciles after the user switches tabs", async () => {
    inventory = [nova()]
    const pending = deferred<unknown>()
    remove.mockReturnValueOnce(pending.promise)
    await mount(); await installed(); await click("移除")
    const dialog = document.querySelector('[role="dialog"]')!
    await clickElement([...dialog.querySelectorAll<HTMLButtonElement>("button")].at(-1)!)
    await settle(() => dialog.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })))
    expect(document.querySelector('[role="dialog"]')).toBeNull()
    await clickElement(tab("发现"))
    await settle(() => { inventory = []; pending.resolve(undefined) })
    expect(button("接入 Nova").disabled).toBe(false)
    expect(remove).toHaveBeenCalledTimes(1)
  })

  function legacyNova(version: string, block?: string) {
    inventory = [{ ...nova(), version, registered: { mcp_server_ids: ["nova", "nova-chrome-devtools"] },
      source: { type: "url", url: `https://github.com/bigduu/Nova/releases/download/v${version}/nova-plugin-v${version}.tar.gz` } }]
    novaAppSetup = { ...missingNovaPlugin(), npm_version: "0.3.9",
      connector: { version, state: "verified", reason: null, migration_block: block } }
    return novaAppSetup
  }

  it("explains a Nova migration conflict in the dialog and after a refresh", async () => {
    const report = legacyNova("0.3.8")
    post.mockImplementationOnce(async () => {
      const code = "nova_registration_unverified"
      novaAppSetup = { ...report, connector: { ...report.connector, state: "unverified", reason: "unverified_install", migration_block: code } }
      throw new ApiError("Conflict", 409, "Conflict", JSON.stringify({ error: { type: "api_error", code, message: "/private/detail" } }))
    })
    await mount(); await installed(); await click("更新")
    const dialog = document.querySelector('[role="dialog"]')!
    await clickElement([...dialog.querySelectorAll<HTMLButtonElement>("button")].at(-1)!)
    expect(dialog.textContent).toContain("无法验证 Nova 的原始注册信息")
    expect(dialog.textContent).not.toContain("/private/detail")
    await click("取消")
    await click("刷新")
    expect(button("更新").disabled).toBe(true)
    expect(document.body.textContent).toContain("重新安装")
    expect(button("移除").disabled).toBe(false)
    expect(post).toHaveBeenCalledExactlyOnceWith("plugins/nova/update", { source: officialSource("nova", "0.3.9") })
  })

  it.each([["nova_mcp_modified", "恢复原始 MCP 设置"], ["nova_preset_modified", "恢复原始桌面预设"]])(
    "clears the Nova migration warning after restoring defaults for %s", async (code, guidance) => {
      legacyNova("0.3.3", code)
      await mount(); await installed()
      expect(button("更新").disabled).toBe(true)
      expect(document.body.textContent).toContain(guidance)
      legacyNova("0.3.3")
      await click("刷新")
      expect(button("更新").disabled).toBe(false)
      expect(document.body.textContent).not.toContain(guidance)
      expect(post).not.toHaveBeenCalled()
    })

  it.each(["older host", "stale version", "custom source", "sidecar retained", "no sidecar", "unknown code"])(
    "keeps a valid update action for %s", async variant => {
      const report = legacyNova("0.3.3", "nova_mcp_modified")
      if (variant === "older host") delete report.connector.migration_block
      if (variant === "stale version") report.connector.version = "0.3.8"
      if (variant === "custom source") inventory[0].source = { type: "url", url: "https://example.test/nova.zip" }
      if (variant === "sidecar retained") report.npm_version = "0.3.8"
      if (variant === "no sidecar") inventory[0].registered.mcp_server_ids = ["nova"]
      if (variant === "unknown code") report.connector.migration_block = "/private/detail"
      await mount(); await installed()
      expect(button("更新").disabled).toBe(false)
      expect(document.body.textContent).not.toContain("恢复原始 MCP 设置")
      expect(document.body.textContent).not.toContain("/private/detail")
    })

  it("offers an exact npm update for a previously recorded official URL", async () => {
    inventory = [{ ...nova(), version: "0.3.1", source: { type: "url", url: "https://github.com/bigduu/Nova/releases/download/v0.3.1/nova-plugin-v0.3.1.tar.gz" } }]
    await mount(); await installed(); await click("更新")
    const spec = document.querySelector<HTMLInputElement>('input[placeholder="@scope/plugin@1.2.3"]')!
    expect(spec.value).toBe("@bigduu/nova-plugin@0.3.2")
    expect(document.body.textContent).not.toContain("github.com")
    const save = () => clickElement([...document.querySelectorAll<HTMLButtonElement>("button")].filter((item) => item.textContent?.trim() === "更新").at(-1)!)
    await fill(spec, "@bigduu/nova-plugin@latest")
    await save()
    expect(post).not.toHaveBeenCalled()
    await fill(spec, "@bigduu/nova-plugin@0.3.2")
    await save()
    expect(post).toHaveBeenCalledExactlyOnceWith("plugins/nova/update", { source: fixtureSource })
  })

  it("shows the exact Jiandu package instead of a tarball link during trust review", async () => {
    jianduSetup = { ...untrustedJiandu(), release: { version: "0.9.0", sha256: "a".repeat(64),
      manifest_url: "https://registry.npmjs.org/@bigduu/jiandu-plugin/-/jiandu-plugin-0.9.0.tgz" } }
    await mount(); await click("信任 Jiandu 官方发布者")
    const dialog = document.querySelector('[role="dialog"]')!
    expect(dialog.textContent).toContain("npm · @bigduu/jiandu-plugin@0.9.0")
    expect(dialog.textContent).not.toContain(".tgz")
  })

  it.each(["nova", "jiandu"])("keeps custom %s packages distinct from the official catalog", async (id) => {
    inventory = [{ ...nova(), id, name: "Custom bundle", source: { type: "url", url: "https://example.test/custom.zip" } }]
    await mount()
    const custom = document.querySelector('article[aria-label="Custom bundle"]')!
    expect(custom.textContent).toContain("自定义来源")
    expect(custom.textContent).not.toContain("官方")
    await click("管理 Custom bundle")
    expect(document.querySelector('li[aria-label="Custom bundle"]')?.textContent).toContain("https://example.test/custom.zip")
    expect(post).not.toHaveBeenCalled()
  })

  it("prefers fresh independent setup to an outdated discovery receipt after refresh fails", async () => {
    inventory = [nova()]
    novaAppSetup = novaAppReport()
    await mount()
    expect(button("管理 Nova")).toBeDefined()
    get.mockImplementationOnce(async () => { throw new Error("unavailable") })
    await click("刷新")
    expect(button("管理 Nova")).toBeUndefined()
    expect(button("安装 Nova.app（本地 ad-hoc）").disabled).toBe(false)
    expect(post).not.toHaveBeenCalled()
  })

  it("keeps advanced URL installation and installed package updates", async () => {
    post.mockImplementationOnce(async () => {
      inventory = [{ ...nova(), source: { type: "url", url: "https://example.test/custom.zip" } }]
      return inventory[0]
    })
    await mount(); await click("高级安装")
    await fill(document.querySelector<HTMLInputElement>('input[placeholder="https://example.com/plugin.zip"]')!, "https://example.test/custom.zip")
    await click("安装")
    expect(post).toHaveBeenLastCalledWith("plugins/install", { source: { type: "url", url: "https://example.test/custom.zip", sha256: undefined } })
    await click("更新")
    const url = document.querySelector<HTMLInputElement>('input[placeholder="https://example.com/plugin.zip"]')!
    expect(url.value).toBe("https://example.test/custom.zip")
    await fill(url, "https://example.test/update.zip")
    await clickElement([...document.querySelectorAll<HTMLButtonElement>("button")].filter((item) => item.textContent?.trim() === "更新").at(-1)!)
    expect(post).toHaveBeenLastCalledWith("plugins/nova/update", { source: { type: "url", url: "https://example.test/update.zip", sha256: undefined } })
  })

  it("installs Jiandu.app independently of inventory and never installs the npm package", async () => {
    jianduSetup = jianduDesktop()
    get.mockImplementation(async path => {
      if (path === "plugins") throw new Error("unavailable")
      return path === "plugins/jiandu/setup" ? jianduSetup : { servers }
    })
    const pending = deferred<unknown>()
    post.mockReturnValueOnce(pending.promise)
    await mount()
    expect(document.body.textContent).toContain("无需接入 Bamboo")
    expect(document.body.textContent).toContain("已签名的开发版")
    expect(document.body.textContent).not.toContain("自动为开发版签名")
    expect(button("安装 Jiandu.app").disabled).toBe(false)
    expect(button("更新 Jiandu.app")).toBeUndefined()
    await click("安装 Jiandu.app")
    expect(button("正在安装 Jiandu.app…").disabled).toBe(true)
    expect(button("接入 Jiandu").disabled).toBe(true)
    await settle(() => { jianduSetup = jianduDesktop("0.10.2"); pending.reject(new Error("response lost")) })
    expect(document.body.textContent).toContain("无需更新")
    expect(document.body.textContent).not.toContain("尚未确认 Jiandu.app")
    expect(post).toHaveBeenCalledExactlyOnceWith("plugins/jiandu/app/install", { artifact_id: "desktop-release" })
  })

  it("updates the desktop build from the added view and waits for the exact receipt", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] })
    jianduSetup = jianduDesktop("0.9.8")
    inventory = [{ ...nova(), id: "jiandu", source: officialSource("jiandu", "0.3.2")! }]
    post.mockResolvedValueOnce(jianduDesktop("0.10.2"))
    await mount()
    expect(button("更新 Jiandu.app").disabled).toBe(false)
    await click("管理 Jiandu")
    expect(document.body.textContent).toContain("v0.9.8 → v0.10.2")
    expect(document.body.textContent).toContain("请先退出 Jiandu.app")
    await click("更新 Jiandu.app")
    expect(document.querySelector('[role="alert"]')?.textContent).toContain("尚未确认 Jiandu.app")
    jianduSetup = jianduDesktop("0.10.2")
    jianduSetup.desktop!.app!.path = "/different/Jiandu.app"
    await settle(() => { vi.advanceTimersByTime(10_000) })
    expect(document.querySelector('[role="alert"]')?.textContent).toContain("尚未确认 Jiandu.app")
    jianduSetup = jianduDesktop("0.10.2")
    await settle(() => { vi.advanceTimersByTime(10_000) })
    expect(document.querySelector('[role="alert"]')).toBeNull()
    expect(post).toHaveBeenCalledExactlyOnceWith("plugins/jiandu/app/update", { artifact_id: "desktop-release", app_version: "0.9.8" })
  })

  it.each(["artifact", "checksum", "app", "version", "disabled", "signing", "legacy"])("blocks stale Jiandu.app %s", async change => {
    jianduSetup = jianduDesktop("0.9.8")
    await mount()
    jianduSetup = jianduDesktop("0.9.8")
    const desktop = jianduSetup.desktop!
    if (change === "artifact") desktop.artifact!.artifact_id = "changed"
    if (change === "checksum") desktop.artifact!.sha256 = "0".repeat(64)
    if (change === "app") desktop.app!.path = "/other/Jiandu.app"
    if (change === "version") desktop.app!.version = "0.9.9"
    if (change === "disabled") desktop.update = { available: false, reason: "app_running" }
    if (change === "signing") desktop.local_signing = true
    if (change === "legacy") delete jianduSetup.desktop
    await click("更新 Jiandu.app")
    expect(document.querySelector('[role="alert"]')?.textContent).toContain(change === "disabled" ? "正在运行" : "安装包已变化")
    expect(post).not.toHaveBeenCalled()
  })

  it.each([
    ["app_not_managed", "原安装来源"], ["app_running", "正在运行"],
    ["source_not_trusted", "下载来源"], ["publisher_not_trusted", "发布者"],
  ])("keeps Jiandu.app inactive for %s", async (reason, hint) => {
    jianduSetup = jianduDesktop("0.9.8")
    jianduSetup.desktop!.update = { available: false, reason }
    await mount()
    expect(document.body.textContent).toContain(hint)
    expect(button("更新 Jiandu.app")).toBeUndefined()
    expect(button("安装 Jiandu.app")).toBeUndefined()
    expect(post).not.toHaveBeenCalled()
  })

  it.each([
    ["jiandu", "安装 Jiandu.app", false], ["jiandu", "更新 Jiandu.app", true],
    ["nova", "安装 Nova.app（本地 ad-hoc）", false], ["nova", "更新 Nova.app", true],
  ] as const)("explains automatic signing and a single failed %s request for %s", async (app, label, updating) => {
    if (app === "jiandu") {
      jianduSetup = jianduDesktop(updating ? "0.9.8" : undefined)
      jianduSetup.desktop!.local_signing = true
    } else novaAppSetup = updating ? updatableNova() : novaAppReport()
    post.mockRejectedValueOnce(new ApiError("Conflict", 409, "Conflict", JSON.stringify({
      error: { type: "official_" + app + "_unavailable", reason: "local_sign_failed" },
    })))
    await mount()
    expect(document.body.textContent).toContain("运行 Bamboo 的 Mac 会自动为开发版签名")
    expect(document.body.textContent).toContain("此签名不等于 Apple 公证，macOS 仍可能阻止打开应用")
    await click(label)
    expect(document.querySelector('[role="alert"]')?.textContent).toContain(app === "nova" ? "Nova.app 本地签名失败" : "Jiandu.app 本地签名失败")
    expect(document.body.textContent).not.toContain("local_sign_failed")
    expect(post).toHaveBeenCalledTimes(1)
  })

  describe.each(["nova", "jiandu"] as const)("%s launch verification", id => {
    const isNova = id === "nova"
    const name = isNova ? "Nova.app" : "Jiandu.app"
    const install = isNova ? "安装 Nova.app（本地 ad-hoc）" : "安装 Jiandu.app"
    const update = "更新 " + name
    const setup = (state: "missing" | "older" | "installed", enabled = true) => {
      if (isNova) {
        novaAppSetup = state === "older" ? updatableNova() : state === "installed" ? startableNovaApp() : novaAppReport()
        novaAppSetup.launch_verification = enabled
        return novaAppSetup
      }
      jianduSetup = jianduDesktop(state === "older" ? "0.9.8" : state === "installed" ? "0.10.2" : undefined)
      jianduSetup.desktop!.launch_verification = enabled
      return jianduSetup
    }

    it.each(["opened", "repaired"] as const)("requires a matching receipt and independent GET for %s", async result => {
      vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] })
      const receipt = setup("installed")
      const desktop = receipt.plugin_id === "nova" ? receipt : receipt.desktop!
      desktop.launch_result = result
      const updating = result === "repaired"
      setup(updating ? "older" : "missing")
      post.mockResolvedValueOnce(receipt)
      await mount()
      expect(document.body.textContent).toContain("自动打开应用")
      expect(document.body.textContent).toContain("最多尝试修复一次")
      expect(document.body.textContent).not.toContain("手动打开")
      await click(updating ? update : install)
      const message = updating ? "已修复应用并确认成功打开" : "已确认应用成功打开"
      expect(document.body.textContent).not.toContain(message)
      expect(document.querySelector('[role="alert"]')).not.toBeNull()
      setup("installed")
      await settle(() => { vi.advanceTimersByTime(10_000) })
      expect(document.body.textContent).toContain(message)
      if (isNova) {
        expect(document.body.textContent).toContain("启动检查无法验证这些权限")
        expect(document.body.textContent).toContain("此页面不会持续监测运行状态")
        expect(document.body.textContent).not.toContain("应用运行与桌面权限尚未验证")
      }
      expect(document.querySelector('[role="alert"]')).toBeNull()
      expect(post).toHaveBeenCalledTimes(1)
    })

    it.each([
      ["launch_failed", "未能启动"],
      ["launch_rolled_back", "已恢复旧版"],
      ["launch_unconfirmed", "其他副本"],
    ])("preserves %s after a setup refresh and never retries", async (reason, guidance) => {
      const updating = reason === "launch_rolled_back"
      setup(updating ? "older" : "missing")
      post.mockImplementationOnce(async () => {
        if (!updating) setup("installed")
        throw new ApiError("Conflict", 409, "Conflict", JSON.stringify({
          error: { type: "official_" + id + "_unavailable", reason },
        }))
      })
      await mount()
      await click(updating ? update : install)
      await click("刷新")
      const alert = document.querySelector('[role="alert"]')?.textContent
      expect(alert).toContain(name)
      expect(alert).toContain(guidance)
      expect(alert).not.toContain(reason)
      expect(post).toHaveBeenCalledTimes(1)
    })

    it.each(["lost", "wrong artifact", "unknown result"])("does not infer launch from installation when receipt is %s", async problem => {
      setup("missing")
      post.mockImplementationOnce(async () => {
        const receipt = setup("installed")
        const desktop = receipt.plugin_id === "nova" ? receipt : receipt.desktop!
        setup("installed")
        if (problem === "lost") throw new Error("timeout")
        if (problem === "wrong artifact") desktop.artifact!.sha256 = "0".repeat(64)
        Object.assign(desktop, { launch_result: problem === "unknown result" ? "started" : "opened" })
        return receipt
      })
      await mount()
      await click(install)
      expect(document.querySelector('[role="alert"]')?.textContent).toContain("无法确认 " + name + " 是否已打开")
      expect(document.body.textContent).not.toContain("已确认应用成功打开")
      expect(post).toHaveBeenCalledTimes(1)
    })

    it("stops when launch verification is newly enabled between review and submission", async () => {
      setup("missing", false)
      await mount()
      expect(document.body.textContent).not.toContain("自动打开应用")
      setup("missing")
      await click(install)
      expect(post).not.toHaveBeenCalled()
      expect(document.body.textContent).toContain("自动打开应用")
    })
  })

  it("reports Jiandu.app checksum rejection without an automatic retry", async () => {
    jianduSetup = jianduDesktop()
    post.mockRejectedValueOnce(new ApiError("Conflict", 409, "Conflict", JSON.stringify({
      error: { type: "official_jiandu_unavailable", reason: "archive_checksum_mismatch" },
    })))
    await mount(); await click("安装 Jiandu.app")
    expect(document.querySelector('[role="alert"]')?.textContent).toContain("Jiandu.app 安装包校验和不一致")
    expect(post).toHaveBeenCalledTimes(1)
  })

  it("points Jiandu.app to the verified Bamboo memory folder on macOS", async () => {
    inventory = [{ ...nova(), id: "jiandu", source: officialSource("jiandu", "0.3.2")! }]
    jianduSetup = { ...jianduReport(true), host: { os: "macos", arch: "aarch64", libc: null, supported: true, reason: null },
      external_client: { command: "/fixture/bin/jiandu", args: ["--data-dir", "/fixture/Bamboo Memory"] } }
    await mount(); await click("管理 Jiandu")
    const paragraphs = [...document.querySelectorAll('li[aria-label="Jiandu"] p')]
    expect(paragraphs.find(node => node.textContent?.includes("Jiandu.app"))?.textContent).toContain("选择此文件夹：/fixture/Bamboo Memory")
    expect(post).not.toHaveBeenCalled()
  })

  it.each(["nova", "jiandu"] as const)("limits %s removal to the integration", async (id) => {
    inventory = [{ ...nova(), id, source: officialSource(id, "0.3.2")! }]
    await mount(); await installed(); await click("移除")
    const dialog = document.querySelector('[role="dialog"]')!
    expect(dialog.textContent).toContain(id === "nova" ? "从 Bamboo 移除 Nova 集成" : "从 Bamboo 移除 Jiandu 集成")
    expect(dialog.textContent).toContain("保留桌面应用")
    expect(dialog.textContent).not.toContain("确定删除")
    expect(remove).not.toHaveBeenCalled()
  })

  it("removes only the selected package through the existing uninstall endpoint", async () => {
    inventory = [nova()]; servers = [server()]
    await mount(); await installed(); await click("移除")
    const dialog = document.querySelector('[role="dialog"]')!
    expect(dialog.textContent).toContain("Nova")
    expect(dialog.textContent).toContain("保留桌面应用")
    await clickElement([...dialog.querySelectorAll<HTMLButtonElement>("button")].find((item) => item.textContent?.trim() === "移除")!)
    expect(remove).toHaveBeenCalledExactlyOnceWith("plugins/nova")
    expect(document.body.textContent).toContain("尚未接入应用")
  })

  it("closes the removal dialog when reconciliation confirms a lost response was applied", async () => {
    inventory = [nova()]; servers = [server()]
    remove.mockImplementationOnce(async () => {
      inventory = []; servers = []
      throw new Error("response lost")
    })
    await mount(); await installed(); await click("移除")
    const dialog = document.querySelector('[role="dialog"]')!
    await clickElement([...dialog.querySelectorAll<HTMLButtonElement>("button")].find((item) => item.textContent?.trim() === "移除")!)
    expect(remove).toHaveBeenCalledExactlyOnceWith("plugins/nova")
    expect(document.querySelector('[role="dialog"]')).toBeNull()
    expect(document.body.textContent).toContain("尚未接入应用")
    expect(document.body.textContent).not.toContain("response lost")
  })

  it("keeps uncertain removal open when inventory reconciliation fails", async () => {
    inventory = [nova()]; servers = [server()]
    remove.mockImplementationOnce(async () => {
      inventory = []; servers = []
      throw new Error("response lost")
    })
    await mount(); await installed(); await click("移除")
    get.mockImplementation(async (path) => {
      if (path === "plugins") throw new Error("inventory unavailable")
      return { servers }
    })
    const dialog = document.querySelector('[role="dialog"]')!
    await clickElement([...dialog.querySelectorAll<HTMLButtonElement>("button")].find((item) => item.textContent?.trim() === "移除")!)
    expect(document.querySelector('[role="dialog"]')?.textContent).toContain("response lost")
    expect(document.body.textContent).not.toContain("尚未接入应用")
    const retry = [...dialog.querySelectorAll<HTMLButtonElement>("button")].find((item) => item.textContent?.trim() === "移除")!
    expect(retry.disabled).toBe(true)
    expect(remove).toHaveBeenCalledExactlyOnceWith("plugins/nova")
  })

  it.each(["unknown", "unchanged"])("closes uncertain removal after %s inventory when a later poll confirms absence", async (initialRead) => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] })
    inventory = [nova()]; servers = [server()]
    remove.mockImplementationOnce(async () => {
      inventory = []; servers = []
      throw new Error("response lost")
    })
    await mount(); await installed(); await click("移除")
    get.mockImplementationOnce(async () => {
      if (initialRead === "unknown") throw new Error("inventory unavailable")
      return { plugins: [nova()] }
    })
    const dialog = document.querySelector('[role="dialog"]')!
    await clickElement([...dialog.querySelectorAll<HTMLButtonElement>("button")].find((item) => item.textContent?.trim() === "移除")!)
    expect(document.querySelector('[role="dialog"]')?.textContent).toContain("response lost")
    expect(document.body.textContent).not.toContain("尚未接入应用")
    await settle(() => { vi.advanceTimersByTime(10_000) })
    expect(document.querySelector('[role="dialog"]')).toBeNull()
    expect(document.body.textContent).toContain("尚未接入应用")
    expect(document.body.textContent).not.toContain("response lost")
    expect(remove).toHaveBeenCalledExactlyOnceWith("plugins/nova")
  })

  it("keeps a different removal dialog open when a later poll confirms the first target is absent", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] })
    const other = { ...nova(), id: "other", name: "Other Plugin" }
    inventory = [nova(), other]
    remove.mockRejectedValueOnce(new Error("response lost"))
    await mount(); await installed(); await click("移除")
    const dialog = document.querySelector('[role="dialog"]')!
    await clickElement([...dialog.querySelectorAll<HTMLButtonElement>("button")].find((item) => item.textContent?.trim() === "移除")!)
    await click("取消")
    await clickElement(document.querySelector<HTMLButtonElement>('li[aria-label="Other Plugin"] button:last-child')!)
    inventory = [other]
    await settle(() => { vi.advanceTimersByTime(10_000) })
    expect(document.querySelector('[role="dialog"]')?.textContent).toContain("Other Plugin")
    expect(document.querySelector('[role="dialog"]')?.textContent).not.toContain("response lost")
    expect(remove).toHaveBeenCalledExactlyOnceWith("plugins/nova")
  })

  it("fences a stale automatic poll from undoing a completed installation", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] })
    const stale = deferred<unknown>()
    let reads = 0
    get.mockImplementation(async (path) => {
      if (path !== "plugins") return { servers: [] }
      reads += 1
      return reads === 2 ? stale.promise : { plugins: inventory }
    })
    await mount()
    await settle(() => { vi.advanceTimersByTime(10_000) })
    await click("接入 Nova")
    expect(button("管理 Nova")).toBeDefined()
    await settle(() => { stale.resolve({ plugins: [] }) })
    expect(button("管理 Nova")).toBeDefined()
    expect(button("接入 Nova")).toBeUndefined()
  })

  it("installs Jiandu through the source-fixed action and confirms setup before copying", async () => {
    jianduSetup = jianduReport()
    const pending = deferred<unknown>()
    post.mockReturnValueOnce(pending.promise)
    await mount(); await click("接入 Jiandu")
    expect(button("安装中…").disabled).toBe(true)
    expect(post).toHaveBeenCalledExactlyOnceWith("plugins/official/jiandu/install", { version: "0.3.2" })
    expect(copy).not.toHaveBeenCalled()
    await settle(() => { jianduSetup = jianduReport(true); pending.resolve(nova()) })
    expect(button("复制 MCP 配置").disabled).toBe(false)
    expect(document.body.textContent).toContain("在 Jiandu.app 中")
    expect(document.body.textContent).toContain("同一台电脑")
    expect(servers).toEqual([])
    const fresh = { ...jianduReport(true), external_client: { command: "/new/jiandu", args: ["--data-dir", "/new/active root"] as ["--data-dir", string] } }
    jianduSetup = fresh
    await click("复制 MCP 配置")
    expect(copy).toHaveBeenCalledExactlyOnceWith(JSON.stringify({ mcpServers: { jiandu: fresh.external_client } }, null, 2))
    expect(document.body.textContent).toContain("已复制配置")
    expect(post).toHaveBeenCalledTimes(1)
  })

  it("installs Jiandu from its verified setup when unrelated plugin inventory is unavailable", async () => {
    jianduSetup = jianduReport()
    get.mockImplementation(async (path) => {
      if (path === "plugins") throw new Error("inventory unavailable")
      return path === "plugins/jiandu/setup" ? jianduSetup : { servers }
    })
    post.mockImplementationOnce(async () => { jianduSetup = jianduReport(true); return nova() })
    await mount()
    expect(button("接入 Jiandu").disabled).toBe(false)
    expect(button("接入 Nova").disabled).toBe(true)
    expect(button("高级安装").disabled).toBe(true)
    await click("接入 Jiandu")
    expect(post).toHaveBeenCalledExactlyOnceWith("plugins/official/jiandu/install", { version: "0.3.2" })
    expect(button("复制 MCP 配置").disabled).toBe(false)
    expect(document.body.textContent).not.toContain("尚未确认 Jiandu")
    expect(servers).toEqual([])
  })

  it("copies fresh verified Jiandu paths when unrelated plugin inventory is unavailable", async () => {
    jianduSetup = jianduReport(true)
    get.mockImplementation(async (path) => {
      if (path === "plugins") throw new Error("inventory unavailable")
      return path === "plugins/jiandu/setup" ? jianduSetup : { servers }
    })
    await mount()
    expect(button("复制 MCP 配置").disabled).toBe(false)
    expect(button("接入 Nova").disabled).toBe(true)
    expect(button("高级安装").disabled).toBe(true)
    const fresh = { ...jianduReport(true), external_client: { command: "/fresh/jiandu", args: ["--data-dir", "/fresh/active root"] as ["--data-dir", string] } }
    jianduSetup = fresh
    await click("复制 MCP 配置")
    expect(copy).toHaveBeenCalledExactlyOnceWith(JSON.stringify({ mcpServers: { jiandu: fresh.external_client } }, null, 2))
    expect(document.body.textContent).toContain("已复制配置")
    expect(post).not.toHaveBeenCalled()
  })

  it.each(["unsupported", "untrusted", "unverified", "incomplete"])("withholds Jiandu actions for %s setup", async (state) => {
    jianduSetup = jianduReport()
    jianduSetup.install = { available: false, reason: state }
    if (state === "unsupported") jianduSetup.host = { ...jianduSetup.host, supported: false, reason: "unsupported_host" }
    if (state === "untrusted") jianduSetup.trust = { trusted: false, reason: "publisher_not_trusted" }
    if (state === "unverified" || state === "incomplete") jianduSetup.installed = { state: state === "incomplete" ? "installing" : "unverified", version: "0.3.2", reason: null }
    await mount()
    expect(button("接入 Jiandu").disabled).toBe(true)
    expect(button("复制 MCP 配置")).toBeUndefined()
    expect(post).not.toHaveBeenCalled(); expect(copy).not.toHaveBeenCalled()
  })

  it("keeps a successful install response unconfirmed until a fresh setup says ready", async () => {
    jianduSetup = jianduReport()
    await mount(); await click("接入 Jiandu")
    expect(document.querySelector('[role="alert"]')?.textContent).toContain("尚未确认 Jiandu")
    expect(button("复制 MCP 配置")).toBeUndefined()
    expect(copy).not.toHaveBeenCalled()
  })

  it("reconciles a lost Jiandu install response through a later setup poll", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] })
    jianduSetup = jianduReport()
    await mount()
    post.mockImplementationOnce(async () => { jianduSetup = jianduReport(true); throw new Error("response lost") })
    get.mockImplementationOnce(async () => ({ plugins: [] }))
    get.mockImplementationOnce(async () => ({ servers: [] }))
    get.mockRejectedValueOnce(new Error("setup temporarily unavailable"))
    await click("接入 Jiandu")
    expect(button("接入 Jiandu").disabled).toBe(true)
    expect(document.body.textContent).toContain("尚未确认 Jiandu")
    await settle(() => { vi.advanceTimersByTime(10_000) })
    expect(button("复制 MCP 配置").disabled).toBe(false)
    expect(document.querySelector('[role="alert"]')).toBeNull()
    expect(post).toHaveBeenCalledTimes(1)
  })

  it("does not copy stale client paths when fresh verification no longer passes", async () => {
    jianduSetup = jianduReport(true)
    await mount()
    jianduSetup = { ...jianduReport(), install: { available: false, reason: "already_installed" }, installed: { state: "unverified", version: "0.3.2", reason: "invalid_managed_files" } }
    await click("复制 MCP 配置")
    expect(copy).not.toHaveBeenCalled()
    expect(button("复制 MCP 配置")).toBeUndefined()
    expect(document.body.textContent).toContain("未复制配置")
  })

  it("reconciles a duplicate-install conflict only through the fresh setup report", async () => {
    jianduSetup = jianduReport()
    post.mockImplementationOnce(async () => { jianduSetup = jianduReport(true); throw new ApiError("Conflict", 409, "Conflict") })
    await mount(); await click("接入 Jiandu")
    expect(button("复制 MCP 配置").disabled).toBe(false)
    expect(document.querySelector('[role="alert"]')).toBeNull()
    expect(post).toHaveBeenCalledExactlyOnceWith("plugins/official/jiandu/install", { version: "0.3.2" })
  })

  it("does not let delayed Jiandu confirmation clear a newer Nova operation error", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] })
    jianduSetup = jianduReport()
    await mount()
    post.mockRejectedValue(new Error("response lost"))
    get.mockImplementationOnce(async () => ({ plugins: [] }))
    get.mockImplementationOnce(async () => ({ servers: [] }))
    get.mockRejectedValueOnce(new Error("setup unavailable"))
    await click("接入 Jiandu")
    await click("接入 Nova")
    jianduSetup = jianduReport(true)
    await settle(() => { vi.advanceTimersByTime(10_000) })
    expect(document.querySelector('[role="alert"]')?.textContent).toContain("若 Nova 仍未出现")
    expect(button("复制 MCP 配置").disabled).toBe(false)
    expect(post).toHaveBeenCalledTimes(2)
  })

  it("withholds copying when the fresh setup request fails and reports clipboard failure safely", async () => {
    jianduSetup = jianduReport(true)
    await mount()
    get.mockRejectedValueOnce(new Error("SECRET_SETUP_DETAILS"))
    await click("复制 MCP 配置")
    expect(copy).not.toHaveBeenCalled()
    expect(document.body.textContent).not.toContain("SECRET_SETUP_DETAILS")
    copy.mockRejectedValueOnce(new Error("SECRET_CLIPBOARD_DETAILS"))
    await click("复制 MCP 配置")
    expect(document.body.textContent).toContain("无法检查或复制配置")
    expect(document.body.textContent).not.toContain("SECRET_CLIPBOARD_DETAILS")
    expect(document.body.textContent).not.toContain("已复制配置")
  })

  it("checks the reviewed Nova.app update again, posts once, and requires a fresh observation", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] })
    novaAppSetup = updatableNova()
    const pending = deferred<unknown>()
    post.mockReturnValueOnce(pending.promise)
    await mount()
    expect(document.body.textContent).toContain("v0.3.0 → v0.3.1")
    expect(document.body.textContent).toContain("请先退出 Nova.app")
    expect(document.body.textContent).toContain("重新授予辅助功能和屏幕录制权限")
    expect(document.body.textContent).not.toContain("请手动将 Nova.app 更新")
    expect(button("安装 Nova.app（本地 ad-hoc）")).toBeUndefined()
    expect(post).not.toHaveBeenCalled()
    await click("更新 Nova.app")
    expect(button("正在更新 Nova.app…").disabled).toBe(true)
    await click("正在更新 Nova.app…")
    expect(post).toHaveBeenCalledExactlyOnceWith("plugins/nova/app/update", { artifact_id: "fixture-reviewed-app", app_version: "0.3.0" })
    await settle(() => { pending.resolve(novaAppReport(true)) })
    expect(document.querySelector('[role="alert"]')?.textContent).toContain("尚未确认 Nova.app 更新结果")
    novaAppSetup = novaAppReport(true)
    novaAppSetup.artifact!.sha256 = "b".repeat(64)
    await settle(() => { vi.advanceTimersByTime(10_000) })
    expect(document.querySelector('[role="alert"]')?.textContent).toContain("尚未确认 Nova.app 更新结果")
    novaAppSetup = novaAppReport(true)
    await settle(() => { vi.advanceTimersByTime(10_000) })
    expect(document.querySelector('[role="alert"]')).toBeNull()
    expect(document.body.textContent).toContain("已检测到 Nova.app")
    expect(button("更新 Nova.app")).toBeUndefined()
    expect(post).toHaveBeenCalledTimes(1)
  })

  it("offers a host-approved upgrade of an older compatible build", async () => {
    novaAppSetup = updatableNova()
    novaAppSetup.app!.connector_compatible = true
    await mount()
    expect(button("更新 Nova.app").disabled).toBe(false)
    expect(document.body.textContent).toContain("请先退出 Nova.app")
    expect(post).not.toHaveBeenCalled()
  })

  it("explains a blocked upgrade of a compatible older build", async () => {
    novaAppSetup = updatableNova()
    novaAppSetup.app!.connector_compatible = true
    novaAppSetup.update = { available: false, reason: "app_running" }
    await mount()
    expect(button("更新 Nova.app")).toBeUndefined()
    expect(document.body.textContent).toContain("仍在运行")
    expect(post).not.toHaveBeenCalled()
  })

  it.each(["version", "path", "artifact", "checksum", "disabled", "legacy"])("does not update after a stale %s", async field => {
    novaAppSetup = updatableNova()
    await mount()
    const changed = updatableNova()
    if (field === "version") changed.app!.version = "0.2.9"
    if (field === "path") changed.app!.path = "/new/Nova.app"
    if (field === "artifact") changed.artifact!.artifact_id = "different"
    if (field === "checksum") changed.artifact!.sha256 = "b".repeat(64)
    if (field === "disabled") changed.update = { available: false, reason: "app_running" }
    if (field === "legacy") delete changed.update
    novaAppSetup = changed
    await click("更新 Nova.app")
    expect(post).not.toHaveBeenCalled()
    expect(document.querySelector('[role="alert"]')?.textContent).toContain(field === "disabled" ? "仍在运行" : "更新包已变化")
  })

  it.each([
    ["app_running", "仍在运行"],
    ["app_not_managed", "原安装来源"],
    ["app_not_older", "不低于可用版本"],
    ["artifact_unavailable", "尚无已接受的匹配 Nova.app 安装包"],
    ["connector_version_mismatch", "更新包与 Bamboo 集成版本不匹配"],
  ])("withholds update and explains %s", async (reason, guidance) => {
    novaAppSetup = { ...updatableNova(), update: { available: false, reason } }
    await mount()
    expect(document.body.textContent).toContain(guidance)
    expect(button("更新 Nova.app")).toBeUndefined()
    expect(button("安装 Nova.app（本地 ad-hoc）")).toBeUndefined()
    expect(post).not.toHaveBeenCalled()
  })

  it.each([
    ["app_running", "仍在运行"],
    ["app_changed", "更新包已变化"],
    ["artifact_changed", "更新包已变化"],
    ["archive_checksum_mismatch", "校验和不一致"],
    ["update_failed", "更新失败"],
    ["update_unconfirmed", "尚未确认 Nova.app 更新结果"],
    ["unrecognized", "尚未确认 Nova.app 更新结果"],
  ])("explains the update refusal %s without retries or raw errors", async (reason, guidance) => {
    novaAppSetup = updatableNova()
    post.mockRejectedValueOnce(new ApiError("Conflict", 409, "Conflict",
      JSON.stringify({ error: { type: "official_nova_unavailable", reason } })))
    await mount(); await click("更新 Nova.app")
    expect(document.querySelector('[role="alert"]')?.textContent).toContain(guidance)
    expect(document.body.textContent).not.toContain(reason)
    expect(post).toHaveBeenCalledTimes(1)
  })

  it("installs the GET-selected Nova app explicitly and waits for fresh passive confirmation", async () => {
    novaAppSetup = novaAppReport()
    const pending = deferred<unknown>(); post.mockReturnValueOnce(pending.promise)
    await mount(); await click("安装 Nova.app（本地 ad-hoc）")
    expect(post).toHaveBeenCalledExactlyOnceWith("plugins/nova/app/install", { artifact_id: "fixture-reviewed-app" })
    expect(button("安装中…").disabled).toBe(true)
    await settle(() => { novaAppSetup = novaAppReport(true); pending.resolve(novaAppSetup) })
    expect(document.body.textContent).toContain("已检测到 Nova.app")
    expect(document.body.textContent).toContain("尚未验证桌面权限")
    expect(document.querySelector('[role="alert"]')).toBeNull()
    expect(button("重连 Nova 桌面连接").disabled).toBe(true)
    expect(post).toHaveBeenCalledTimes(1)
  })

  it("reports the server's finite reason when a pinned archive no longer matches its checksum", async () => {
    novaAppSetup = novaAppReport()
    // Exactly how bamboo rejects the republished Nova v0.3.1 assets: the accepted
    // digest no longer describes the published bytes, so nothing was installed.
    post.mockRejectedValueOnce(new ApiError("Conflict", 409, "Conflict",
      JSON.stringify({ error: { type: "official_nova_unavailable", reason: "archive_checksum_mismatch" } })))
    await mount(); await click("安装 Nova.app（本地 ad-hoc）")
    expect(document.body.textContent).toContain("校验和不一致")
    expect(document.body.textContent).not.toContain("archive_checksum_mismatch")
    expect(post).toHaveBeenCalledTimes(1)
  })

  it("falls back to the generic message when the rejection carries no finite reason", async () => {
    novaAppSetup = novaAppReport()
    post.mockRejectedValueOnce(new ApiError("Conflict", 409, "Conflict", "SECRET_SERVER_DETAILS"))
    await mount(); await click("安装 Nova.app（本地 ad-hoc）")
    expect(document.body.textContent).toContain("尚未确认 Nova.app 安装结果")
    expect(document.body.textContent).not.toContain("SECRET_SERVER_DETAILS")
  })

  it("does not treat a successful POST report as passive app confirmation", async () => {
    novaAppSetup = novaAppReport(); post.mockResolvedValueOnce(novaAppReport(true))
    await mount(); await click("安装 Nova.app（本地 ad-hoc）")
    expect(document.body.textContent).toContain("尚未确认 Nova.app 安装结果")
    expect(document.body.textContent).not.toContain("已检测到 Nova.app")
    expect(button("重连 Nova 桌面连接")).toBeUndefined()
  })

  it("reconciles a lost app install response only when a later fresh status verifies the captured artifact", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] })
    novaAppSetup = novaAppReport(); await mount()
    let unavailable = false
    get.mockImplementation(async (path) => {
      if (path === "plugins/nova/app") { if (unavailable) throw new Error("status timeout"); return novaAppSetup }
      if (path === "plugins/jiandu/setup") throw new ApiError("Not Found", 404, "Not Found")
      return path === "plugins" ? { plugins: inventory } : { servers }
    })
    post.mockImplementationOnce(async () => { unavailable = true; throw new Error("response lost") })
    await click("安装 Nova.app（本地 ad-hoc）")
    expect(button("安装 Nova.app（本地 ad-hoc）")).toBeUndefined()
    expect(document.body.textContent).toContain("尚未确认 Nova.app 安装结果")
    unavailable = false; novaAppSetup = novaAppReport(true)
    await settle(() => { vi.advanceTimersByTime(10_000) })
    expect(document.querySelector('[role="alert"]')).toBeNull()
    expect(post).toHaveBeenCalledTimes(1)
  })

  it("preserves an existing incompatible app and does not clear an unconfirmed installation", async () => {
    novaAppSetup = novaAppReport(); await mount()
    post.mockImplementationOnce(async () => {
      novaAppSetup = novaAppReport(true); novaAppSetup.app = { ...novaAppSetup.app!, version: "0.2.1", connector_compatible: false }
      throw new Error("existing app refused")
    })
    await click("安装 Nova.app（本地 ad-hoc）")
    expect(document.body.textContent).toContain("v0.2.1")
    expect(document.body.textContent).toContain("现有应用将保留")
    expect(document.body.textContent).toContain("尚未确认 Nova.app 安装结果")
    expect(button("安装 Nova.app（本地 ad-hoc）")).toBeUndefined()
    expect(button("重连 Nova 桌面连接")).toBeUndefined()
  })

  it.each(["developer_id", "other", "ad_hoc"] as const)("does not describe an existing %s non-development app as a local ad-hoc development build", async (signing) => {
    novaAppSetup = novaAppReport(true)
    novaAppSetup.app = { ...novaAppSetup.app!, signing, development: false }
    await mount()
    expect(document.body.textContent).toContain("已检测到 Nova.app")
    expect(document.body.textContent).toContain("尚未验证桌面权限")
    expect(document.body.textContent).toContain("请在系统设置中为 Nova 授予辅助功能与屏幕录制权限")
    expect(document.body.textContent).not.toContain("自动为开发版签名")
    expect(button("安装 Nova.app（本地 ad-hoc）")).toBeUndefined()
    expect(post).not.toHaveBeenCalled()
  })

  it("does not let a delayed app confirmation clear a newer plugin installation error", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] })
    novaAppSetup = novaAppReport(); await mount()
    post.mockRejectedValue(new Error("response lost"))
    await click("安装 Nova.app（本地 ad-hoc）")
    novaAppSetup = missingNovaPlugin()
    await click("刷新")
    await click("接入 Nova")
    novaAppSetup = novaAppReport(true)
    await settle(() => { vi.advanceTimersByTime(10_000) })
    expect(document.body.textContent).toContain("若 Nova 仍未出现")
    expect(post).toHaveBeenCalledTimes(2)
  })

  it("installs the app using independent setup when generic plugin inventory is unavailable", async () => {
    novaAppSetup = novaAppReport()
    get.mockImplementation(async (path) => {
      if (path === "plugins") throw new Error("inventory unavailable")
      return path === "plugins/nova/app" ? novaAppSetup : { servers }
    })
    post.mockImplementationOnce(async () => { novaAppSetup = novaAppReport(true); return novaAppSetup })
    await mount(); expect(button("接入 Nova")).toBeUndefined()
    await click("安装 Nova.app（本地 ad-hoc）")
    expect(post).toHaveBeenCalledExactlyOnceWith("plugins/nova/app/install", { artifact_id: "fixture-reviewed-app" })
    expect(document.body.textContent).not.toContain("尚未确认 Nova.app 安装结果")
  })

  it("revalidates both resources and reconnects only the owned enabled desktop server once", async () => {
    novaAppSetup = novaAppReport(true)
    servers = [server(true, "ready"), { ...server(false), id: "nova-chrome-devtools", name: "Chrome sidecar", config: { ...server(false).config, id: "nova-chrome-devtools" } }]
    const pending = deferred<unknown>(); post.mockReturnValueOnce(pending.promise)
    await mount(); await click("重连 Nova 桌面连接")
    expect(button("重连中…").disabled).toBe(true)
    expect(post).toHaveBeenCalledExactlyOnceWith("mcp/servers/nova/connect")
    await settle(() => { pending.resolve({ server_id: "nova" }) })
    expect(document.body.textContent).toContain("重连请求已发送，请查看实际连接状态")
    expect(document.body.textContent).toContain("尚未验证桌面权限")
    expect(servers.find((s) => s.id === "nova-chrome-devtools")?.enabled).toBe(false)
    expect(document.querySelector('[role="alert"]')).toBeNull()
  })

  it.each(["disabled", "missing", "changed ownership", "app missing", "unknown setup", "unknown runtime"])("withholds reconnect when the fresh %s no longer confirms it", async (state) => {
    novaAppSetup = novaAppReport(true); servers = [server(true, "ready")]
    await mount()
    if (state === "disabled") servers = [server(false)]
    if (state === "missing") servers = []
    if (state === "changed ownership") {
      novaAppSetup = { ...novaAppSetup, desktop_server_id: "other-desktop" }
      servers = [{ ...server(true), id: "other-desktop", config: { ...server(true).config, id: "other-desktop" } }]
    }
    if (state === "app missing") novaAppSetup = novaAppReport()
    if (state.startsWith("unknown")) get.mockImplementation(async (path) => {
      if ((state === "unknown setup" && path === "plugins/nova/app") || (state === "unknown runtime" && path === "mcp/servers")) throw new Error("temporarily unavailable")
      if (path === "plugins/nova/app") return novaAppSetup
      return path === "plugins" ? { plugins: inventory } : { servers }
    })
    await click("重连 Nova 桌面连接")
    expect(post).not.toHaveBeenCalled()
    expect(document.body.textContent).toContain("无法确认桌面重连结果")
  })

  it("does not equate an already enabled server with a successful lost-response reconnect", async () => {
    novaAppSetup = novaAppReport(true); servers = [server(true, "ready")]
    post.mockRejectedValueOnce(new Error("response lost"))
    await mount(); await click("重连 Nova 桌面连接")
    expect(document.body.textContent).toContain("无法确认桌面重连结果")
    expect(post).toHaveBeenCalledExactlyOnceWith("mcp/servers/nova/connect")
  })

  it("keeps missing app status unavailable for reconnect even when the server ID is proven", async () => {
    novaAppSetup = novaAppReport(); servers = [server(true, "ready")]
    await mount()
    expect(button("重连 Nova 桌面连接")).toBeUndefined()
    expect(post).not.toHaveBeenCalled()
  })

  it("reconnects from independent setup and runtime authority when generic plugin inventory fails", async () => {
    novaAppSetup = novaAppReport(true); servers = [server(true, "stopped")]
    get.mockImplementation(async (path) => {
      if (path === "plugins") throw new Error("inventory unavailable")
      if (path === "plugins/nova/app") return novaAppSetup
      return { servers }
    })
    await mount(); await click("重连 Nova 桌面连接")
    expect(post).toHaveBeenCalledExactlyOnceWith("mcp/servers/nova/connect")
    expect(document.body.textContent).toContain("重连请求已发送")
    expect(button("接入 Nova")).toBeUndefined()
  })

  it.each([
    ["legacy_cli_unavailable", "当前集成不支持设置 Nova.app"],
    ["invalid_report", "无法确认 Nova.app 状态"],
    ["status_failed", "无法确认 Nova.app 状态"],
    ["status_timeout", "无法确认 Nova.app 状态"],
  ])("withholds app install for a %s capability result and keeps manual guidance", async (reason, message) => {
    novaAppSetup = novaAppReport(); novaAppSetup.app = null
    novaAppSetup.capability = { supported: false, reason }; novaAppSetup.install = { available: false, reason }
    await mount()
    expect(document.body.textContent).toContain(message)
    expect(button("安装 Nova.app（本地 ad-hoc）").disabled).toBe(true)
    expect(post).not.toHaveBeenCalled()
  })

  it("withholds app install when the server has no accepted app artifact", async () => {
    novaAppSetup = novaAppReport(); novaAppSetup.artifact = null
    novaAppSetup.install = { available: false, reason: "artifact_unavailable" }
    await mount()
    expect(document.body.textContent).toContain("尚无已接受的匹配 Nova.app 安装包")
    expect(button("安装 Nova.app（本地 ad-hoc）").disabled).toBe(true)
    expect(post).not.toHaveBeenCalled()
  })

  it.each(["windows", "linux"])("uses backend %s host authority without offering a macOS app install", async (os) => {
    novaAppSetup = novaAppReport(); novaAppSetup.app = null
    const reason = os === "windows" ? "app_not_required" : "unsupported_host"
    novaAppSetup.host = { os, arch: "x86_64", supported: false, reason }
    novaAppSetup.capability = { supported: false, reason }; novaAppSetup.install = { available: false, reason }
    await mount()
    expect(document.body.textContent).toContain(os === "windows" ? "无需单独安装 Nova.app" : "支持运行 macOS")
    expect(button("安装 Nova.app（本地 ad-hoc）")).toBeUndefined()
    expect(button("重连 Nova 桌面连接")).toBeUndefined()
    expect(post).not.toHaveBeenCalled()
  })

  it.each([
    ["memory_root_overlaps_plugin", "请将记忆目录移出 Jiandu 插件安装目录后刷新"],
    ["memory_root_unavailable", "无法确认记忆目录安全性，请检查目录并刷新"],
  ])("explains Jiandu %s ahead of generic unverified state without changing its authority", async (reason, message) => {
    jianduSetup = jianduReport(); jianduSetup.install = { available: false, reason }
    jianduSetup.installed = { state: "unverified", version: "0.3.2", reason }
    await mount()
    expect(document.body.textContent).toContain(message)
    expect(document.body.textContent).not.toContain("已有安装，但尚未通过验证")
    expect(button("接入 Jiandu").disabled).toBe(true)
    expect(copy).not.toHaveBeenCalled(); expect(post).not.toHaveBeenCalled()
  })

  it("localizes discovery and setup guidance in English", async () => {
    await changeLocale("en-US"); await mount()
    expect(button("Add Nova")).toBeDefined()
    expect(document.body.textContent).toContain("in Jiandu.app")
    expect(document.body.textContent).toContain("Run Nova.app on macOS")
    expect(document.body.textContent).not.toContain("ui.plugin_")
  })
})


const startableNovaApp = (): NovaAppSetupReport => ({
  ...novaAppReport(true), start: { available: true, reason: null },
  observation: {
    schema_version: 1, observed_at: new Date().toISOString(), app_runtime: "not_verified", permissions: "not_verified",
    mcp: { server_id: "nova", state: "not_observed", tool_count: 0, configuration_applied: "not_verified" },
  },
})

describe("explicit Nova App startup", () => {
  beforeEach(async () => { await changeLocale("zh-CN") })

  it("offers an explicit action without starting or connecting on a status read", async () => {
    novaAppSetup = startableNovaApp()
    await mount()
    expect(button("启动 Nova.app").disabled).toBe(false)
    expect(document.body.textContent).toContain("应用运行与桌面权限尚未验证")
    expect(document.body.textContent).toContain("桌面操作仍未验证")
    expect(post).not.toHaveBeenCalled()
  })

  it("labels an existing ready snapshot without claiming adoption of current configuration", async () => {
    novaAppSetup = startableNovaApp()
    novaAppSetup.observation!.mcp.state = "ready"
    await mount()
    expect(document.body.textContent).toContain("MCP 最近观测：已连接。当前配置是否生效及桌面操作仍未验证")
    expect(post).not.toHaveBeenCalled()
  })

  it("revalidates at click time, sends only the fresh observation, and never auto-reconnects", async () => {
    novaAppSetup = startableNovaApp(); servers = [server(true)]
    await mount()
    const fresh = startableNovaApp(); novaAppSetup = fresh
    post.mockResolvedValueOnce({ action: "start_requested", setup: fresh })
    await click("启动 Nova.app")
    expect(post).toHaveBeenCalledExactlyOnceWith("plugins/nova/app/start", {
      observed_at: fresh.observation!.observed_at, app_version: "0.3.1",
    })
    expect(document.body.textContent).toContain("启动请求已发送")
    expect(document.body.textContent).toContain("应用运行与桌面权限尚未验证")
    expect(servers[0].runtime.status).toBe("stopped")
    expect(document.querySelector('[role="alert"]')).toBeNull()
  })

  it("withholds startup when fresh status changes version or compatibility", async () => {
    novaAppSetup = startableNovaApp(); await mount()
    novaAppSetup = { ...startableNovaApp(), start: { available: false, reason: "app_version_mismatch" },
      app: { ...novaAppReport(true).app!, version: "0.2.1", connector_compatible: false } }
    await click("启动 Nova.app")
    expect(post).not.toHaveBeenCalled()
    expect(button("启动 Nova.app")).toBeUndefined()
    expect(document.body.textContent).toContain("尚未确认 Nova 启动结果")
  })

  it("preserves a lost or expired start failure despite installed status and retries only explicitly", async () => {
    novaAppSetup = startableNovaApp()
    post.mockRejectedValueOnce(new ApiError("observation_expired", 409, "Conflict"))
    await mount(); await click("启动 Nova.app")
    expect(document.body.textContent).toContain("尚未确认 Nova 启动结果")
    expect(document.body.textContent).not.toContain("启动请求已发送")
    expect(post).toHaveBeenCalledTimes(1)
    const fresh = startableNovaApp(); novaAppSetup = fresh
    post.mockResolvedValueOnce({ action: "start_requested", setup: fresh })
    await click("启动 Nova.app")
    expect(post).toHaveBeenCalledTimes(2)
    expect(document.body.textContent).toContain("启动请求已发送")
    expect(document.querySelector('[role="alert"]')).toBeNull()
  })

  it("cancels before POST if the panel unmounts during fresh verification", async () => {
    novaAppSetup = startableNovaApp(); await mount()
    const pending = deferred<unknown>()
    const original = get.getMockImplementation()!
    get.mockImplementation(async (path) => path === "plugins/nova/app" ? pending.promise : original(path))
    await click("启动 Nova.app")
    await settle(disposers.pop()!)
    await settle(() => { pending.resolve(startableNovaApp()) })
    expect(post).not.toHaveBeenCalled()
  })

  it("keeps manual guidance on setup-capable backends without startup support", async () => {
    novaAppSetup = novaAppReport(true)
    await mount()
    expect(button("启动 Nova.app")).toBeUndefined()
    expect(post).not.toHaveBeenCalled()
  })
})

describe("local MiniLM model", () => {
  const model = (status: string) => ({ status, total_bytes: 45053742, received_bytes: 12500000 })

  it("only installs on request and polls a server-owned task until ready", async () => {
    await mount()
    vi.useFakeTimers()
    const install = vi.spyOn(apiClient, "postOnce").mockResolvedValue(model("downloading"))
    get.mockResolvedValueOnce(model("missing")).mockResolvedValueOnce(model("ready"))
    await clickElement(tab("本地模型"))
    expect(install).not.toHaveBeenCalled()
    expect(document.body.textContent).toContain("GitHub Releases")
    await click("下载模型")
    expect(install).toHaveBeenCalledWith("plugins/models/minilm/install", undefined, { signal: expect.anything() })
    expect(document.querySelector("progress")?.value).toBe(12500000)
    expect(button("下载模型")).toBeUndefined()
    await settle(() => vi.advanceTimersByTimeAsync(1000))
    expect(document.body.textContent).toContain("模型已就绪")
    await settle(() => vi.advanceTimersByTimeAsync(5000))
    expect(get.mock.calls.filter(([path]) => path === "plugins/models/minilm")).toHaveLength(2)
    expect(post).not.toHaveBeenCalled()
  })

  it("surfaces unsupported servers and ambiguous responses without retrying installation", async () => {
    await mount()
    const install = vi.spyOn(apiClient, "postOnce").mockRejectedValue(new Error("offline"))
    get.mockRejectedValueOnce(new ApiError("Not Found", 404, "Not Found"))
      .mockResolvedValueOnce({ status: "ready" }).mockResolvedValueOnce(model("invalid"))
      .mockResolvedValueOnce({ ...model("failed"), error: "integrity" })
    await clickElement(tab("本地模型"))
    expect(document.body.textContent).toContain("请更新 Bamboo")
    await click("重试")
    expect(document.body.textContent).toContain("无法获取模型状态")
    await click("重试")
    expect(document.body.textContent).toContain("模型文件不完整或无效")
    await click("重新下载")
    expect(document.body.textContent).toContain("无法获取模型状态")
    await click("重试")
    expect(document.body.textContent).toContain("模型校验失败")
    expect(button("重新下载")).toBeDefined()
    expect(install).toHaveBeenCalledTimes(1)
  })

  it("stops checking a pending download after leaving the local models tab", async () => {
    await mount()
    vi.useFakeTimers()
    get.mockResolvedValueOnce(model("downloading"))
    await clickElement(tab("本地模型"))
    await installed()
    await settle(() => vi.advanceTimersByTimeAsync(3000))
    expect(get.mock.calls.filter(([path]) => path === "plugins/models/minilm")).toHaveLength(1)
  })
})
