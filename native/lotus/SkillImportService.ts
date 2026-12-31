import { Picker } from "nsh"
import { isSkillAppId } from "../../src/services/skill/types"
import {
  MAX_SKILL_BYTES, readSkill, skillImportFailure, validSkillId, type SkillDraft, type SkillImportFailure,
} from "../../src/services/skill/skillDocument"
import { BambooResponseError } from "./BambooSession"
import { isRecord } from "./messageProjection"
import { OwnerCheckUnavailable } from "./OwnerFeature"
import {
  accessLost, authorizeSkills, skillPage, skillRequest, skillTools,
  type SkillDefinition, type ManagedSkill,
} from "./SkillCatalog"

export type ImportFailure = SkillImportFailure | "skill_import_read_error" | "skill_import_app_error" |
  "skill_install_refresh" | "ownerCheckUnavailable"
export type ConnectedApp = { id: string; name: string }
export type Tool = Awaited<ReturnType<typeof skillTools>>[number]
export type AppSelection = { app: ConnectedApp; tools: Tool[] }
export type SkillPreview = { draft: SkillDraft; skill: SkillDefinition; selection?: AppSelection }
type Active = () => boolean
const targets = new WeakMap<ConnectedApp, string>()
class Failure extends Error {
  constructor(readonly reason: ImportFailure) { super(reason) }
}
export function reason(error: unknown, fallback: ImportFailure): ImportFailure {
  if (error instanceof Failure) return error.reason
  if (error instanceof OwnerCheckUnavailable) return "ownerCheckUnavailable"
  if (accessLost(error)) return "skill_import_denied"
  return fallback
}
function check(value: unknown, code: ImportFailure = "skill_import_conflict"): asserts value {
  if (!value) throw new Failure(code)
}

export const tooLarge = (text: string) => text.length > MAX_SKILL_BYTES ||
  new TextEncoder().encode(text).length > MAX_SKILL_BYTES
export const validMarkdown = (text: string) => !tooLarge(text) && !!text.trim() && !text.includes("\0") && !/\p{Cs}/u.test(text)

export async function chooseSkillFile(active: Active, pick: typeof Picker.pickFiles = options => Picker.pickFiles(options)) {
  const result = await pick({ multiple: false, maxSize: MAX_SKILL_BYTES, filters: [{ name: "SKILL.md", extensions: ["md"] }] })
  if (!active() || !result.length) return
  check(result.length === 1, "skill_import_read_error")
  const { name, size, status, file } = result[0]
  check(size <= MAX_SKILL_BYTES, "skill_import_too_large")
  check(status === "read" && file && file.size === size && file.name === name &&
    !/[/\\:\p{Cc}\p{Cf}]/u.test(name) && /\.md$/i.test(name), "skill_import_read_error")
  const bytes = await file.arrayBuffer()
  if (!active()) return
  check(bytes.byteLength === size, "skill_import_read_error")
  const markdown = new TextDecoder("utf-8", { fatal: true }).decode(bytes)
  check(validMarkdown(markdown), "skill_import_read_error")
  return markdown
}

export async function connectedApps(base: string, active: Active) {
  await authorizeSkills(base, active)
  const result = await skillRequest(base, "mcp/servers")
  check(active() && Array.isArray(result.servers), "skill_import_app_error")
  const seen = new Set<string>()
  return result.servers.flatMap((entry) => {
    if (!isRecord(entry) || !isSkillAppId(entry.id)) return []
    check(!seen.has(entry.id), "skill_import_app_error")
    seen.add(entry.id)
    const id = entry.id
    const config = isRecord(entry.config) ? entry.config : {}
    const runtime = isRecord(entry.runtime) ? entry.runtime : {}
    const status = runtime.status ?? entry.status
    if ((entry.enabled ?? config.enabled) !== true || config.enabled === false ||
        typeof status !== "string" || !["ready", "degraded"].includes(status.trim().toLowerCase())) return []
    const name = typeof entry.name === "string" && entry.name.trim() ? entry.name : id
    const app = { id, name }
    // These values identify an app only for the lifetime of this dialog.
    // No transport, credentials or argument values enter generated Markdown.
    const { type, command, args, cwd, url } = isRecord(config.transport) ? config.transport : {}
    targets.set(app, JSON.stringify([id, name, type, command, args, cwd, url, config.allowed_tools, config.denied_tools]))
    return [app]
  })
}

