import { flush } from "solid-js"
import { render } from "@solidjs/web"
import { afterEach, expect, it, vi } from "vitest"
import { apiClient } from "@services/api"
import { ApiError } from "@services/api/errors"
import { SkillImportDialog } from "./SkillImportDialog"

vi.mock("../../ui/responsive-dialog", () => import("../test/ResponsiveDialog"))
vi.mock("@services/api", () => ({ apiClient: { get: vi.fn(), post: vi.fn(), postOnce: vi.fn() } }))

const draft = { id: "test-skill", markdown: "---\nname: Test skill\ndescription: Testing\n---\nReview." }
const skill = { id: draft.id, name: "Test skill", description: "Testing", prompt: "Review.", tool_refs: ["Read"] }
let dispose: () => void
afterEach(() => { dispose(); document.body.replaceChildren(); vi.resetAllMocks() })

async function settle(action?: () => void) {
  action?.()
  await new Promise((resolve) => setTimeout(resolve, 0))
  flush()
}
async function mount() {
  const props = { onClose: vi.fn(), onMcp: vi.fn(), onInstalled: vi.fn() }
  const root = document.body.appendChild(document.createElement("div"))
  dispose = render(() => <SkillImportDialog {...props} />, root)
  await settle()
  return props
}
const button = (name: string) => [...document.querySelectorAll("button")].find((element) =>
  (element.getAttribute("aria-label") || element.textContent?.trim()) === name)!
const click = (name: string) => settle(() => button(name).click())
const checkbox = () => document.querySelector<HTMLInputElement>('input[type="checkbox"]')!
const source = () => document.querySelector("textarea")!
const fill = (value: string) => settle(() => {
  source().value = value
  source().dispatchEvent(new Event("input", { bubbles: true }))
})

it("previews a pasted skill on the server, preserves edits on Back and only adds on explicit confirmation", async () => {
  const props = await mount()
  await click("导入 SKILL.md")
  expect(button("预览").disabled).toBe(true)
  await fill(draft.markdown)
  expect(document.querySelector<HTMLInputElement>('input:not([type="file"])')?.value).toBe(draft.id)
  vi.mocked(apiClient.post).mockResolvedValue({ skill })
  await click("预览")
  expect(apiClient.post).toHaveBeenCalledExactlyOnceWith("skills/import/preview", draft)
  expect(document.querySelector("pre")?.textContent).toBe(skill.prompt)
  expect(document.body.textContent).toContain("Read")
  expect(checkbox().checked).toBe(false)
  await settle(() => checkbox().click())
  await click("返回")
  expect(source().value).toBe(draft.markdown)
  await fill(draft.markdown + "\nMore")
  await click("预览")
  expect(checkbox().checked).toBe(false)
  expect(apiClient.postOnce).not.toHaveBeenCalled()
  vi.mocked(apiClient.postOnce).mockResolvedValue({ skill })
  await settle(() => { button("添加").click(); button("添加").click() })
  expect(apiClient.postOnce).toHaveBeenCalledExactlyOnceWith("skills/import", { ...draft, markdown: draft.markdown + "\nMore", enabled: false })
  expect(props.onInstalled).toHaveBeenCalledExactlyOnceWith(draft.id, false)
})

it("blocks oversize UTF-8 input before sending and keeps a conflicting draft editable", async () => {
  const props = await mount()
  await click("导入 SKILL.md")
  await fill(draft.markdown + "字".repeat(180000))
  expect(button("预览").disabled).toBe(true)
  expect(document.querySelector('[role="alert"]')?.textContent).toContain("512")
  expect(apiClient.post).not.toHaveBeenCalled()
  await fill(draft.markdown)
  vi.mocked(apiClient.post).mockRejectedValueOnce(new ApiError("secret", 409, "secret", "secret"))
  await click("预览")
  expect(document.querySelector('[role="alert"]')?.textContent).toContain("已存在")
  expect(document.body.textContent).not.toContain("secret")
  expect(source().value).toBe(draft.markdown)
  expect(props.onInstalled).not.toHaveBeenCalled()
})

it("reads a single Markdown file and does not report an ambiguous result as success", async () => {
  const props = await mount()
  await click("导入 SKILL.md")
  await settle(() => {
    const input = document.querySelector<HTMLInputElement>('input[type="file"]')!
    const file = new File([draft.markdown], "SKILL.md")
    Object.defineProperty(file, "arrayBuffer", { value: async () => new TextEncoder().encode(draft.markdown).buffer })
    Object.defineProperty(input, "files", { value: [file] })
    input.dispatchEvent(new Event("change", { bubbles: true }))
  })
  expect(source().value).toBe(draft.markdown)
  vi.mocked(apiClient.post).mockResolvedValue({ skill })
  vi.mocked(apiClient.postOnce).mockResolvedValue({})
  await click("预览")
  await settle(() => checkbox().click())
  await click("添加")
  expect(apiClient.postOnce).toHaveBeenCalledExactlyOnceWith("skills/import", { ...draft, enabled: true })
  expect(button("添加").disabled).toBe(true)
  expect(document.querySelector('[role="alert"]')?.textContent).toContain("刷新")
  expect(props.onInstalled).not.toHaveBeenCalled()
})

it("builds an editable draft from the connected app without importing commands, secrets, or descriptions", async () => {
  const props = await mount()
  const config = { transport: { type: "stdio", command: "PRIVATE" } }
  vi.mocked(apiClient.get).mockResolvedValueOnce({ servers: [
    { id: "offline", enabled: true, config, status: "stopped" },
    { id: "docs", enabled: true, config, status: "ready" },
  ] }).mockResolvedValueOnce({ tools: [
    { alias: "mcp__docs__read", server_id: "docs", original_name: "read", description: "PRIVATE" },
    { alias: "mcp__docs__write", server_id: "docs", original_name: "write" },
  ] })
  await click("从应用添加")
  expect(document.body.textContent).not.toContain("offline")
  expect(apiClient.get).toHaveBeenLastCalledWith("mcp/servers/docs/tools")
  expect(button("下一步").disabled).toBe(true)
  await settle(() => checkbox().click())
  await click("下一步")
  expect(source().value).toContain('allowed-tools: ["mcp__docs__read"]')
  expect(source().value).toContain('lotus_mcp_server: "docs"')
  expect(source().value).toContain("`bamboo mcp skill docs`")
  expect(source().value).toContain("`mcp__docs__read` (`read`)")
  expect(source().value).not.toMatch(/PRIVATE|write/)
  expect(source().disabled).toBe(false)
  const edited = source().value + "\nCheck the summary."
  await fill(edited)
  await click("返回")
  await click("下一步")
  expect(source().value).toBe(edited)
  await click("返回")
  await click("前往 MCP 设置管理应用")
  expect(props.onMcp).toHaveBeenCalledOnce()
  expect(apiClient.post).not.toHaveBeenCalled()
  expect(apiClient.postOnce).not.toHaveBeenCalled()
})
