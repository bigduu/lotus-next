import { describe, expect, it } from "vitest"
import { catalogSource, modelDefaults, parseDirectory, sharedLimits, type ModelEntry } from "./modelRates"
import snapshot from "./model-directory.json"
import type { ProviderInstance } from "@shared/types/providerConfig"

const connection = (base_url?: string): ProviderInstance => ({
  id: "relay", label: "Relay", enabled: true, type: "openai", config: { base_url },
})
const spec: ModelEntry = { id: "sample", input: 922000, context: 1050000, output: 128000, rates: {}, tiers: [] }
const caps = { supports_tools: true, supports_vision: false, supports_reasoning: false }

describe("Provider model references", () => {
  it("uses exact upstream hosts, never the wire protocol of a relay", () => {
    expect(catalogSource(connection())).toBe("openai")
    expect(catalogSource(connection("https://api.openai.com.relay.test"))).toBe("")
    expect(catalogSource(connection("https://local.test"))).toBe("")
    expect(catalogSource(connection("https://api.moonshot.cn"))).toBe("moonshotai-cn")
    expect(catalogSource(connection("https://api.z.ai/api/coding/paas/v4"))).toBe("zai-coding-plan")
    expect(catalogSource(connection("bad URL"))).toBe("")
  })
  it("preserves free and unknown prices separately, including long context tiers", () => {
    const entries = parseDirectory({ test: { id: "test", models: {
      sample: { id: "sample", limit: { context: 100000, input: 90000 }, cost: {
        input: 0, output: 3, cache_read: -1, cache_write: "5",
        tiers: [{ tier: { type: "context", size: 64000 }, input: 2, output: 4 }],
      } },
      mismatch: { id: "other", limit: { context: 100000 } },
    } } }).get("test")!
    expect(entries.size).toBe(1)
    expect(entries.get("sample")).toMatchObject({ input: 90000, rates: { input: 0, output: 3 },
      tiers: [{ threshold: 64000, rates: { input: 2, output: 4 } }] })
    expect(entries.get("sample")!.rates).toStrictEqual({ input: 0, output: 3 })
    expect(() => parseDirectory({ test: { id: "wrong", models: {} } })).toThrow()
  })
  it("prefers provider limits for the same model and keeps input distinct from total", () => {
    expect(modelDefaults("sample", { ...caps, max_context_tokens: 100000, max_input_tokens: 80000 }, spec))
      .toMatchObject({ context: 80000, whole: 100000, output: 80000, contextSource: "upstream", outputSource: "directory" })
    expect(modelDefaults("sample", { ...caps, max_input_tokens: 120000, max_context_tokens: 90000, max_output_tokens: 16000 }, spec))
      .toMatchObject({ context: 90000, whole: undefined, outputSource: "upstream", output: 16000 })
    expect(modelDefaults("sample", { ...caps, max_context_tokens: 512 }, spec))
      .toMatchObject({ context: 922000, whole: 1050000, contextSource: "directory" })
  })
  it("marks explicit name hints as estimates and never uses dates or parameter counts", () => {
    expect(modelDefaults("relay-128k")).toMatchObject({ context: 128000, contextSource: "estimate" })
    expect(modelDefaults("model[1M]").context).toBe(1000000)
    for (const id of ["model-72b", "sample-2026", "image-512", "128K-not-a-size", "model-1k"]) {
      expect(modelDefaults(id).context).toBeUndefined()
    }
  })
  it("uses unanimous relay limits without choosing a price or resolving ambiguous IDs", () => {
    const directory = new Map([["one", new Map([[spec.id, spec]])], ["two", new Map([[spec.id, spec]])]])
    expect(sharedLimits(directory, spec.id)).toStrictEqual({ context: spec.context, input: spec.input, output: spec.output })
    directory.get("two")!.set(spec.id, { ...spec, context: 8000 })
    expect(sharedLimits(directory, spec.id)).toBeUndefined()
    expect(sharedLimits(directory, "unknown")).toBeUndefined()
  })
  it("has a usable dated subset in offline builds", () => {
    const directory = parseDirectory(snapshot.catalog)
    expect(directory.get("openai")?.size).toBeGreaterThan(0)
    expect(directory.get("anthropic")?.size).toBeGreaterThan(0)
    expect(directory.get("google")?.size).toBeGreaterThan(0)
    expect(snapshot.date).toMatch(/^\d{4}-\d{2}-\d{2}$/)
  })
})