function sameApp(before: ConnectedApp, after: ConnectedApp) {
  return targets.has(before) && targets.get(before) === targets.get(after)
}

function includesTools(available: Tool[], selected: Tool[]) {
  return selected.length > 0 && selected.every(({ alias, label }) =>
    available.some(item => item.alias === alias && item.label === label))
}

export function sameSelection(before: AppSelection, after: AppSelection) {
  return sameApp(before.app, after.app) && before.tools.length === after.tools.length &&
    includesTools(after.tools, before.tools)
}

async function verify(base: string, active: Active, selection?: AppSelection) {
  if (!selection) return authorizeSkills(base, active)
  const { app, tools } = selection
  const current = (await connectedApps(base, active)).find((item) => item.id === app.id)
  check(active() && current && sameApp(app, current))
  const fresh = await skillTools(base, app.id)
  check(active() && includesTools(fresh, tools))
}

function appId(skill: SkillDefinition) {
  const value = isRecord(skill.metadata) ? skill.metadata.lotus_mcp_server : undefined
  return isSkillAppId(value) ? value : undefined
}
function sameSkill(before: SkillDefinition, after: SkillDefinition | ManagedSkill) {
  return before.id === after.id && before.name === after.name && before.description === after.description &&
    before.prompt === after.prompt && before.license === after.license && before.compatibility === after.compatibility &&
    JSON.stringify(before.tool_refs) === JSON.stringify(after.tool_refs) &&
    appId(before) === ("availability" in after ? after.appId : appId(after))
}

async function post(base: string, draft: SkillDraft, enabled?: boolean) {
  const { id, markdown } = draft
  const installing = enabled !== undefined
  check(validSkillId(id) && validMarkdown(markdown), "skill_import_invalid")
  try {
    const result = await skillRequest(base, installing ? "skills/import" : "skills/import/preview", "POST",
      installing ? { id, markdown, enabled } : { id, markdown })
    return readSkill(id, result)
  } catch (error) {
    throw new Failure(skillImportFailure(error instanceof BambooResponseError ? error.status : undefined, installing))
  }
}

export async function previewSkill(base: string, draft: SkillDraft, active: Active, selection?: AppSelection): Promise<SkillPreview> {
  await verify(base, active, selection)
  check(active())
  const skill = await post(base, draft)
  check(active())
  if (selection) {
    const selected = selection.tools.map(tool => tool.alias).sort()
    check(appId(skill) === selection.app.id && JSON.stringify([...skill.tool_refs].sort()) === JSON.stringify(selected))
  }
  return { skill, draft, selection }
}

export async function installSkill(base: string, preview: SkillPreview, enabled: boolean, active: Active) {
  await verify(base, active, preview.selection)
  check(active())
  const result = await post(base, preview.draft, enabled)
  check(active() && sameSkill(preview.skill, result), "skill_import_uncertain")
  try {
    const page = await skillPage(base, active)
    const live = page.skills.find((item) => item.id === result.id)
    // An MCP endpoint or original tool name can change without changing
    // either the installed skill's server ID or its declared aliases.
    if (preview.selection) await verify(base, active, preview.selection)
    check(active() && live && live.availability === "ready" && live.source === "user" && sameSkill(result, live) &&
      page.disabled.has(result.id) !== enabled)
    return { page, live }
  } catch {
    throw new Failure("skill_install_refresh")
  }
}
