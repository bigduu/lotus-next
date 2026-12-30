import { describe, expect, it } from "vitest"
import { createRevealPlugin } from "@/lib/markdown/proseReveal"
import { parseAssistantMarkdown, parsePreparedMarkdown, prepareMarkdown } from "./markdownTree"
import { createStreamingProse } from "./streamingProse"

const report = "**阶段报告** 已整理，下一步核查输入与输出。\n\n- 记录已复核，状态正常。\n- 详见 `summary` 清单。\n\n"
const table = "**阶段报告** 已整理。\n\n|项目|状态|说明|\n|---|---|---|\n" +
  "|任务|完成|测试数据，正在核对所有样本。|\n".repeat(8) + "\n"
const parse = (text: string) => parseAssistantMarkdown(text, true).children
const semantic = (value: unknown) => JSON.stringify(value, (key, node) => key === "position" ? undefined : node)

describe("streaming prose", () => {
  it("reuses completed nodes and keeps parsing bounded across multiple tail advances", () => {
    const stream = createStreamingProse()
    let text = "实测记录开始。\n\n" + report.repeat(140)
    const first = stream(text, true, parse)
    const work: number[] = []
    const append = (part: string) => {
      text += part
      return stream(text, true, source => {
        work.push(source.length)
        return parse(source)
      })
    }
    for (let i = 0; i < 24; i++) expect(append(report)[0]).toBe(first[0])
    for (const fragment of ["**阶", "段报告**", " 已核实。\n\n", "- 核对", "完成。"]) {
      const current = append(fragment)
      expect(semantic(current)).toBe(semantic(parse(text)))
    }
    expect(Math.max(...work)).toBeLessThan(800)
  })

  it("discards previous blocks on a replacement and renders the entire final document", () => {
    const stream = createStreamingProse()
    const original = report.repeat(20)
    const replacement = "更正首段。\n\n" + original
    stream(original, true, parse)
    expect(stream(replacement, true, parse)).toEqual(parse(replacement))
    const final = stream(replacement, false, source => parseAssistantMarkdown(source, false).children)
    expect(final).toEqual(parseAssistantMarkdown(replacement, false).children)
  })

  it("reuses linked tables and completed fences and keeps subsequent source coordinates absolute", () => {
    const stream = createStreamingProse()
    let text = "[进度](https://example.test)\n\n```ts\nconst xs = [1]\n```\n\n" + table.repeat(9)
    const first = stream(text, true, parse)
    const work: number[] = []
    for (const fragment of [table, table, table, "\n```lotus-jsx\nreturn 1", "\n```\n\n", "下一步。"]) {
      text += fragment
      const rendered = stream(text, true, tail => {
        work.push(tail.length)
        return parse(tail)
      })
      expect(rendered[0]).toBe(first[0])
      expect(rendered).toEqual(parse(text))
    }
    expect(Math.max(...work)).toBeLessThan(1_000)
  })

  it("repairs the whole answer before slicing and sanitizes both cached and live links", () => {
    const stream = createStreamingProse()
    let text = "- >5 items\n\n[unsafe](javascript:alert)\n\n" + table.repeat(4)
    const read = () => stream(prepareMarkdown(text, true), true, tail => parsePreparedMarkdown(tail, true).children)
    const first = read()
    for (const fragment of ["$x$ [打开](https://exa", "mple.test)\n\n[unsafe](javascript:alert)\n\n",
      "```lotus-ui\n{}", "\n```\n\n"]) {
      text += fragment
      const current = read()
      expect(current[0]).toBe(first[0])
      expect(current).toEqual(parse(text))
      expect(JSON.stringify(current)).not.toContain("javascript:")
    }
  })

  it("resolves a late reference or footnote against the entire answer", () => {
    const initial = "See [report] and [^note].\n\n" + report.repeat(20)
    const stream = createStreamingProse()
    stream(initial, true, parse)
    for (const suffix of ["[report]: https://example.test", "[^note]: details"]) {
      expect(stream(initial + suffix, true, parse)).toEqual(parse(initial + suffix))
    }
  })

  it("keeps the previous caret live when an image is the only trailing block", () => {
    const stream = createStreamingProse()
    const reveal = createRevealPlugin("image")
    const read = (text: string) => {
      const nodes = stream(prepareMarkdown(text, true), true, tail => {
        const tree = parsePreparedMarkdown(tail, true)
        reveal.plugin()(tree)
        return tree.children
      })
      reveal.commit()
      return JSON.stringify(nodes).match(/"data-assistant-reveal-tail":"true"/g)
    }
    const text = "上文。\n\n![插图](https://example.test/" + "a".repeat(700) + ".jpg)"
    expect(read(text)).toHaveLength(1)
    expect(read(text + "\n\n下文。")).toHaveLength(1)
  })

  it("keeps completed rows of a single growing table and reparses its unfinished row", () => {
    const stream = createStreamingProse()
    const row = "|[项目](https://example.test)|含 `a\\|b` 的说明|\n"
    let text = "进度\n\n|项目|状态|\n|:---|---:|\n" + row.repeat(45)
    stream(text, true, parse)
    for (const fragment of ["|未完成|", "补全|\n", row.repeat(9), "\n后文\n\n```js\nstart()\n```"]) {
      text += fragment
      const current = stream(text, true, tail => {
        expect(tail.length).toBeLessThan(1_000)
        return parse(tail)
      })
      expect(current).toEqual(parse(text))
    }
  })

  it("leaves references, open fences and list continuations with the full parser", () => {
    const text = report.repeat(24)
    const stream = createStreamingProse()
    stream(text, true, parse)
    const linked = text + "See [source].\n\n[source]: https://example.org/report"
    expect(stream(linked, true, parse)).toEqual(parse(linked))
    for (const block of ["```md\n" + text, "- 写入记录\n\n" + "  继续。\n\n".repeat(120)]) {
      stream(block, true, parse)
      expect(stream(block + "  完成", true, parse)).toEqual(parse(block + "  完成"))
    }
  })
})
