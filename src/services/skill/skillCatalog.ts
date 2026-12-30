import { isSkillAppId, skillSources } from "./types";
import type { ManagedSkill, SkillDefinition, SkillListResponse } from "./types";

interface CatalogEntry {
  id: string;
  name: string;
  description: string;
  source?: string;
  availability: ManagedSkill["availability"];
  quality?: {
    score_version: number;
    state: string;
    score: number | null;
    suggestions?: { message: string; location?: string }[];
  };
}

function managementRow(entry: CatalogEntry, definition?: SkillDefinition): ManagedSkill {
  const metadata = definition?.metadata;
  const appId = metadata && typeof metadata === "object" && "lotus_mcp_server" in metadata
    ? metadata.lotus_mcp_server : undefined;
  const quality = entry.quality;
  const value = quality?.score;
  const score = quality?.score_version === 1 && quality.state === "rated"
    && typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= 100 ? value : null;
  return {
    id: entry.id,
    name: entry.name || entry.id,
    description: entry.description,
    appId: isSkillAppId(appId) ? appId : undefined,
    source: skillSources.find((source) => source === entry.source) ?? "unknown",
    prompt: entry.availability === "ready" || entry.availability === "retained" ? definition?.prompt : undefined,
    license: definition?.license,
    compatibility: definition?.compatibility,
    tool_refs: definition?.tool_refs,
    availability: definition && (entry.availability === "ready" || entry.availability === "retained")
      ? entry.availability : "view_only",
    score,
    suggestions: score !== null && Array.isArray(quality?.suggestions)
      ? quality.suggestions.flatMap((item) => typeof item?.message === "string" && item.message.trim()
        ? [{ message: item.message, location: typeof item.location === "string" ? item.location : undefined }]
        : [])
      : [],
  };
}

export type SkillInventory = SkillListResponse & { management?: { entries: CatalogEntry[] } }

export function managedSkills(result: SkillInventory): ManagedSkill[] {
  const entries = result.management?.entries;
  if (!Array.isArray(entries)) {
    return result.skills.map((skill) => managementRow({ ...skill, availability: "ready" }, skill));
  }
  const definitions = new Map(result.skills.map((skill) => [skill.id, skill]));
  return entries.map((entry) => managementRow(entry, definitions.get(entry.id)));
}

export const statusKeys = {
  all: "skill_any_state", enabled: "skill_state_enabled", disabled: "skill_state_disabled", view_only: "skill_view_only",
} as const
export const sourceKeys = {
  all: "skill_any_source", builtin: "workflow_picker_source_builtin", user: "workflow_picker_source_user",
  project: "workflow_picker_source_project", workspace: "workflow_picker_source_workspace",
  plugin: "workflow_picker_source_plugin", unknown: "skill_other_source",
} as const

export type SourceFilter = keyof typeof sourceKeys | `app:${string}`

type AppTool = { alias: string; server_id: string; original_name: string }
export function appToolChoices(serverId: string, tools: AppTool[]) {
  const aliases = new Set<string>()
  return tools.flatMap(({ alias, server_id, original_name }) => {
    if (server_id !== serverId || aliases.has(alias) || alias.length > 64) return []
    const canonical = /^mcp__v1_[a-z2-7]{26}_[a-z2-7]{26}$/.test(alias)
    const legacy = alias.startsWith(`mcp__${serverId}__`) && /^mcp__[A-Za-z0-9_-]+__[A-Za-z0-9_-]+$/.test(alias)
    if (!canonical && !legacy) return []
    aliases.add(alias)
    return [{ alias, label: original_name || alias }]
  })
}
