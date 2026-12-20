import type { TaskItemStatus } from "@services/chat/AgentService"
import { readComparison, type Comparison } from "./comparison"

export const taskStates = ["completed", "in_progress", "blocked", "pending"] as const satisfies readonly TaskItemStatus[]

export type TaskBlock =
  | { type: "metric"; field: TaskItemStatus | "total" }
  | { type: "progress" | "breakdown" | "tasks" }
  | { type: "row" | "stack"; children: TaskBlock[] }

export type AnswerLayout =
  | { version: 1; data: Comparison }
  | { version: 2; blocks: TaskBlock[] }

function record(input: unknown): input is Record<string, unknown> {
  return !!input && typeof input === "object" && !Array.isArray(input)
}

/** Only describe presentation. The host owns the session, labels, values and actions. */
function readBlocks(input: unknown): TaskBlock[] | null {
  let remaining = 16
  let lists = 0
  function children(nodes: unknown, depth: number): TaskBlock[] | null {
    if (depth > 3 || !Array.isArray(nodes) || !nodes.length || nodes.length > remaining) return null
    const result: TaskBlock[] = []
    for (const node of nodes) {
      if (!record(node) || --remaining < 0) return null
      const { type, field } = node
      const size = Object.keys(node).length
      if (type === "row" || type === "stack") {
        const nested = children(node.children, depth + 1)
        if (size !== 2 || !nested || (type === "row" && nested.length > 4)) return null
        result.push({ type, children: nested })
      } else if (type === "metric") {
        if (size !== 2 || (field !== "total" && field !== "completed" && field !== "pending" &&
          field !== "in_progress" && field !== "blocked")) return null
        result.push({ type, field })
      } else if (type === "progress" || type === "breakdown" || type === "tasks") {
        if (size !== 1 || (type === "tasks" && ++lists > 1)) return null
        result.push({ type })
      } else return null
    }
    return result
  }
  return children(input, 1)
}

export function parseAnswerLayout(source: string): AnswerLayout | null {
  if (source.length > 32_768) return null
  let input: unknown
  try {
    input = JSON.parse(source)
  } catch {
    return null
  }
  if (!record(input)) return null
  if (input.version === 1) {
    const data = readComparison(input)
    return data ? { version: 1, data } : null
  }
  if (input.version !== 2 || input.source !== "session.tasks" || Object.keys(input).length !== 3) return null
  const blocks = readBlocks(input.blocks)
  return blocks ? { version: 2, blocks } : null
}
