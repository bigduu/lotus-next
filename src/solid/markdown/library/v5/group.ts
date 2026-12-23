import type { RootContent } from "hast"
import { attribute, contentText } from "../../markdownTree"
import { maxLength, maxRegions } from "./types"

export type Group = {
  messageId: string
  sessionId?: string | null
  streaming: boolean
  lines: number[]
  sources: string[]
  identity: object
}

// Inspect the original lines: streaming Markdown repair must never complete a program.
// Only top-level fences with the exact language and no metadata are eligible.
export function collect(nodes: RootContent[], raw: string, messageId: string, sessionId: string | null | undefined,
  streaming: boolean, previous?: Group): Group | undefined {
  const sources: string[] = []
  const lines: number[] = []
  let original: string[] | undefined
  for (const node of nodes) {
    if (node.type !== "element" || node.tagName !== "pre" || !node.position) continue
    const code = node.children[0]
    if (code?.type !== "element" || attribute(code, "className") !== "language-lotus-jsx") continue
    const { start, end } = node.position
    original ??= raw.split(/\r?\n/)
    const open = /^(`{3,}|~{3,})lotus-jsx[ \t]*$/.exec(original[start.line - 1])?.[1]
    const close = original[end.line - 1]?.trimEnd()
    if (!open || !close || !close.startsWith(open) || ![...close].every(ch => ch === open[0])) continue
    const source = original.slice(start.line, end.line - 1).join("\n")
    if (!source.trim() || source.length > maxLength || source !== contentText(code).replace(/\r?\n$/, "").replace(/\r\n/g,"\n")) continue
    sources.push(source)
    lines.push(start.line)
    if (sources.length === maxRegions) break
  }
  if (!sources.length) return
  const append = previous && previous.messageId === messageId && previous.sessionId === sessionId &&
    previous.sources.every((s,i) => s === sources[i] && previous.lines[i] === lines[i])
  if (append && previous.streaming === streaming && sources.length === previous.sources.length) return previous
  return { messageId, sessionId, sources, lines, streaming, identity: append ? previous.identity : {} }
}
