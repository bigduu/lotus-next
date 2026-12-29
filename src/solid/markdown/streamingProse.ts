import type { RootContent } from "hast"

// Retain a small live tail so that incomplete inline syntax, lists and the
// streaming caret are always rendered together. Only advance between blocks.
const MIN_TAIL = 160
const RESLICE_AT = 640

export function createStreamingProse() {
  let previous = ""
  let offset = 0
  let prefix: RootContent[] = []

  return (source: string, streaming: boolean, render: (text: string) => RootContent[]) => {
    // Document-wide references, HTML, fences and math need the full source.
    // Replacements and final messages must never inherit a streamed tree.
    const incremental = streaming && source.length >= RESLICE_AT &&
      !source.includes("[") && !/[<\r$\\]|```|~~~/u.test(source)
    if (!incremental || !source.startsWith(previous)) {
      offset = 0
      prefix = []
    }
    previous = incremental ? source : ""
    const tail = source.slice(offset)
    const changed = render(tail)
    const nodes = offset ? prefix.concat(changed) : changed
    if (!incremental || tail.length < RESLICE_AT) return nodes

    // A top-level paragraph after a blank line has already ended any list
    // or quotation. Keep that paragraph live as the start of the next parse.
    for (let i = changed.length - 1; i > 0; i--) {
      const block = changed[i]
      if (block.type !== "element" || block.tagName !== "p") continue
      const start = block.position?.start.offset
      if (!start || start > tail.length - MIN_TAIL || tail.slice(start - 2, start) !== "\n\n") continue
      if (!/^(?:\*\*)?[\p{L}\p{N}]/u.test(tail.slice(start))) continue
      prefix = nodes.slice(0, prefix.length + i)
      offset += start
      break
    }
    return nodes
  }
}
