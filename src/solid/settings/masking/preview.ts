import { categories, type Action, type Category, type Presets } from "./presets"
import type { MaskRule } from "./rules"

type Receipt = {
  state: "applied" | "pending" | "failed" | "unknown"
  published_revision: number | null
  applied_revision: number | null
}

export type Preview = {
  roles?: { chat: string | null; vision: string | null }
  checks?: CategoryCheck[]
  hold?: Reason | null
  text: string
  replacements: number
  matches: boolean
  runtime: Receipt
}

const count = (n: unknown): n is number => typeof n === "number" && Number.isSafeInteger(n) && n >= 0
const record = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === "object" && !Array.isArray(value)

export function receipt(value: unknown): Receipt {
  const unknown: Receipt = { state: "unknown", published_revision: null, applied_revision: null }
  if (!record(value)) return unknown
  const { state, published_revision, applied_revision } = value
  if (state !== "applied" && state !== "pending" && state !== "failed" && state !== "unknown") return unknown
  if (published_revision !== null && !count(published_revision)) return unknown
  if (applied_revision !== null && !count(applied_revision)) return unknown
  if (state === "applied" && (published_revision === null || published_revision !== applied_revision)) return unknown
  return { state, published_revision, applied_revision }
}

/** Accept only the manual text contract. Discard unknown fields and error details. */
export function readPreview(data: unknown, rules: MaskRule[], sample: string): Preview | null {
  if (!record(data) || data.version !== 1 || data.source !== "draft" || typeof data.matches_published !== "boolean"
    || !record(data.coverage) || data.coverage.scope !== "manual_text"
    || data.coverage.image_pixels !== "not_checked" || data.coverage.file_bytes !== "not_checked"
    || data.coverage.external_tools !== "not_checked" || data.coverage.protocol_fields !== "not_checked"
    || typeof data.text !== "string" || new TextEncoder().encode(data.text).length > 16384
    || data.enabled_rules !== rules.filter((rule) => rule.enabled).length || !count(data.replacements)
    || (data.replacements === 0 && data.text !== sample) || (data.enabled_rules === 0 && data.replacements !== 0)) {
    return null
  }
  return {
    text: data.text,
    replacements: data.replacements,
    matches: data.matches_published,
    runtime: receipt(data.provider_runtime),
  }
}

/** Invalidation also covers A → B → A edits and transports that ignore cancellation. */
export function createPreviewRequest(scope: () => string) {
  const initial = scope()
  let active: AbortController | undefined
  function reset() {
    active?.abort()
    active = undefined
  }
  async function run(
    request: (signal: AbortSignal) => Promise<unknown>,
    receive: (value: unknown) => void,
  ) {
    reset()
    if (scope() !== initial) return receive(null)
    const current = new AbortController()
    active = current
    let result: unknown
    try {
      result = await request(current.signal)
    } catch {
      result = null
    }
    if (active !== current) return
    active = undefined
    receive(scope() === initial ? result : null)
  }
  return { reset, run }
}

export type CategoryCheck = { category: Category; action: Action; count: number }
export type Reason = "sensitive_value" | "unchecked_media" | "unsupported_document" | "unavailable"

function modelLabel(value: unknown) {
  if (!record(value)) return null
  const valid = (part: unknown) => typeof part === "string" && /^[\p{L}\p{N}._+:/-]{1,256}$/u.test(part) && !part.includes("://")
  return valid(value.provider) && valid(value.model) ? `${value.provider} / ${value.model}` : null
}

/** Decline a partial reply. A missing category must never read as a clean scan. */
export function readPresetPreview(data: unknown, rules: MaskRule[], sample: string, draft: Presets, media: boolean): Preview | null {
  return readV2(data, sample, "draft", rules.filter((rule) => rule.enabled).length, draft, media)
}

/** Only the published policy is needed beside an attachment. Discard sample and transformed text. */
export function readImagePreview(data: unknown, sample: string) {
  if (!record(data) || data.matches_published !== true || !record(data.categories)
    || !count(data.enabled_rules) || typeof data.strict !== "boolean") return null
  const actions: Presets["actions"] = {}
  for (const category of categories) {
    const hit = data.categories[category]
    if (record(hit) && (hit.action === "mask" || hit.action === "warn" || hit.action === "block")) {
      actions[category] = hit.action
    }
  }
  const result = readV2(data, sample, "published", data.enabled_rules, { actions, strict: data.strict }, true)
  if (!result || result.runtime.state !== "applied" || result.runtime.applied_revision === null) return null
  return {
    revision: result.runtime.applied_revision, roles: result.roles, hold: result.hold, strict: data.strict,
    checked: sample.length > 0 && (data.enabled_rules > 0 || Object.keys(actions).length > 0),
    replacements: result.replacements, warned: result.checks?.some((hit) => hit.action === "warn" && hit.count > 0),
  }
}

function readV2(data: unknown, sample: string, source: "draft" | "published", enabled: number,
  draft: Pick<Presets, "actions" | "strict">, media: boolean): Preview | null {
  const hasChecks = enabled > 0 || Object.keys(draft.actions).length > 0
  if (!record(data) || data.version !== 2 || data.source !== source || typeof data.matches_published !== "boolean"
    || !record(data.coverage) || data.coverage.scope !== "outbound_text" || data.coverage.text !== (hasChecks ? "checked" : "not_checked")
    || data.coverage.image_pixels !== "not_checked" || data.coverage.file_bytes !== "not_checked"
    || data.coverage.external_tools !== "not_checked" || data.coverage.protocol_fields !== "not_checked"
    || data.placeholder_scope !== "preview" || data.strict !== draft.strict || !record(data.categories)
    || data.enabled_rules !== enabled || !count(data.replacements)
    || Object.keys(data.categories).length !== Object.keys(draft.actions).length) return null
  const checks: CategoryCheck[] = []
  for (const category of categories) {
    const action = draft.actions[category]
    if (!action) continue
    const hit = data.categories[category]
    if (!record(hit) || hit.action !== action || !count(hit.count)) return null
    checks.push({ category, action, count: hit.count })
  }
  const { hold } = data
  if (hold !== null && hold !== "sensitive_value" && hold !== "unchecked_media" &&
    hold !== "unsupported_document" && hold !== "unavailable") return null
  const blocked = checks.some((hit) => hit.action === "block" && hit.count > 0)
  if (hold) {
    if ("text" in data || (hold === "unchecked_media" && (!media || !draft.strict)) ||
      (hold === "sensitive_value" && !blocked)) return null
  } else if (blocked || (media && draft.strict) || (!hasChecks && data.replacements !== 0) || typeof data.text !== "string"
    || new TextEncoder().encode(data.text).length > 16384 || (!data.replacements && data.text !== sample)
    || (checks.some((hit) => hit.action === "mask" && hit.count > 0) && (!data.replacements || data.text === sample))) {
    return null
  }
  const configured = record(data.configured_roles) ? data.configured_roles : {}
  return {
    roles: { chat: modelLabel(configured.chat), vision: modelLabel(configured.vision) },
    checks, hold, text: hold ? "" : String(data.text), replacements: data.replacements,
    matches: data.matches_published, runtime: receipt(data.provider_runtime),
  }
}
