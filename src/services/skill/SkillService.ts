/**
 * Skill Service
 *
 * Manages skills and skill-related operations.
 * Uses unified ApiClient for HTTP requests.
 */
import { apiClient } from "../api";
import { isSkillAppId, skillSources } from "./types";
import type { ManagedSkill, SkillDefinition, SkillListResponse, SkillFilter } from "./types";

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

/**
 * Service for managing skills
 */
export class SkillService {
  /**
   * List all skills with optional filtering
   * @param filter - Optional filter criteria
   * @param refresh - If true, reload skills from disk before returning
   */
  async listSkills(filter?: SkillFilter, refresh?: boolean): Promise<SkillListResponse> {
    const params = new URLSearchParams();
    if (filter?.search) params.append("search", filter.search);
    if (filter?.includeDisabled) params.append("include_disabled", "true");
    if (refresh) params.append("refresh", "true");

    const queryString = params.toString();
    const path = queryString ? `skills?${queryString}` : "skills";
    return apiClient.get<SkillListResponse>(path);
  }

  /** Settings only. The composer must never receive catalog-only entries. */
  async listManagedSkills(): Promise<ManagedSkill[]> {
    const result = await apiClient.get<SkillListResponse & { management?: { entries: CatalogEntry[] } }>(
      "skills?include_disabled=true&include_management=true&refresh=true",
    );
    const entries = result.management?.entries;
    if (!Array.isArray(entries)) {
      return result.skills.map((skill) => managementRow({ ...skill, availability: "ready" }, skill));
    }
    const definitions = new Map(result.skills.map((skill) => [skill.id, skill]));
    return entries.map((entry) => managementRow(entry, definitions.get(entry.id)));
  }

  /**
   * Get a single skill by ID
   */
  async getSkill(id: string): Promise<SkillDefinition> {
    return apiClient.get<SkillDefinition>(`skills/${id}`);
  }

  /**
   * Get tools filtered by skills
   */
  async getFilteredTools(sessionId?: string): Promise<unknown[]> {
    const params = sessionId ? `?session_id=${encodeURIComponent(sessionId)}` : "";
    const data = await apiClient.get<{ tools?: unknown[] }>(`skills/filtered-tools${params}`);
    return data.tools ?? [];
  }
}

// Export singleton instance
export const skillService = new SkillService();
