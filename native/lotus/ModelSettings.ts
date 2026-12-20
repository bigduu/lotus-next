import { localize as l, text } from "./preferences"
import { api, ensure, loadSnapshot, object, section, unconfirmed } from "./ProviderAPI"

export const retryFields = [
  { key: "max_attempts", label: "retry_max_attempts", hint: "retry_max_attempts_hint", min: 1, max: 12 },
  {
    key: "attempt_timeout_ms",
    label: "retry_attempt_timeout",
    hint: "retry_attempt_timeout_hint",
    min: 1000,
    max: 600000,
  },
  { key: "total_budget_ms", label: "retry_total_budget", hint: "retry_total_budget_hint", min: 1000, max: 3600000 },
  { key: "base_delay_ms", label: "retry_base_delay", hint: "retry_base_delay_hint", min: 1, max: 300000 },
  { key: "max_delay_ms", label: "retry_max_delay", hint: "retry_max_delay_hint", min: 1, max: 300000 },
] as const

type RetryKey = (typeof retryFields)[number]["key"]
export type RetryDraft = Record<RetryKey, string>
type Retry = { custom: boolean; draft: RetryDraft }
function retry(raw: unknown, custom: boolean): Retry {
  ensure(object(raw), text("retry_effective_unavailable"))
  const draft = {} as RetryDraft
  for (const { key } of retryFields) {
    ensure(Number.isSafeInteger(raw[key]), text("retry_effective_unavailable"))
    draft[key] = String(raw[key])
  }
  return { custom, draft }
}

export async function loadRetry(base: string) {
  const core = await section(base, "core")
  ensure(object(core))
  if (core.llm_retry != null) return retry(core.llm_retry, true)
  const defaults = await api(base, "execute/defaults")
  ensure(object(defaults))
  return retry(defaults.upstream_retry, false)
}

export function retryEdit(state: Retry, draft: RetryDraft) {
  const base: Partial<Record<RetryKey, number>> = {}
  const changes: Partial<Record<RetryKey, number>> = {}
  for (const { key, label, min, max } of retryFields) {
    const value = Number(draft[key])
    ensure(
      /^\d+$/.test(draft[key].trim()) && value >= min && value <= max,
      l(
        "{{name}}需为 {{range}} 的整数",
        "{{name}} must be an integer in the range {{range}}.",
        "{{name}}必須為 {{range}} 的整數。",
        "{{name}} には {{range}} の整数を入力してください。",
        "{{name}} doit être un entier dans la plage {{range}}.",
        "{{name}} का मान {{range}} का पूर्णांक होना चाहिए।",
      )
        .replace("{{name}}", text(label))
        .replace("{{range}}", min + "–" + max),
    )
    if (!state.custom || value !== Number(state.draft[key])) {
      base[key] = Number(state.draft[key])
      changes[key] = value
    }
  }
  ensure(
    Number(draft.base_delay_ms) <= Number(draft.max_delay_ms),
    l(
      "初始退避不能超过最大退避",
      "Initial backoff cannot exceed the maximum.",
      "初始退避不能超過最大退避。",
      "初回の待機時間が最大待機時間を超えています。",
      "Le délai initial ne peut pas dépasser le délai maximal.",
      "प्रारंभिक विलंब अधिकतम विलंब से अधिक नहीं हो सकता।",
    ),
  )
  return { base: { llm_retry: state.custom ? base : null }, changes: { llm_retry: changes } }
}

export async function saveRetry(base: string, state: Retry, draft: RetryDraft) {
  const edit = retryEdit(state, draft)
  if (!Object.keys(edit.changes.llm_retry).length) return state
  const result = await section(base, "core", edit)
  ensure(object(result) && object(result.llm_retry), unconfirmed)
  const fresh = retry(result.llm_retry, true)
  for (const { key } of retryFields) {
    if (key in edit.changes.llm_retry) ensure(Number(fresh.draft[key]) === Number(draft[key]), unconfirmed)
  }
  return fresh
}

export type LimitRow = { id: number; pattern: string; context: string; output: string; margin: string }
export type LimitState = {
  original: unknown[]
  draft: LimitRow[]
  unlimited: boolean
  models: string[]
  fallback: string
}
export const newLimit = (id: number): LimitRow => ({ id, pattern: "", context: "", output: "", margin: "" })

export function tokens(raw: string) {
  const parts = /^(\d+(?:\.\d+)?)([km])?$/i.exec(raw.trim().replace(/[,_\s]/g, ""))
  if (!parts) return null
  const suffix = parts[2]?.toLowerCase()
  const number = Number(parts[1]) * (suffix === "m" ? 1000000 : suffix === "k" ? 1000 : 1)
  return Number.isSafeInteger(number) && number <= 4294967295 ? number : null
}

