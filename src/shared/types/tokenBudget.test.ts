import { describe, expect, it } from "vitest"
import type { TokenBudgetUsage } from "@services/chat/AgentService"
import { getPrefixCachePercentage, getUsagePercentage, mapTokenBudgetUsage } from "./tokenBudget"

describe("provider prefix-cache usage", () => {
  it("maps the exact provider split and calculates the disjoint hit rate", () => {
    const usage = mapTokenBudgetUsage({
      system_tokens: 100,
      summary_tokens: 0,
      window_tokens: 900,
      total_tokens: 1_000,
      budget_limit: 100_000,
      truncation_occurred: false,
      segments_removed: 0,
      cache_read_input_tokens: 7_500,
      provider_prompt_usage: {
        input_tokens: 2_000,
        cache_creation_input_tokens: 500,
        cache_read_input_tokens: 7_500,
        retained_from_previous_call: true,
      },
    })

    expect(usage?.prefixCache).toEqual({
      inputTokens: 2_000,
      cacheCreationInputTokens: 500,
      cacheReadInputTokens: 7_500,
      retainedFromPreviousRound: true,
    })
    expect(getPrefixCachePercentage(usage!.prefixCache!)).toBe(75)
  })
})

describe("effective context pressure", () => {
  const legacyUsage: TokenBudgetUsage = {
    system_tokens: 100,
    summary_tokens: 0,
    window_tokens: 900,
    total_tokens: 1_000,
    max_context_tokens: 100_000,
    budget_limit: 96_000,
    truncation_occurred: false,
    segments_removed: 0,
  }
  const pressure = {
    estimated_input_tokens: 99_840,
    window_tokens: 96_000,
    usage_percent: 104,
    trigger_tokens: 76_800,
  }

  it("uses a complete snapshot even when it estimates more than one window", () => {
    const usage = mapTokenBudgetUsage({ ...legacyUsage, context_pressure: pressure })!
    expect(usage.contextPressure?.estimatedInputTokens).toBe(99_840)
    expect(getUsagePercentage(usage)).toBe(104)
  })

  it.each([
    { window_tokens: 96_000, usage_percent: 80 },
    { ...pressure, estimated_input_tokens: null },
    { ...pressure, trigger_tokens: -1 },
    { ...pressure, window_tokens: { toString: null } },
    { ...pressure, trigger_tokens: { toString: null } },
  ])("uses legacy utilization when the pressure snapshot is invalid", (invalid) => {
    const payload = { ...legacyUsage, context_pressure: invalid } as unknown as TokenBudgetUsage
    const usage = mapTokenBudgetUsage(payload)!
    expect(usage.contextPressure).toBeUndefined()
    expect(getUsagePercentage(usage)).toBe(1)
  })
})
