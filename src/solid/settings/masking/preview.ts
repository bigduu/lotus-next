import type { MaskRule } from "./rules"

type Receipt = {
  state: "applied" | "pending" | "failed" | "unknown"
  published_revision: number | null
  applied_revision: number | null
}

export type Preview = {
  text: string
  replacements: number
  matches: boolean
  runtime: Receipt
}

const count = (n: unknown): n is number => typeof n === "number" && Number.isSafeInteger(n) && n >= 0
const record = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === "object" && !Array.isArray(value)

function receipt(value: unknown): Receipt {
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
