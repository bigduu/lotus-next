import { appToolChoices, managedSkills, type SkillInventory } from "../../src/services/skill/skillCatalog"
import { isSkillAppId, type ManagedSkill, type SkillDefinition } from "../../src/services/skill/types"
import { BambooResponseError, request } from "./BambooSession"
import { isRecord } from "./messageProjection"
import { OwnerCheckUnavailable } from "./OwnerFeature"
import { checkOwner } from "./settingsCatalog"

export type { ManagedSkill }
export type { SkillDefinition }
export type SkillPage = { skills: ManagedSkill[]; disabled: Set<string> }
type Active = () => boolean
const section = "bamboo/config/sections/tools-skills"
const managed = "skills?include_disabled=true&include_management=true&refresh=true"

function check(value: unknown): asserts value {
  if (!value) throw Error()
}

class AccessError extends Error {}
export const accessLost = (error: unknown) => error instanceof AccessError || error instanceof OwnerCheckUnavailable ||
  (error instanceof BambooResponseError && (error.status === 401 || error.status === 403))
export async function authorizeSkills(base: string, active: Active) {
  check(active())
  const allowed = await checkOwner(base).catch(error => {
    if (error instanceof SyntaxError || (error instanceof BambooResponseError &&
      error.status < 500 && error.status !== 408 && error.status !== 429)) return false
    throw new OwnerCheckUnavailable()
  })
  if (!allowed) throw new AccessError()
  check(active())
}

