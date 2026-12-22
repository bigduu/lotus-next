import { describe, expect, it } from "vitest"
import { illustrateLiterals, readRules, sameRules, sampleLimit, type MaskRule } from "./rules"

const literal = (pattern: string): MaskRule => ({ pattern, match_type: "exact", enabled: true })

describe("Host masking rules", () => {
  it("keeps order, literal whitespace and disabled entries when comparing a whole-list write", () => {
    const rules = [literal("  demo  "), { ...literal("second"), enabled: false }]
    const saved = readRules({ entries: rules })
    expect(sameRules(saved, rules)).toBe(true)
    expect(sameRules(saved, [...rules].reverse())).toBe(false)
    expect(sameRules(saved, [literal("demo"), rules[1]!])).toBe(false)
    expect(sameRules(saved, [rules[0]!, literal("second")])).toBe(false)
    expect(sameRules(saved, [rules[0]!])).toBe(false)
  })

  it.each([null, {}, { entries: null }, { entries: [null] },
    { entries: [{ pattern: "x", enabled: "false", match_type: "exact" }] },
    { entries: [{ ...literal("x"), match_type: "prefix" }] },
    { entries: [{ ...literal("x"), action: "block" }] },
  ])("refuses to replace unsupported rules without echoing their contents", (data) => {
    expect(() => readRules(data)).toThrow(/^(Missing masking rules|Unsupported masking rule)$/)
  })

  it("does not claim a partial result when any enabled regex needs the Host", () => {
    const regex: MaskRule = { ...literal("\\p{Han}+"), match_type: "regex" }
    const sample = "青熊示例 and demo"
    expect(illustrateLiterals([literal("demo"), regex], sample)).toBe("mask_regex_unchecked")
    expect(illustrateLiterals([literal("demo"), { ...regex, enabled: false }], sample)).toEqual(["青熊示例 and ", ""])
  })

  it("distinguishes an unchecked sample, no match and literal replacements", () => {
    expect(illustrateLiterals([], "Demo")).toBe("mask_no_rules")
    expect(illustrateLiterals([literal("demo")], "Demo")).toBe("mask_no_literal_matches")
    expect(illustrateLiterals([literal("a.b")], "a.b/a-b/a.b")).toEqual(["", "/a-b/", ""])
    expect(illustrateLiterals([literal(" 青 ")], "青 青 青")).toEqual(["青", "青"])
    expect(illustrateLiterals([literal("")], "Demo")).toBe("mask_illustration_unavailable")
  })

  it("bounds expansion from later rules matching replacements", () => {
    const expand = [literal("x"), literal("M")]
    expect(illustrateLiterals(expand, "x".repeat(sampleLimit))).toBe("mask_illustration_unavailable")
    expect(illustrateLiterals(expand, "[MASKED]")).toBe("mask_illustration_unavailable")
  })
})
