import { describe, expect, it, vi } from "vitest"
import { createRevealPlugin, MAX_REVEAL_CHUNKS, REVEAL_CHUNK_SIZE } from "./proseReveal"

const prose = (value: string) => ({
  type: "root", children: [{ type: "element", tagName: "p", children: [{ type: "text", value }] }],
})

describe("bounded prose reveal", () => {
  it("bounds a long CJK paragraph while preserving the exact Unicode source", () => {
    const source = "中".repeat(REVEAL_CHUNK_SIZE * (MAX_REVEAL_CHUNKS + 10))
    const tree = prose(source)
    createRevealPlugin("budget").plugin()(tree)
    const chunks = tree.children[0].children as unknown as { children: { value: string }[] }[]
    expect(chunks).toHaveLength(MAX_REVEAL_CHUNKS + 1)
    expect(chunks.map((chunk) => chunk.children[0].value).join("")).toBe(source)
  })

  it("never splits grapheme clusters at a chunk boundary", () => {
    const source = "文".repeat(31) + "👩🏽‍💻" + "e\u0301" + "🇨🇳"
    const tree = prose(source)
    createRevealPlugin("unicode").plugin()(tree)
    const chunks = tree.children[0].children as unknown as { children: { value: string }[] }[]
    expect(chunks.map((chunk) => chunk.children[0].value)).toEqual([
      "文".repeat(31) + "👩🏽‍💻", "e\u0301🇨🇳",
    ])
  })

  it("reuses confirmed chunks and resegments the last grapheme on append", () => {
    const reveal = createRevealPlugin("tail")
    const prefix = "文".repeat(20 * REVEAL_CHUNK_SIZE - 1)
    reveal.plugin()(prose(prefix + "👩"))
    reveal.commit()
    const segment = vi.spyOn(Intl.Segmenter.prototype, "segment")
    try {
      const tree = prose(prefix + "👩🏽‍💻" + "好")
      reveal.plugin()(tree)
      const chunks = tree.children[0].children as unknown as { children: { value: string }[] }[]
      expect(chunks.at(-2)?.children[0].value).toBe("文".repeat(REVEAL_CHUNK_SIZE - 1) + "👩🏽‍💻")
      expect(chunks.at(-1)?.children[0].value).toBe("好")
      expect(segment).toHaveBeenCalledOnce()
      expect(segment.mock.calls[0][0].length).toBeLessThan(REVEAL_CHUNK_SIZE * 2)
    } finally { segment.mockRestore() }
  })

  it("preserves an unsegmented tail after spending the reveal budget and handles replacement", () => {
    const reveal = createRevealPlugin("budget-tail")
    const prefix = "文".repeat(REVEAL_CHUNK_SIZE * MAX_REVEAL_CHUNKS)
    reveal.plugin()(prose(prefix + "e"))
    reveal.commit()
    const segment = vi.spyOn(Intl.Segmenter.prototype, "segment")
    try {
      const tree = prose(prefix + "e\u0301🇨🇳")
      reveal.plugin()(tree)
      expect(segment).not.toHaveBeenCalled()
      const last = tree.children[0].children.at(-1)
      expect(last).toMatchObject({ properties: { "data-assistant-reveal-tail": "true" }, children: [{ value: "e\u0301🇨🇳" }] })
      const replacement = prose("x".repeat(32) + "🇨🇳")
      reveal.plugin()(replacement)
      expect(segment).toHaveBeenCalledOnce()
      expect(replacement.children[0].children.at(-1)).toMatchObject({ children: [{ value: "🇨🇳" }] })
    } finally { segment.mockRestore() }
  })

  it("keeps the commit boundary stable across repeated render passes", () => {
    const reveal = createRevealPlugin("commit")
    const initial = prose("中".repeat(32))
    reveal.plugin()(initial)
    reveal.commit()
    const first = prose("中".repeat(32) + "追加")
    const repeated = prose("中".repeat(32) + "追加")
    reveal.plugin()(first)
    reveal.plugin()(repeated)
    expect(repeated).toEqual(first)
    reveal.commit()
    const revised = prose("A replacement of the old text")
    reveal.plugin()(revised)
    expect(JSON.stringify(revised)).not.toContain('data-assistant-reveal":"true')
    expect(createRevealPlugin("other").plugin.name).not.toBe(reveal.plugin.name)
  })

  it("renders plain text when native grapheme segmentation is unavailable", () => {
    vi.stubGlobal("Intl", { ...Intl, Segmenter: undefined })
    const tree = prose("正文👩🏽‍💻")
    const before = structuredClone(tree)
    createRevealPlugin("fallback").plugin()(tree)
    expect(tree).toEqual(before)
  })
})