export async function skillRequest(base: string, path: string, method = "GET", body?: unknown) {
  const response = await request(base + "/api/v1/" + path, {
    method,
    cache: "no-store",
    headers: body === undefined ? undefined : { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  const data: unknown = await response.json()
  check(isRecord(data))
  return data
}

const optionalString = (value: unknown) => value === undefined || typeof value === "string"
const strings = (value: unknown): value is string[] =>
  Array.isArray(value) && value.every((item) => typeof item === "string")

function entries(rows: unknown) {
  check(Array.isArray(rows))
  const seen = new Set<string>()
  for (const row of rows) {
    check(isRecord(row) && typeof row.id === "string" && !!row.id.trim() && row.id === row.id.trim() &&
      !/[\p{Cc}\p{Cf}]/u.test(row.id) && !seen.has(row.id))
    check(optionalString(row.name) && optionalString(row.description) && optionalString(row.prompt) &&
      optionalString(row.license) && optionalString(row.compatibility) &&
      (row.tool_refs == null || strings(row.tool_refs)))
    seen.add(row.id)
  }
}

async function management(base: string) {
  const data = await skillRequest(base, managed)
  entries(data.skills)
  if (data.management !== undefined) {
    check(isRecord(data.management))
    entries(data.management.entries)
  }
  return managedSkills(data as unknown as SkillInventory)
}

async function readSettings(base: string, active: Active) {
  let config: Record<string, unknown>, legacy = false
  try {
    const sectionData = await skillRequest(base, section)
    check(sectionData.status === "healthy" && isRecord(sectionData.data))
    config = sectionData.data
  } catch (error) {
    if (!active() || !(error instanceof BambooResponseError) || ![404, 405].includes(error.status)) throw error
    config = await skillRequest(base, "bamboo/config")
    legacy = true
  }
  const skills = config.skills === undefined ? {} : config.skills
  check(isRecord(skills) && (skills.disabled === undefined || strings(skills.disabled)))
  const disabled = skills.disabled
  return {
    disabled: new Set(disabled?.map((value) => value.trim()).filter(Boolean)),
    before: disabled ?? null,
    legacy: legacy ? { skills, model_limits: config.model_limits } : undefined,
  }
}

async function read(base: string, active: Active) {
  await authorizeSkills(base, active)
  const [skills, config] = await Promise.all([management(base), readSettings(base, active)])
  check(active())
  return { skills, ...config }
}

export async function skillPage(base: string, active: Active): Promise<SkillPage> {
  const { skills, disabled } = await read(base, active)
  return { skills, disabled }
}

// A refreshed ID or title alone cannot establish that the inspected instructions,
// origin and tools still describe the same skill.
function matches(left: ManagedSkill | undefined, right: ManagedSkill) {
  return left && left.id === right.id && left.name === right.name && left.description === right.description &&
    left.source === right.source && left.appId === right.appId && left.availability === right.availability &&
    left.prompt === right.prompt && JSON.stringify(left.tool_refs) === JSON.stringify(right.tool_refs)
}

export async function toggleSkill(base: string, skill: ManagedSkill, enabled: boolean, active: Active, selected: Active) {
  check(skill.availability !== "view_only")
  const current = await read(base, active)
  // Leaving a card during the preflight cancels dispatch. Once the request
  // has gone out, read it back even if the user is viewing another card.
  if (!selected()) return
  const id = skill.id
  check(matches(current.skills.find((row) => row.id === id), skill))
  const didWrite = current.disabled.has(id) === enabled
  if (didWrite) {
    if (enabled) current.disabled.delete(id)
    else current.disabled.add(id)
    const disabled = [...current.disabled].sort()
    check(active())
    if (current.legacy) {
      // Legacy Bamboo deletes model limits when omitted. Never replay other sections.
      await skillRequest(base, "bamboo/config", "POST", {
        skills: { ...current.legacy.skills, disabled }, model_limits: current.legacy.model_limits,
      })
    } else {
      await skillRequest(base, section, "PATCH", {
        base: { skills: { disabled: current.before } }, changes: { skills: { disabled } },
      })
    }
  }
  const page = await skillPage(base, active)
  const verified = page.skills.find((row) => row.id === id)
  check(verified && matches(verified, skill) && page.disabled.has(id) !== enabled)
  return { page, skill: verified, didWrite }
}

// Only the callable endpoint can populate a chat. Never offer catalog-only rows.
export async function callableSkills(base: string): Promise<SkillDefinition[]> {
  const data = await skillRequest(base, "skills?refresh=true")
  entries(data.skills)
  return (data.skills as SkillDefinition[]).filter((row) =>
    !!row.name?.trim() && !!row.prompt && !("disabled" in row && row.disabled === true) && !("enabled" in row && row.enabled === false))
}

function server(skill: SkillDefinition) {
  const id = isRecord(skill.metadata) ? skill.metadata.lotus_mcp_server : undefined
  return isSkillAppId(id) ? id : undefined
}

export function sameCallable(live: SkillDefinition, skill: ManagedSkill | SkillDefinition) {
  return live.id === skill.id && live.name === skill.name && !!live.prompt && live.prompt === skill.prompt &&
    JSON.stringify(live.tool_refs) === JSON.stringify(skill.tool_refs) &&
    server(live) === ("availability" in skill ? skill.appId : server(skill))
}

export async function verifyCallable(base: string, skills: (ManagedSkill | SkillDefinition)[], active: Active) {
  await authorizeSkills(base, active)
  if (!skills.length) return
  const current = new Map((await callableSkills(base)).map((item) => [item.id, item]))
  for (const skill of skills) {
    const live = current.get(skill.id)
    check(active() && live && sameCallable(live, skill))
  }
}

export async function skillTools(base: string, server: string) {
  check(isSkillAppId(server))
  const result = await skillRequest(base, "mcp/servers/" + encodeURIComponent(server) + "/tools")
  check(Array.isArray(result.tools))
  const supplied = new Set<string>()
  const tools = result.tools.flatMap((tool) => {
    if (!isRecord(tool)) return []
    const id = tool.server_id ?? tool.serverId
    const alias = tool.alias ?? tool.name
    const name = tool.original_name ?? tool.originalName
    if (id !== server || typeof alias !== "string") return []
    check(!supplied.has(alias))
    supplied.add(alias)
    return [{ server_id: server, alias, original_name: typeof name === "string" ? name : "" }]
  })
  return appToolChoices(server, tools)
}
