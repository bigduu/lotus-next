import { flush } from "solid-js"
import { render } from "@solidjs/web"
import { afterEach, expect, it, vi } from "vitest"
import { ApiError } from "@services/api/errors"
import { createDefaultMcpServerConfig, type McpServerConfig } from "@services/mcp"
import { McpServerFormDialog } from "./McpServerFormDialog"

vi.mock("../../ui/responsive-dialog", () => import("../test/ResponsiveDialog"))
vi.mock("@lucide/solid", () => {
  const Icon = () => <svg aria-hidden="true" />
  return { Braces: Icon, ChevronRight: Icon, Globe: Icon, Plus: Icon, Terminal: Icon, X: Icon }
})

function mount(initial?: McpServerConfig) {
  const submit = vi.fn(async (_config: McpServerConfig) => {})
  const openImport = vi.fn()
  const host = document.body.appendChild(document.createElement("div"))
  const dispose = render(() => <McpServerFormDialog mode={initial ? "edit" : "create"} initial={initial}
    existingIds={["existing"]} onCancel={vi.fn()} onSubmit={submit} onImport={openImport} />, host)
  flush()
  return { submit, openImport, dispose: () => { dispose(); host.remove() } }
}

let form: ReturnType<typeof mount>
afterEach(() => form.dispose())

const button = (title: string) => [...document.querySelectorAll("button")].find((el) => el.textContent?.trim() === title)
const advanced = () => document.querySelector<HTMLButtonElement>("button[aria-expanded]")!
const field = (label: string) => [...document.querySelectorAll("label")].find((el) => el.textContent?.startsWith(label))!.querySelector("input")!
function fill(input: HTMLInputElement | HTMLTextAreaElement, value: string) {
  input.value = value
  input.dispatchEvent(new Event("input", { bubbles: true }))
  flush()
}
function click(el: HTMLButtonElement) {
  el.click()
  flush()
}

it("starts on HTTP and opens the existing JSON import flow without submitting", () => {
  form = mount()
  expect(button("远程 HTTP")?.getAttribute("aria-pressed")).toBe("true")
  expect(field("服务地址").value).toBe("")
  expect(advanced().getAttribute("aria-expanded")).toBe("false")
  expect(document.body.textContent).not.toContain("SSE")
  click(button("导入 JSON")!)
  expect(form.openImport).toHaveBeenCalledOnce()
  expect(form.submit).not.toHaveBeenCalled()
})

it("suggests an ID until it is edited and allows adding without connecting", () => {
  form = mount()
  fill(field("服务地址"), "https://docs.example.com/mcp?secret=hidden")
  expect(field("应用 ID").value).toBe("docs-example")
  fill(field("应用名称"), "Research Notes")
  expect(field("应用 ID").value).toBe("research-notes")
  fill(field("应用 ID"), "my-id")
  fill(field("应用名称"), "")
  fill(field("服务地址"), "https://local.test/mcp")
  click(button("仅添加")!)
  expect(form.submit).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
    id: "my-id", enabled: false, name: undefined,
    transport: { type: "streamable_http", url: "https://local.test/mcp", headers: [], connect_timeout_ms: 10000 },
  }))
})

it("does not suggest inline command arguments as part of the visible ID", () => {
  form = mount()
  click(button("本地命令")!)
  fill(field("命令"), "node --token secret-value")
  expect(field("应用 ID").value).toBe("")
})

it("can add and enable a local command with one argument per line and a working directory", () => {
  form = mount()
  click(button("本地命令")!)
  fill(field("命令"), "/usr/bin/node")
  fill(document.querySelector("textarea")!, "start.js\n\n--flag")
  click(advanced())
  fill(field("工作目录"), "/tmp")
  click(button("添加并开启")!)
  expect(form.submit).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
    id: "node", enabled: true, transport: {
      type: "stdio", command: "/usr/bin/node", args: ["start.js", "--flag"], cwd: "/tmp", env: {}, startup_timeout_ms: 20000,
    },
  }))
})

