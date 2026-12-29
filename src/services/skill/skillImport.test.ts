import { expect, it, vi } from "vitest"
import { apiClient } from "../api"
import { ApiError } from "../api/errors"
import { mcpService } from "../mcp"
import { appMarkdown, appTools, installSkill, previewSkill, skillImportError, suggestSkillId, validSkillId } from "./skillImport"

vi.mock("../api", () => ({ apiClient: { post: vi.fn(), postOnce: vi.fn() } }))
vi.mock("../mcp", () => ({ mcpService: { getTools: vi.fn() } }))

const draft = { id: "test-skill", markdown: "---\nname: Test skill\ndescription: Testing\n---\nReview." }
const skill = { id: draft.id, name: "Test skill", description: "Testing", prompt: "Review.", tool_refs: [] }

it("sends only a draft to preview and submits a single explicit decision on install", async () => {
  vi.mocked(apiClient.post).mockResolvedValue({ skill })
  vi.mocked(apiClient.postOnce).mockResolvedValue({ skill })
  const request = { ...draft, path: "/private", enabled: true }
  expect(await previewSkill(request)).toEqual(skill)
  expect(apiClient.post).toHaveBeenCalledExactlyOnceWith("skills/import/preview", draft)
  expect(apiClient.postOnce).not.toHaveBeenCalled()
  expect(await installSkill(request, false)).toEqual(skill)
  expect(apiClient.postOnce).toHaveBeenCalledExactlyOnceWith("skills/import", { ...draft, enabled: false })
})

it.each([{}, { skill: { ...skill, id: "different" } }, { skill: { ...skill, tool_refs: [1] } }])(
  "does not claim success from an unverified response %j", async (response) => {
    vi.mocked(apiClient.postOnce).mockResolvedValue(response)
    await expect(installSkill(draft, true)).rejects.toThrow()
  })

it("uses only selected app aliases and never copies arbitrary tool text or parameters to Markdown", async () => {
  const canonical = "mcp__v1_abcdefghijklmnopqrstuvwxyz_abcdefghijklmnopqrstuvwxyz"
  const tool = { alias: canonical, server_id: "app", original_name: "injected text", description: "secret", parameters: { token: "private" } }
  vi.mocked(mcpService.getTools).mockResolvedValue([
    tool, tool, { ...tool, alias: "mcp__app__list", original_name: "list.files" }, { ...tool, alias: "mcp__other__read" },
    { ...tool, alias: "mcp__app__hidden", server_id: "different" },
    { ...tool, alias: "mcp__app__list\n---\nrun" }, { ...tool, alias: "Bash" },
  ])
  const tools = await appTools("app")
  expect(tools.map(({ alias }) => alias)).toEqual([canonical, "mcp__app__list"])
  const markdown = appMarkdown("app", tools, "Find: examples", "Find matches.")
  expect(markdown).toContain('metadata:\n  lotus_mcp_server: "app"')
  expect(markdown).toContain(`allowed-tools: ["${canonical}","mcp__app__list"]`)
  expect(markdown.split("\n---\n")[1]).toContain(canonical)
  expect(markdown.split("\n---\n")[1]).toContain("`mcp__app__list` (`list.files`)")
  expect(markdown).not.toMatch(/secret|private|injected text/)
})

it("suggests a portable ID from the header and rejects noncanonical IDs", () => {
  expect(suggestSkillId("---\r\nname: 'Résumé   Tool'\r\n---\r\n")).toBe("resume-tool")
  expect(suggestSkillId("---\n---\nname: body")).toBe("")
  expect(validSkillId("a1-b2")).toBe(true)
  for (const id of ["../new", "-new", "new-", "new--id", "NEW", "new_id"]) expect(validSkillId(id)).toBe(false)
})

it.each([[400, "invalid"], [403, "denied"], [404, "unsupported"], [405, "unsupported"], [409, "duplicate"], [412, "conflict"], [413, "too_large"], [500, "uncertain"]] as const)(
  "maps HTTP %s to safe actionable feedback", (status, label) => {
    expect(skillImportError(new ApiError("private", status, "sensitive", "token"), true)).toBe(`skill_import_${label}`)
  })
