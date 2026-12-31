import type { SkillDefinition } from "./types"

export type SkillDraft = { id: string; markdown: string }
export const MAX_SKILL_BYTES = 512 * 1024
export const validSkillId = (id: string) => id.length <= 128 && /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(id)

export function suggestSkillId(markdown: string) {
  const header = markdown.trimStart().split(/^---\s*$/m, 2)
  const name = header[0] === "" && header[1]?.match(/^name:[ \t]*([^#\r\n]+)/m)?.[1]
  return (name || "").normalize("NFKD").replace(/\p{Mark}/gu, "").toLowerCase().replace(/[^a-z0-9]+/g, "-")
    .slice(0, 64).replace(/^-|-$/g, "")
}

export function appMarkdown(serverId: string, selected: readonly { alias: string; label: string }[], description: string, body: string) {
  const name = `app-${serverId.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-/, "")}`
    .slice(0, 64).replace(/-$/, "")
  return [
    "---", `name: ${name}`, `description: ${JSON.stringify(description)}`,
    `allowed-tools: ${JSON.stringify(selected.map(tool => tool.alias))}`,
    "metadata:", `  lotus_mcp_server: ${JSON.stringify(serverId)}`, "---", body, "",
    // The host can switch modes after import. Skill over MCP exposes original
    // names, while native discovery uses aliases. Never embed free-form labels.
    ...selected.map(({ alias, label }) => {
      const original = label !== alias && /^[A-Za-z0-9_.-]{1,128}$/.test(label)
      return "- `" + alias + "`" + (original ? " (`" + label + "`)" : "")
    }),
  ].join("\n")
}

export function readSkill(id: string, result: unknown) {
  const skill = (result as { skill?: SkillDefinition } | null)?.skill
  if (!skill || skill.id !== id || typeof skill.name !== "string" || !skill.name.trim() ||
      typeof skill.description !== "string" || !skill.description.trim() || typeof skill.prompt !== "string" || !skill.prompt.trim() ||
      !Array.isArray(skill.tool_refs) || !skill.tool_refs.every((ref) => typeof ref === "string")) {
    throw new Error("Invalid skill import response")
  }
  return skill
}

export type SkillImportFailure = `skill_import_${"invalid" | "denied" | "unsupported" | "duplicate" | "conflict" | "too_large" | "uncertain" | "preview_error"}`

export function skillImportFailure(status: number | undefined, installing: boolean): SkillImportFailure {
  switch (status) {
    case 400: case 422: return "skill_import_invalid"
    case 401: case 403: return "skill_import_denied"
    case 404: case 405: return "skill_import_unsupported"
    case 409: return "skill_import_duplicate"
    case 412: return "skill_import_conflict"
    case 413: return "skill_import_too_large"
  }
  return installing ? "skill_import_uncertain" : "skill_import_preview_error"
}