it.each([
  ["", "https://docs.test"],
  ["bad id", "https://docs.test"],
  ["existing", "https://docs.test"],
  ["docs", "file:///tmp/mcp"],
  ["docs", "sse://docs.test"],
  ["docs", "invalid"],
])("rejects invalid ID or address %j %j", (id, url) => {
  form = mount()
  fill(field("服务地址"), url)
  fill(field("应用 ID"), id)
  click(button("添加并开启")!)
  expect(document.querySelector('[role="alert"]')?.textContent).toBeTruthy()
  expect(form.submit).not.toHaveBeenCalled()
})

const remote = {
  ...createDefaultMcpServerConfig("imported.plugin"), enabled: false, request_timeout_ms: 9012,
  configured: { headers: ["Authorization"], env: [] },
  transport: {
    type: "streamable_http" as const, url: "https://docs.test", connect_timeout_ms: 6789,
    headers: [{ name: "Authorization", value: "saved-value" }],
  },
}

it("keeps edit ID, enablement, timeout and credential references when only the name changes", () => {
  form = mount(remote)
  expect(field("应用 ID").disabled).toBe(true)
  expect(document.querySelector('[role="switch"]')).toBeNull()
  expect(button("导入 JSON")).toBeUndefined()
  fill(field("应用名称"), "Documents")
  click(advanced())
  expect(document.querySelector<HTMLInputElement>('input[type="password"]')!.value).toBe("")
  click(button("保存")!)
  expect(form.submit).toHaveBeenCalledExactlyOnceWith({
    ...remote, name: "Documents", transport: { ...remote.transport, headers: [{ name: "Authorization", value: "" }] },
  })
})

it("requires an unmasked replacement after renaming a saved credential", () => {
  form = mount(remote)
  click(advanced())
  fill(document.querySelector<HTMLInputElement>('input[aria-label="名称"]')!, "X-Token")
  click(advanced())
  click(button("保存")!)
  expect(advanced().getAttribute("aria-expanded")).toBe("true")
  expect(form.submit).not.toHaveBeenCalled()
  const password = document.querySelector<HTMLInputElement>('input[type="password"]')!
  fill(password, "****...****")
  click(button("保存")!)
  expect(form.submit).not.toHaveBeenCalled()
  fill(password, "new-value")
  click(button("保存")!)
  expect(form.submit).toHaveBeenCalledExactlyOnceWith({
    ...remote, transport: { ...remote.transport, headers: [{ name: "X-Token", value: "new-value" }] },
  })
})

it("blocks repeated saves during a write and allows retry without showing backend errors", async () => {
  form = mount()
  let reject!: (reason: Error) => void
  form.submit.mockImplementationOnce(() => new Promise<void>((_, fail) => { reject = fail }))
  fill(field("服务地址"), "https://docs.test")
  click(button("仅添加")!)
  click(button("仅添加")!)
  click(button("导入 JSON")!)
  expect(form.submit).toHaveBeenCalledTimes(1)
  expect(form.openImport).not.toHaveBeenCalled()

  reject(new Error("secret from backend"))
  await new Promise((resolve) => setTimeout(resolve, 0))
  flush()
  expect(document.querySelector('[role="alert"]')?.textContent).toBeTruthy()
  expect(document.body.textContent).not.toContain("secret from backend")
  click(button("添加并开启")!)
  expect(form.submit).toHaveBeenLastCalledWith(expect.objectContaining({ enabled: true, id: "docs-test" }))
})

it("retains a rejected add-and-enable draft and supports an explicit add-only retry", async () => {
  form = mount()
  fill(field("服务地址"), "https://docs.test/mcp")
  form.submit.mockRejectedValueOnce(new ApiError("SECRET", 500, "", JSON.stringify({
    error: { code: "mcp_initialization_failed", message: "SECRET" },
  })))
  click(button("添加并开启")!)
  await new Promise((resolve) => setTimeout(resolve, 0))
  flush()
  expect(document.querySelector('[role="alert"]')?.textContent).toContain("仅添加")
  expect(document.body.innerHTML).not.toContain("SECRET")
  expect(field("服务地址").value).toBe("https://docs.test/mcp")
  expect(form.submit).toHaveBeenCalledOnce()
  click(button("仅添加")!)
  expect(form.submit).toHaveBeenLastCalledWith(expect.objectContaining({ enabled: false, id: "docs-test" }))
})
