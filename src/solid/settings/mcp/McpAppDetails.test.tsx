import { createSignal, flush } from "solid-js"
import { render } from "@solidjs/web"
import { afterEach, expect, it, vi } from "vitest"
import { createDefaultMcpServerConfig, mcpService, type McpServer, type McpToolInfo } from "@services/mcp"
import { McpAppDetails } from "./McpAppDetails"
import type { AppTab } from "./mcpState"

vi.mock("@lucide/solid", () => {
  const Icon = () => <svg aria-hidden="true" />
  return { ChevronDown: Icon, ChevronLeft: Icon, ChevronRight: Icon, CodeXml: Icon, Pencil: Icon,
    Plug: Icon, RefreshCw: Icon, Search: Icon, Trash2: Icon }
})

const app: McpServer = {
  id: "docs", name: "Docs", enabled: true,
  config: {
    ...createDefaultMcpServerConfig("docs"),
    transport: {
      type: "streamable_http",
      url: "https://secret-user:secret-password@docs.example.org:8080/secret-path?token=secret-query#secret-fragment",
      headers: [{ name: "Authorization", value: "secret-header" }],
    },
  },
}
const tools: McpToolInfo[] = ["fetch", "post", "read", "update"].map((name, index) => ({
  alias: name, server_id: app.id, original_name: name,
  description: index === 3 ? "Change records" : "",
  parameters: index === 0 ? { properties: { path: { type: "string" } } } : undefined,
}))

let dispose: () => void
function mount(connected = true, tab: AppTab = "tools") {
  const [state, setState] = createSignal({ server: app, connected, tab, version: 0, locked: false })
  const update = (patch: Partial<ReturnType<typeof state>>) => {
    setState((current) => ({ ...current, ...patch }))
    flush()
  }
  const refresh = vi.fn()
  const edit = vi.fn()
  const remove = vi.fn()
  const host = document.body.appendChild(document.createElement("div"))
  const unmount = render(() => <McpAppDetails server={state().server} connected={state().connected} tab={state().tab}
    version={state().version} locked={state().locked} refreshing={false} onTab={(tab) => update({ tab })}
    onRefresh={refresh} onEdit={edit} onDelete={remove} />, host)
  dispose = () => { unmount(); host.remove() }
  flush()
  return { update, refresh, edit, remove }
}

const button = (label: string) => [...document.querySelectorAll("button")].find((el) =>
  el.getAttribute("aria-label") === label || el.textContent?.trim() === label)!
function search(value: string) {
  const field = document.querySelector("input")!
  field.value = value
  field.dispatchEvent(new Event("input", { bubbles: true }))
  flush()
}
async function settle() {
  await new Promise((resolve) => setTimeout(resolve, 0))
  flush()
}
afterEach(() => {
  dispose()
  vi.restoreAllMocks()
})

it("loads tools only on the connected tools tab and masks remote credentials even in attributes", async () => {
  const load = vi.spyOn(mcpService, "getTools").mockResolvedValue(tools)
  const { update, edit, remove } = mount(false)
  expect(load).not.toHaveBeenCalled()
  button("查看配置").click()
  update({ connected: true })
  expect(document.body.textContent).toContain("https://docs.example.org:8080")
  expect(document.body.textContent).toContain("Authorization")
  expect(document.body.innerHTML).not.toContain("secret-")
  expect(load).not.toHaveBeenCalled()
  update({ locked: true })
  expect(button("编辑配置").disabled).toBe(true)
  expect(button("移除应用").disabled).toBe(true)
  update({ locked: false })
  button("编辑配置").click()
  button("移除应用").click()
  expect(edit).toHaveBeenCalledOnce()
  expect(remove).toHaveBeenCalledOnce()
  button("工具").click()
  await settle()
  expect(load).toHaveBeenCalledExactlyOnceWith("docs")
  expect(document.body.textContent).toContain("fetch")
  update({ connected: false })
  expect(document.body.textContent).not.toContain("fetch")
})

it("shows local executable and environment names without displaying arguments or secrets", () => {
  const { update } = mount(false, "config")
  const local = { type: "stdio" as const, command: "/usr/bin/node", args: ["--token", "secret-arg"], env: { TOKEN: "secret-env" } }
  update({ server: { ...app, config: { ...app.config, transport: local } } })
  expect(document.body.textContent).toContain("node")
  expect(document.body.textContent).toContain("TOKEN")
  expect(document.body.innerHTML).not.toMatch(/secret-|--token/)
  update({ server: { ...app, config: { ...app.config, transport: { ...local, command: "node --key=secret-inline" } } } })
  expect(document.body.innerHTML).not.toContain("secret-")
})

it("keeps malformed and non-HTTP endpoints hidden", () => {
  const { update } = mount(false, "config")
  for (const url of ["not a URL secret-address", "file:///secret-local-path"]) {
    update({ server: { ...app, config: { ...app.config, transport: { type: "streamable_http", url, headers: [] } } } })
    expect(document.body.textContent).toContain("••••••")
    expect(document.body.innerHTML).not.toContain("secret-")
  }
})

it("paginates, opens argument schema, and searches descriptions across pages", async () => {
  const load = vi.spyOn(mcpService, "getTools").mockResolvedValue(tools)
  const { refresh, update } = mount()
  await settle()
  expect(document.body.textContent).toContain("第 1 至 3 项，共 4 项")
  expect(document.body.textContent).not.toContain("Change records")
  expect(button("上一页").disabled).toBe(true)
  document.querySelector("summary")!.click()
  expect(document.querySelector("details[open] pre")?.textContent).toContain('"path"')
  button("下一页").click()
  flush()
  expect(document.body.textContent).toContain("Change records")
  expect(button("下一页").disabled).toBe(true)
  update({ server: { ...app } })
  expect(load).toHaveBeenCalledOnce()
  expect(document.body.textContent).toContain("第 4 至 4 项，共 4 项")
  search(" RECOrdS ")
  expect(document.body.textContent).toContain("update")
  expect(document.body.textContent).not.toContain("fetch")
  search("nothing")
  expect(document.body.textContent).toContain("没有匹配的工具")
  button("清空搜索").click()
  flush()
  expect(document.body.textContent).toContain("fetch")
  button("刷新工具").click()
  expect(refresh).toHaveBeenCalledOnce()
  update({ locked: true })
  expect(button("刷新工具").disabled).toBe(true)
})

it("ignores late results after refresh and hides upstream errors", async () => {
  let resolve!: (tools: McpToolInfo[]) => void
  vi.spyOn(mcpService, "getTools")
    .mockReturnValueOnce(new Promise((done) => { resolve = done }))
    .mockResolvedValueOnce(tools.slice(3))
    .mockRejectedValueOnce(new Error("secret-error"))
  const { update } = mount()
  update({ version: 1 })
  await settle()
  resolve(tools.slice(0, 1))
  await settle()
  expect(document.body.textContent).toContain("update")
  expect(document.body.textContent).not.toContain("fetch")
  update({ version: 2 })
  await settle()
  expect(document.querySelector("[role=alert]")?.textContent).toContain("加载工具失败")
  expect(document.body.innerHTML).not.toContain("secret-")
})
