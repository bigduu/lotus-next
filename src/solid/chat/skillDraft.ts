import type { SkillDefinition } from "@shared/types/skill"
import { createContext } from "solid-js"

export type SkillDraft = {
  /** Undefined when unavailable, null for a draft without a skill. */
  current: () => SkillDefinition | null | undefined
  apply: (skill: SkillDefinition) => boolean
  clear: (id: string) => void
}

export const SkillDraftContext = createContext<SkillDraft>()
