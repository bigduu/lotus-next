import type { SystemBambooConfig } from "@shared/types/systemConfig"

export interface SectionEdit {
  section: string
  base: unknown
  changes: unknown
}

// Only send the old values of the edited fields. Never echo a full settings
// snapshot (which may contain masked secrets or unrelated stale values).
function project(base: unknown, patch: unknown): unknown {
  if (!patch || typeof patch !== "object" || Array.isArray(patch)) return base ?? null
  if (base == null) return null
  return Object.fromEntries(Object.entries(patch).map(([key, value]) =>
    [key, project((base as Record<string, unknown>)[key], value)]))
}

export function sectionEdit(base: SystemBambooConfig, patch: SystemBambooConfig): SectionEdit | undefined {
  const keys = Object.keys(patch)
  const edit = (section: string, source: unknown, changes: unknown) =>
    ({ section, base: project(source, changes), changes })
  if (keys.length === 1) {
    const key = keys[0]
    if (key === "memory" || key === "subagents" || key === "hooks") return edit(key, base[key], patch[key])
    if (key === "tools" || key === "skills") return edit("tools-skills", base, patch)
  }
  if (keys.length && keys.every((key) => ["http_proxy", "https_proxy", "context_management"].includes(key))) {
    return edit("core", base, patch)
  }
}
