import type { ProviderInstance } from "@shared/types/providerConfig"
import type { ModelCapabilities } from "@shared/types/providerModelRef"

const catalogHosts = new Map([
  ["api.openai.com", "openai"], ["api.anthropic.com", "anthropic"], ["generativelanguage.googleapis.com", "google"],
  ["api.deepseek.com", "deepseek"], ["api.moonshot.cn", "moonshotai-cn"], ["api.moonshot.ai", "moonshotai"],
  ["dashscope.aliyuncs.com", "alibaba-cn"], ["dashscope-intl.aliyuncs.com", "alibaba"],
  ["open.bigmodel.cn", "zhipuai"], ["api.z.ai", "zai"], ["api.minimax.io", "minimax"], ["api.minimaxi.com", "minimax-cn"],
])

// A gateway using the OpenAI wire format need not sell OpenAI's models at OpenAI's rates.
export function catalogSource(instance?: ProviderInstance) {
  if (!instance) return ""
  const base = instance.config.base_url
  if (!base) return instance.type === "gemini" ? "google" : instance.type === "bodhi" ? "" : instance.type
  try {
    const url = new URL(String(base))
    const id = catalogHosts.get(url.hostname)
    if (!id) return ""
    return ["zai", "zhipuai"].includes(id) && url.pathname.includes("/coding/") ? id + "-coding-plan" : id
  } catch { return "" }
}

export const costKeys = ["input", "output", "cache_read", "cache_write"] as const
export type ModelRates = Partial<Record<typeof costKeys[number], number>>
export type ModelEntry = {
  id: string
  input?: number
  context?: number
  output?: number
  rates: ModelRates
  tiers: { threshold: number; rates: ModelRates }[]
}
export type ModelDirectory = Map<string, Map<string, ModelEntry>>

const record = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v)
const tokens = (n: unknown) => typeof n === "number" && Number.isSafeInteger(n) && n > 0 ? n : undefined
function readRates(value: unknown) {
  const rates: ModelRates = {}
  if (record(value)) for (const key of costKeys) {
    const n = value[key]
    if (typeof n === "number" && Number.isFinite(n) && n >= 0) rates[key] = n
  }
  return rates
}

export function parseDirectory(value: unknown): ModelDirectory {
  const catalog: ModelDirectory = new Map()
  if (record(value)) for (const [key, vendor] of Object.entries(value)) {
    if (!record(vendor) || !record(vendor.models) || vendor.id !== key) continue
    const entries = new Map<string, ModelEntry>()
    for (const [id, spec] of Object.entries(vendor.models)) {
      if (!record(spec) || spec.id !== id || !id.trim()) continue
      const limit = record(spec.limit) ? spec.limit : {}
      const price = record(spec.cost) ? spec.cost : {}
      const tiers: ModelEntry["tiers"] = []
      if (Array.isArray(price.tiers)) for (const tier of price.tiers) {
        if (!record(tier) || !record(tier.tier) || tier.tier.type !== "context") continue
        const threshold = tokens(tier.tier.size)
        if (threshold) tiers.push({ threshold, rates: readRates(tier) })
      }
      const rates = readRates(price)
      const input = tokens(limit.input)
      const context = tokens(limit.context)
      const output = tokens(limit.output)
      if (context || input || output || Object.keys(rates).length) entries.set(id, { id, input, context, output, rates, tiers })
    }
    if (entries.size) catalog.set(key, entries)
  }
  if (!catalog.size) throw new Error("No model specifications found")
  return catalog
}

function usableWindow(n: unknown) {
  const count = tokens(n)
  return count && count >= 2048 ? count : undefined
}

function listedWindow(whole?: number, input?: number) {
  const total = usableWindow(whole)
  const prompt = usableWindow(input)
  const context = prompt && total ? Math.min(total, prompt) : total ?? prompt
  return { context, whole: total && context && total > context ? total : undefined }
}

// On a relay, an exact ID can still resolve limits if all catalog entries agree.
// Never infer which price the relay charges from a shared model name.
export function sharedLimits(directory: ModelDirectory, id: string) {
  let found: Pick<ModelEntry, "input" | "context" | "output"> | undefined
  for (const vendor of directory.values()) {
    const entry = vendor.get(id)
    if (!entry) continue
    if (found && (entry.context !== found.context || entry.input !== found.input || entry.output !== found.output)) return
    found = { context: entry.context, input: entry.input, output: entry.output }
  }
  return found
}

export type ModelLimitSuggestion = Pick<ModelEntry, "context" | "output">

/** Keep the reference window separate from Bamboo's persisted and effective limits. */
export function modelDefaults(id: string, upstream?: ModelCapabilities, entry?: Pick<ModelEntry, "context" | "input" | "output">) {
  const reported = listedWindow(upstream?.max_context_tokens, upstream?.max_input_tokens)
  const listed = listedWindow(entry?.context, entry?.input)
  const match = /(?:^|[-_ @[(:])(\d{1,4}(?:\.\d{1,2})?)([km])(?:\]|\))?$/i.exec(id)
  const estimate = match ? usableWindow(Number(match[1]) * (match[2].toLowerCase() === "k" ? 1000 : 1000000)) : undefined
  const context = reported.context ?? listed.context ?? estimate
  const output = tokens(upstream?.max_output_tokens) ?? entry?.output
  return {
    context, output: output && context ? Math.min(context, output) : output,
    whole: reported.context ? reported.whole : listed.whole,
    contextSource: reported.context ? "upstream" : listed.context ? "directory" : estimate ? "estimate" : undefined,
    outputSource: tokens(upstream?.max_output_tokens) ? "upstream" : entry?.output ? "directory" : undefined,
  } as const
}