function format(v: unknown) {
  if (v == null) return ""
  ensure(typeof v === "number" && Number.isSafeInteger(v) && v >= 0)
  return v > 0 && v % 1000000 === 0 ? v / 1000000 + "M" : v > 0 && v % 1000 === 0 ? v / 1000 + "K" : String(v)
}

function rows(original: unknown[]): LimitRow[] {
  return original.map((value, id) => {
    ensure(object(value) && typeof value.model_pattern === "string" && typeof value.max_context_tokens === "number")
    ensure(value.unlimited_output == null || typeof value.unlimited_output === "boolean")
    ensure(!(value.unlimited_output && value.max_output_tokens != null))
    return {
      id,
      pattern: value.model_pattern,
      context: format(value.max_context_tokens),
      output: value.unlimited_output ? "unlimited" : format(value.max_output_tokens),
      margin: format(value.safety_margin),
    }
  })
}

export function limitEdit(draft: LimitRow[], unlimited: boolean) {
  const seen = new Set<string>()
  return draft.map((row) => {
    const pattern = row.pattern.trim()
    ensure(pattern, text("model_pattern_is_required_327363dc"))
    ensure(!seen.has(pattern.toLowerCase()), text("duplicate_model_8846705b").replace("{{v0}}", pattern))
    seen.add(pattern.toLowerCase())
    const context = tokens(row.context)
    ensure(
      context !== null && context >= 1000,
      text("the_context_window_for_must_be_an_integer_of_at_least_1_3efecb54").replace("{{v0}}", pattern),
    )
    const uncapped = unlimited && row.output === "unlimited"
    const output = uncapped || !row.output ? null : tokens(row.output)
    ensure(
      uncapped || !row.output || (output !== null && output >= 1),
      text("maximum_output_for_must_be_an_integer_of_at_least_1_f032d4bd").replace("{{v0}}", pattern),
    )
    ensure(
      output === null || output <= context,
      text("maximum_output_for_cannot_exceed_its_context_window_e5cd692f").replace("{{v0}}", pattern),
    )
    const margin = row.margin.trim() ? tokens(row.margin) : undefined
    ensure(
      margin !== null,
      text("the_safety_margin_for_must_be_a_nonnegative_integer_e71fc7c5").replace("{{v0}}", pattern),
    )
    ensure(
      margin === undefined || margin < context,
      text("the_safety_margin_for_must_be_smaller_than_its_context__94c4d58b").replace("{{v0}}", pattern),
    )
    return {
      model_pattern: pattern,
      max_context_tokens: context,
      max_output_tokens: output,
      ...(uncapped ? { unlimited_output: true } : {}),
      ...(margin === undefined ? {} : { safety_margin: margin }),
    }
  })
}

export async function loadLimits(base: string): Promise<LimitState> {
  const [original, info, snapshot] = await Promise.all([
    section(base, "model-limits"),
    api(base, "bamboo/model-limits/defaults").catch(() => null),
    loadSnapshot(base).catch(() => null),
  ])
  ensure(Array.isArray(original))
  const draft = rows(original)
  const fallback = object(info) && Array.isArray(info.model_limits) ? info.model_limits[0] : null
  const models = [...new Set(snapshot?.instances.filter((i) => i.enabled).flatMap((i) => i.models) ?? [])]
  return {
    original,
    draft,
    models,
    fallback:
      object(fallback) && Number.isSafeInteger(fallback.max_context_tokens) ? format(fallback.max_context_tokens) : "",
    unlimited:
      ((object(info) && info.supports_unlimited_output === true) || draft.some((row) => row.output === "unlimited")) &&
      (!object(fallback) || fallback.max_output_tokens !== null),
  }
}

export async function saveLimits(base: string, state: LimitState, draft: LimitRow[]) {
  const changes = limitEdit(draft, state.unlimited)
  const original = await section(base, "model-limits", { base: state.original, changes })
  ensure(Array.isArray(original), unconfirmed)
  const fresh = rows(original)
  ensure(JSON.stringify(limitEdit(fresh, state.unlimited)) === JSON.stringify(changes), unconfirmed)
  return { ...state, original, draft: fresh }
}

// Resolve only persisted model names. Never report an unsaved capacity as active.
export async function effectiveWindows(base: string, saved: LimitRow[]) {
  const result = await api(base, "bamboo/model-limits/effective", "POST", {
    models: saved.map((row) => ({ model: row.pattern })),
  })
  ensure(object(result) && Array.isArray(result.model_windows) && result.model_windows.length === saved.length)
  const windows = new Map<string, string>()
  result.model_windows.forEach((entry: unknown, index: number) => {
    if (!object(entry) || typeof entry.max_context_tokens !== "number" || entry.max_context_tokens <= 0) return
    const size = format(entry.max_context_tokens)
    windows.set(
      saved[index].pattern,
      entry.uses_context_fallback ? text("model_limits_context_fallback").replace("{{tokens}}", size) : size,
    )
  })
  return windows
}
