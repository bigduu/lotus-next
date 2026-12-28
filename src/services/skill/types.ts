/**
 * Skill system types
 */

export interface SkillDefinition {
  id: string;
  name: string;
  description: string;
  prompt: string;
  tool_refs: string[];
  license?: string;
  compatibility?: string;
  metadata?: unknown;
}

export interface SkillFilter {
  search?: string;
  includeDisabled?: boolean;
}

export interface SkillListResponse {
  skills: SkillDefinition[];
  total: number;
}

export interface SkillSuggestion {
  message: string;
  location?: string;
}

export const isSkillAppId = (id: unknown): id is string =>
  typeof id === "string" && /^[A-Za-z0-9_-][A-Za-z0-9_.-]*$/.test(id);

export const skillSources = ["builtin", "user", "workspace", "project", "plugin"] as const;
export type SkillSource = typeof skillSources[number] | "unknown";

export interface ManagedSkill extends Pick<SkillDefinition, "id" | "name" | "description" | "license" | "compatibility"> {
  source: SkillSource;
  appId?: string;
  prompt?: string;
  tool_refs?: string[];
  availability: "ready" | "retained" | "view_only";
  score: number | null;
  suggestions: SkillSuggestion[];
}
