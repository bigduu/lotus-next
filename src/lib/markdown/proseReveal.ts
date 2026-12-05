export const REVEAL_CHUNK_SIZE = 32
export const MAX_REVEAL_CHUNKS = 256

type HastNode = {
  type: string
  value?: string
  tagName?: string
  properties?: Record<string, unknown>
  children?: HastNode[]
}

const SKIP_TAGS = new Set([
  "a", "code", "pre", "svg", "math", "annotation", "table", "button",
  "input", "textarea", "select", "kbd", "samp", "sup",
])
type LeafCuts = { value: string; ends: number[] }

// A cut is recorded only after seeing the following grapheme. The last
// grapheme can still absorb a combining mark or another emoji on append.
function chunkEnds(value: string, limit: number, segmenter: Intl.Segmenter, previous?: LeafCuts): number[] {
  if (!limit || value.length <= REVEAL_CHUNK_SIZE) return []
  const known = previous && value.startsWith(previous.value) ? previous.ends : []
  if (known.length >= limit) return known.length === limit ? known : known.slice(0, limit)
  const from = known.at(-1) ?? 0
  if (value.length - from <= REVEAL_CHUNK_SIZE) return known

  const ends = known.slice()
  let graphemes = 0
  for (const { index } of segmenter.segment(value.slice(from))) {
    if (graphemes === REVEAL_CHUNK_SIZE) {
      ends.push(from + index)
      if (ends.length === limit) break
      graphemes = 0
    }
    graphemes += 1
  }
  return ends
}

/** Only the existing sanitized HAST is decorated; Markdown parsing stays upstream. */
export function createRevealPlugin(name: string) {
  let committedText: string | null = null
  let pendingText = ""
  let previousCuts: (LeafCuts | undefined)[] = []
  const segmenter = typeof Intl.Segmenter === "function"
    ? new Intl.Segmenter(undefined, { granularity: "grapheme" }) : null

  const rehypeReveal = () => (tree: HastNode) => {
    type Leaf = { node: HastNode; parent: HastNode; index: number; start: number; safe: boolean }
    const leaves: Leaf[] = []
    let text = ""
    const visit = (parent: HastNode, skipped = false) => {
      const properties = parent.properties
      const skip = skipped || SKIP_TAGS.has(parent.tagName ?? "") ||
        properties?.ariaHidden === true || properties?.ariaHidden === "true" ||
        properties?.["aria-hidden"] === true || properties?.["aria-hidden"] === "true"
      parent.children?.forEach((node, index) => {
        if (node.type === "text") {
          leaves.push({ node, parent, index, start: text.length, safe: !skip })
          text += node.value ?? ""
        } else visit(node, skip)
      })
    }
    visit(tree)
    pendingText = text
    if (!segmenter) return

    // Grammar repairs/replacements may reparent old text. Fail closed on a
    // non-prefix revision; positional React keys alone cannot prevent replay.
    const prefix = committedText?.length ?? 0
    const canReveal = committedText !== null && text.startsWith(committedText)
    const finalLeaf = leaves.findLast((leaf) => leaf.node.value?.trim())
    let budget = MAX_REVEAL_CHUNKS
    const nextCuts: (LeafCuts | undefined)[] = []
    const replacements = leaves.map((leaf, index) => {
      const value = leaf.node.value
      if (!leaf.safe || !value?.trim()) return null
      const ends = chunkEnds(value, budget, segmenter, previousCuts[index])
      if (ends.length) nextCuts[index] = { value, ends }

      let start = 0
      return [...ends, value.length].map((end): HastNode => {
        const reveal = budget > 0 && canReveal && leaf.start + start >= prefix
        const chunk = value.slice(start, end)
        start = end
        budget = Math.max(0, budget - 1)
        return {
          type: "element", tagName: "span",
          properties: {
            "data-assistant-reveal-chunk": "true",
            "data-assistant-reveal": reveal ? "true" : undefined,
            "data-assistant-reveal-tail": leaf === finalLeaf && end === value.length ? "true" : undefined,
          },
          children: [{ type: "text", value: chunk }],
        }
      })
    })
    previousCuts = nextCuts
    // Reverse order keeps each original sibling index valid.
    for (let index = leaves.length - 1; index >= 0; index -= 1) {
      const replacement = replacements[index]
      const leaf = leaves[index]
      if (replacement) leaf.parent.children!.splice(leaf.index, 1, ...replacement)
    }
  }
  // Streamdown's processor cache uses plugin names, not function identity.
  Object.defineProperty(rehypeReveal, "name", { value: `assistantReveal${name}` })
  return { plugin: rehypeReveal, commit: () => { committedText = pendingText } }
}

