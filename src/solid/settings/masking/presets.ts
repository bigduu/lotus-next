import { readRules, type MaskRule } from "./rules"

export const categories = ["credential", "person", "username", "address", "email", "phone", "china_resident_id", "path"] as const
export type Category = typeof categories[number]
export type Action = "mask" | "warn" | "block"
export type Presets = {
  actions: Partial<Record<Category, Action>>
  accounts: string[]
  private_folders: string[]
  strict: boolean
}

export type Policy = {
  revision: number
  data: Record<string, unknown>
  rules: MaskRule[]
  presets: Presets
  legacy: boolean
}

export const blank = (): Presets => ({ actions: {}, accounts: [], private_folders: [], strict: false })
export const object = (x: unknown): x is Record<string, unknown> => !!x && typeof x === "object" && !Array.isArray(x)
const names = (x: unknown): x is string[] => Array.isArray(x) && x.length <= 32 && x.every((v) =>
  typeof v === "string" && v.trim() && v.trim() === v && v !== "." && v !== ".." &&
  !/[\\/\p{Cc}]/u.test(v) && new TextEncoder().encode(v).length <= 128)

export function parsePresets(input: unknown): Presets {
  if (!object(input) || Object.keys(input).some((k) => !["accounts", "private_folders", "actions", "strict"].includes(k))
    || !object(input.actions) || !names(input.accounts) || !names(input.private_folders) || typeof input.strict !== "boolean") {
    throw new Error("Unsupported masking settings")
  }
  const actions: Presets["actions"] = {}
  for (const [key, action] of Object.entries(input.actions)) {
    const category = categories.find((name) => name === key)
    if (!category || (action !== "mask" && action !== "warn" && action !== "block")) {
      throw new Error("Unsupported masking category")
    }
    actions[category] = action
  }
  if (actions.username && !input.accounts.length) throw new Error("Missing account name")
  return { actions, accounts: input.accounts, private_folders: input.private_folders, strict: input.strict }
}

export function readPolicy(value: unknown): Policy {
  if (!object(value)) throw new Error("Unavailable model policy")
  const initial = value.status === "missing" && value.source_kind === "default" &&
    value.revision === 0 && value.last_error === null
  if ((value.status !== "healthy" && !initial) || typeof value.revision !== "number" ||
    !Number.isSafeInteger(value.revision) || value.revision < 0 || !object(value.data)) throw new Error("Unavailable model policy")
  const raw = value.data.keyword_masking
  if (!object(raw) || Object.keys(raw).some((k) => !["entries", "presets_v2"].includes(k))) throw new Error("Unsupported masking settings")
  const legacy = !("presets_v2" in raw)
  return {
    data: value.data, revision: value.revision, rules: readRules(raw), legacy,
    presets: legacy ? blank() : parsePresets(raw.presets_v2),
  }
}

export const samePresets = (left: Presets, right: Presets) => left.strict === right.strict &&
  categories.every((key) => left.actions[key] === right.actions[key]) &&
  JSON.stringify(left.accounts) === JSON.stringify(right.accounts) &&
  JSON.stringify(left.private_folders) === JSON.stringify(right.private_folders)

export const enabledCount = (draft: Presets) => Object.keys(draft.actions).length
export const policyPayload = (policy: Policy, rules: MaskRule[], presets: Presets) => ({
  expected_revision: policy.revision,
  data: { ...policy.data, keyword_masking: { entries: rules, presets_v2: parsePresets(presets) } },
})
