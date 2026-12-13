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

export interface ManagedSkill extends Pick<SkillDefinition, "id" | "name" | "description" | "license" | "compatibility"> {
  tool_refs?: string[];
  availability: "ready" | "retained" | "view_only";
  score: number | null;
  suggestions: SkillSuggestion[];
}
