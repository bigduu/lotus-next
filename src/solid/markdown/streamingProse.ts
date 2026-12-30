import type { Element, RootContent } from "hast"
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
  table?: { header: string; restore: (block: RootContent) => boolean }
}

function bodyOf(table: Element) {
  return table.children.find((node): node is Element => node.type === "element" && node.tagName === "tbody")
}

function hasText(node: RootContent): boolean {
  return node.type === "text" ? !!node.value.trim() : node.type === "element" && node.children.some(hasText)
}

// A GFM table can itself be a long stream. Repeat the real header and
// alignment row so the parser still owns cell counts, escaping and links.
// Reuse only rows before a confirmed body row, keeping the live row intact.
function tablePrefix(source: string, table: Element) {
  const body = bodyOf(table)
  const start = table.position?.start
  const bodyStart = body?.position?.start
  if (!body || start?.offset === undefined || bodyStart?.offset === undefined ||
    bodyStart.line !== start.line + 2 || bodyStart.column !== 1) return
  const header = source.slice(start.offset, bodyStart.offset)
  for (let i = body.children.length - 1; i > 0; i--) {
    const row = body.children[i]
    if (row.type !== "element" || row.tagName !== "tr" || !row.position) continue
    const { offset, line, column } = row.position.start
    if (offset === undefined || column !== 1 || offset > source.length - MIN_TAIL) continue
    if (offset - bodyStart.offset < RESLICE_AT - MIN_TAIL) return
    const saved = body.children.slice(0, i)
    return {
      offset, lines: line - 3,
      table: {
        header,
        restore(block: RootContent) {
          if (block?.type !== "element" || block.tagName !== "table" || !block.position) return false
          const next = bodyOf(block)
          if (!next?.position || next.position.start.offset !== offset) return false
          const first = next.children.findIndex(child => child.type === "element" && child.tagName === "tr")
          if (first < 0) return false
          next.children = saved.concat(next.children.slice(first))
          next.position.start = bodyStart
          block.children = table.children.map(child => child === body ? next : child)
          block.position.start = start
          return true
        },
      },
    }
  }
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
    const header = prefix?.table?.header ?? ""
    const changed = render(header + tail)
    if (prefix) {
      for (const node of changed) rebase(node, prefix.offset - header.length, prefix.lines)
      if (prefix.table && !prefix.table.restore(changed[0])) {
        prefix = undefined
        return render(source)
      }
    }
    const nodes = prefix ? prefix.nodes.concat(changed) : changed
    if (tail.length < RESLICE_AT) return nodes

    // Only a real top-level block after a blank line may start the next
    // parse. Blank lines inside lists, fenced code and blockquotes do not
    // qualify. Retain the start of the block in the validity check too.
    // An image-only tail leaves the streaming caret on earlier prose.
    // Keep that last non-empty text in the live render as well.
    let liveText = false
    for (let i = changed.length - 1; i >= 0; i--) {
      const block = changed[i]
      liveText ||= hasText(block)
      if (!liveText) continue
      if (block.type !== "element" || !block.position || !BOUNDARIES.has(block.tagName)) continue
      const { offset, line } = block.position.start
      if (offset === undefined || offset > source.length - MIN_TAIL) continue
      if (offset && source.slice(offset - 2, offset) !== "\n\n") continue
      const rows = block.tagName === "table" ? tablePrefix(source, block) : undefined
      if (!i && !rows) continue
      const boundary = rows ?? { offset, lines: line - 1 }
      prefix = {
        nodes: nodes.slice(0, nodes.length - changed.length + i),
        ...boundary,
        throughBoundary: source.slice(0, boundary.offset + MIN_TAIL),
      }
      break
    }
    return nodes
  }
}
