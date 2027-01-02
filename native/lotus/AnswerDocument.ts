import { parseMarkdown } from "../lotus-kit"
import { parseAnswerLayout, type AnswerLayout, type TaskBlock } from "../../src/solid/markdown/answerLayout"
import type { View as JsxView } from "../../src/solid/markdown/library/v5/model"
import type { ComposedBlock } from "../../src/solid/markdown/library/v4/model"
import { maxRegions } from "../../src/solid/markdown/library/v5/types"
import { nativeJsx, nativeRange } from "./NativeJsx"

const marker = "lotus-native-fence-line-"
const fence = /^(\x60{3,}|~{3,})(lotus-jsx|lotus-ui)[ \t]*$/
type Region = AnswerLayout | { version: 5; index: number } | null

// Evidence from tools and approvals needs an exact reply association. The
// Native transcript doesn't provide that proof. Never manufacture an equivalent
// from adjacent tool rows or accept an HTML preview in its place.
function supported(nodes: ComposedBlock[]): boolean {
  return nodes.every(node => {
    if ("children" in node) return supported(node.children)
    if ("source" in node && !["session.tasks", "answer.data", "answer.patch"].includes(node.source)) return false
    if ("rows" in node && !node.rows.every(row => row.every(value => !/[\p{Bidi_Control}]/u.test(String(value))))) return false
    if (node.type === "slider" && !nativeRange(node.min, node.max, node.step)) return false
    return true
  })
}

// Budget the visible native work after expansion, not just JSON/JSX nodes.
// A single table node can produce dozens of labels or a long form of inputs.
export const pageSize = 6
function fits(regions: Map<string, Region>, trees: JsxView[]) {
  let remaining = 256, charts = 6
  function consume(node: ComposedBlock | TaskBlock | JsxView) {
    remaining--
    if ("data" in node && node.data) consume(node.data)
    if ("children" in node) node.children.forEach(consume)
    if ("options" in node && node.options) remaining -= node.options.length
    if ("rows" in node) remaining -= Math.min(pageSize, node.rows.length) * (node.columns.length + 1)
    if ("fields" in node) remaining -= 2 * node.fields.length
    if (node.type === "tasks" || node.type === "kanban" || node.type === "dag") remaining -= 5 + 3 * pageSize
    if (node.type === "breakdown") remaining -= 4
    if ("points" in node) {
      if (node.type === "chart") charts--
      else remaining -= 2 * node.points.length
    }
    if ("patch" in node) remaining -= Math.ceil(node.patch.split("\n").length / 4)
  }
  for (const entry of regions.values()) {
    if (entry?.version === 1) remaining -= Math.min(pageSize, entry.data.rows.length) * (entry.data.columns.length + 1)
    else if (entry && "blocks" in entry) entry.blocks.forEach(consume)
  }
  trees.forEach(consume)
  return remaining >= 0 && charts >= 0
}

function layout(raw: string) {
  const answer = parseAnswerLayout(raw)
  if (!answer) return null
  if (answer.version === 1) {
    const { title, columns, rows } = answer.data
    if ([title, ...columns, ...rows.flat()].some(value => /\p{Bidi_Control}/u.test(String(value)))) return null
  }
  if ((answer.version === 3 || answer.version === 4) && !supported(answer.blocks)) return null
  return answer
}

/** Only opt in after the assistant text has settled. TextView omits source
 * positions, so mark just the exact opening lines in a second parse. Neither
 * metadata, nesting nor an automatically repaired closing fence can opt in.
 * The first document stays intact for links, images, code copy and footnotes. */
export function answerDocument(content: string, images: boolean) {
  if (content.length > 96 * 1024 || !content.includes("lotus-") || content.includes(marker)) return
  const lines = content.split(/\r?\n/)
  const candidates = lines.map(line => fence.exec(line))
  if (!candidates.some(Boolean)) return
  try {
    const document = parseMarkdown(content, images)
    const marked = parseMarkdown(lines.map((line, i) => candidates[i] ? line + " " + marker + i : line).join("\n"), images)
    const regions = new Map<string, Region>(), sources: string[] = []
    for (const [i, block] of document.blocks.entries()) {
      const hint = marked.blocks[i]
      if (block.type !== "codeBlock" || block.meta || hint?.type !== "codeBlock" || !hint.meta?.startsWith(marker)) continue
      const start = Number(hint.meta.slice(marker.length))
      const opening = candidates[start]
      if (!opening || block.language !== opening[2] || hint.code !== block.code || !block.code.trim()) continue
      const end = start + 1 + block.code.split("\n").length
      const close = lines[end]?.trimEnd()
      if (!close?.startsWith(opening[1]) || ![...close].every(ch => ch === opening[1][0]) ||
          block.code !== lines.slice(start + 1, end).join("\n")) continue
      if (regions.size === maxRegions) return
      const id = "region-" + i
      document.blocks[i] = { ...block, id }
      regions.set(id, block.language === "lotus-ui" ? layout(block.code) : { version: 5, index: sources.push(block.code) - 1 })
    }
    if (!regions.size) return
    const jsx = sources.length ? nativeJsx(sources) : undefined
    if (fits(regions, jsx?.initial ?? [])) return { document, regions, jsx }
  } catch { return }
}
