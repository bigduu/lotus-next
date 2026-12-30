import type { RootContent } from "hast"
import type { Point } from "unist"

// The parser works on a suffix, but an interactive fence must still identify
// its original line in the full message. Points may be shared by parent and
// child nodes, so replace positions instead of mutating the parser's points.
function shift(point: Point, offset: number, lines: number): Point {
  return { ...point, line: point.line + lines, offset: point.offset === undefined ? undefined : point.offset + offset }
}

function rebase(node: RootContent, offset: number, lines: number) {
  if (node.position) {
    const { start, end } = node.position
    node.position = { start: shift(start, offset, lines), end: shift(end, offset, lines) }
  }
  if (node.type === "element") {
    for (const child of node.children) rebase(child, offset, lines)
  }
}

const MIN_TAIL = 160
const RESLICE_AT = 640
const BOUNDARIES = new Set(["p", "table", "pre", "h1", "h2", "h3", "h4", "h5", "h6"])

type Prefix = {
  nodes: RootContent[]
  offset: number
  lines: number
  throughBoundary: string
}

export function createStreamingProse() {
  let prefix: Prefix | undefined

  return (source: string, streaming: boolean, render: (text: string) => RootContent[]) => {
    // Input is already repaired. A link or footnote definition, even one
    // arriving in a later fragment, can change references in earlier blocks.
    if (!streaming || source.length < RESLICE_AT || source.includes("]:")) {
      prefix = undefined
      return render(source)
    }
    if (prefix && !source.startsWith(prefix.throughBoundary)) prefix = undefined
    const tail = source.slice(prefix?.offset ?? 0)
    const changed = render(tail)
    if (prefix) {
      for (const node of changed) rebase(node, prefix.offset, prefix.lines)
    }
    const nodes = prefix ? prefix.nodes.concat(changed) : changed
    if (tail.length < RESLICE_AT) return nodes

    // Only a real top-level block after a blank line may start the next
    // parse. Blank lines inside lists, fenced code and blockquotes do not
    // qualify. Retain the start of the block in the validity check too.
    for (let i = changed.length - 1; i > 0; i--) {
      const block = changed[i]
      if (block.type !== "element" || !block.position || !BOUNDARIES.has(block.tagName)) continue
      const { offset, line } = block.position.start
      if (!offset || offset > source.length - MIN_TAIL || source.slice(offset - 2, offset) !== "\n\n") continue
      prefix = {
        nodes: nodes.slice(0, nodes.length - changed.length + i),
        offset,
        lines: line - 1,
        throughBoundary: source.slice(0, offset + MIN_TAIL),
      }
      break
    }
    return nodes
  }
}
