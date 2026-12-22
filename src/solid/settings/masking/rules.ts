/** The current Host accepts a full ordered list and returns no coverage or revision. */
export type MaskRule = { pattern: string; match_type: "exact" | "regex"; enabled: boolean }

export function readRules(config: unknown): MaskRule[] {
  if (!config || typeof config !== "object" || !("entries" in config) || !Array.isArray(config.entries)) {
    throw new Error("Missing masking rules")
  }
  return config.entries.map((item): MaskRule => {
    if (!item || typeof item !== "object" || typeof item.pattern !== "string"
      || typeof item.enabled !== "boolean" || (item.match_type !== "exact" && item.match_type !== "regex")
      || Object.keys(item).some((key) => !["pattern", "enabled", "match_type"].includes(key))) {
      // A whole-list write must not silently erase an unknown rule or option.
      throw new Error("Unsupported masking rule")
    }
    return { pattern: item.pattern, match_type: item.match_type, enabled: item.enabled }
  })
}

export function sameRules(left: MaskRule[], right: MaskRule[]) {
  return left.length === right.length && left.every((rule, i) =>
    rule.pattern === right[i]?.pattern && rule.match_type === right[i]?.match_type && rule.enabled === right[i]?.enabled)
}

export const sampleLimit = 2000
const marker = "[MASKED]"

/** Local illustration only. Never execute Host regexes or present partial matches as an outgoing payload. */
export function illustrateLiterals(rules: MaskRule[], sample: string):
  string[] | "mask_regex_unchecked" | "mask_no_rules" | "mask_illustration_unavailable" | "mask_no_literal_matches" {
  const enabled = rules.filter((rule) => rule.enabled)
  if (enabled.some((rule) => rule.match_type === "regex")) return "mask_regex_unchecked"
  if (!enabled.length) return "mask_no_rules"
  if (sample.length > sampleLimit || sample.includes(marker)) return "mask_illustration_unavailable"
  let result = sample
  for (const { pattern } of enabled) {
    if (!pattern) return "mask_illustration_unavailable"
    const parts = result.split(pattern)
    if (parts.length === 1) continue
    // Bound expansion, including a later rule matching an earlier replacement.
    result = parts.join(marker)
    if (result.length > sampleLimit * marker.length) return "mask_illustration_unavailable"
  }
  return result === sample ? "mask_no_literal_matches" : result.split(marker)
}
