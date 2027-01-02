import type { TaskItemStatus } from "../../../services/chat/taskStatus"
import { readDataBlock, type DataBlock } from "./data/model"

export const taskStates = ["completed", "in_progress", "blocked", "pending"] as const satisfies readonly TaskItemStatus[]
export type TaskLeaf =
  | { type: "metric"; field: TaskItemStatus | "total" }
  | { type: "progress" | "breakdown" | "tasks" }

export type ReviewBlock =
  | { type: "diff"; source: "turn.fileChanges" | "turn.gitDiff"; mode?: "split" | "unified" }
  | { type: "fileTree"; source: "turn.fileChanges" }
  | { type: "gallery"; source: "turn.images" }
  | { type: "preview"; source: "answer.html"; html: string }

export type ActivityBlock =
  | { type: "testReport"; source: "turn.testResults" }
  | { type: "terminal"; source: "turn.commands" | "session.commands" }
  | { type: "timeline"; source: "turn.events" }
  | { type: "dashboard"; source: "turn.usage" }

export type LibraryLeaf =
  | ReviewBlock | ActivityBlock | DataBlock
  | { type: "diff"; source: "answer.patch"; patch: string; mode?: "split" | "unified" }
  | { type: "approval"; source: "session.approval" }
  | ((TaskLeaf | { type: "kanban" } | { type: "dag" }) & { source: "session.tasks" })

export type LayoutNode<T> = T | { type: "row" | "stack"; children: LayoutNode<T>[] }
export type LibraryBlock = LayoutNode<LibraryLeaf>
type Input = Record<string, unknown>

export function record(input: unknown): input is Input {
  return !!input && typeof input === "object" && !Array.isArray(input)
}

/** v2 and v3 share one budget across all descendants. Reject the whole fence on error. */
export function readBlocks<T>(input: unknown, read: (node: Input) => T | null): LayoutNode<T>[] | null {
  let remaining = 16
  const singletons = new Set<string>()
  function children(nodes: unknown, depth: number): LayoutNode<T>[] | null {
    if (depth > 3 || !Array.isArray(nodes) || !nodes.length || nodes.length > remaining) return null
    const result: LayoutNode<T>[] = []
    for (const node of nodes) {
      if (!record(node) || --remaining < 0) return null
      const { type } = node
      if (type === "row" || type === "stack") {
        const nested = children(node.children, depth + 1)
        if (Object.keys(node).length !== 2 || !nested || (type === "row" && nested.length > 4)) return null
        result.push({ type, children: nested })
      } else {
        const leaf = read(node)
        if (!leaf) return null
        if (type === "tasks" || type === "kanban" || type === "dag" || type === "approval") {
          if (singletons.has(type)) return null
          singletons.add(type)
        }
        result.push(leaf)
      }
    }
    return result
  }
  return children(input, 1)
}

export function readTask(node: Input): TaskLeaf | null {
  const { type, field } = node
  const size = Object.keys(node).length
  if (type === "metric" && size === 2 && (field === "total" || taskStates.some(state => field === state))) {
    return { type, field: field as TaskItemStatus | "total" }
  }
  return size === 1 && (type === "progress" || type === "breakdown" || type === "tasks") ? { type } : null
}

const bindings = [
  { type: "kanban", source: "session.tasks" }, { type: "dag", source: "session.tasks" },
  { type: "approval", source: "session.approval" }, { type: "terminal", source: "session.commands" },
  { type: "fileTree", source: "turn.fileChanges" }, { type: "gallery", source: "turn.images" },
  { type: "testReport", source: "turn.testResults" }, { type: "terminal", source: "turn.commands" },
  { type: "timeline", source: "turn.events" }, { type: "dashboard", source: "turn.usage" },
] as const satisfies readonly LibraryLeaf[]

/** A live source accepts presentation options only. No URLs, task IDs, paths or callbacks. */
export function readLibraryLeaf(node: Input): LibraryLeaf | null {
  const { type, source, mode, html, patch } = node
  const size = Object.keys(node).length
  if (source === "answer.data") return readDataBlock(node)
  if (type === "preview" && source === "answer.html" && size === 3 &&
      typeof html === "string" && html.trim() && html.length <= 16000) return { type, source, html }
  if (type === "diff") {
    if (mode !== undefined && mode !== "unified" && mode !== "split") return null
    const fields = mode === undefined ? 2 : 3
    if (source === "answer.patch" && size === fields + 1 && typeof patch === "string" &&
        patch.length <= 16000 && patch.split("\n", 601).length <= 600 && /^@@ -\d+(?:,\d+)? \+\d+(?:,\d+)? @@/m.test(patch)) {
      return { type, source, patch, mode }
    }
    if (size === fields && (source === "turn.fileChanges" || source === "turn.gitDiff")) return { type, source, mode }
    return null
  }
  const bound = size === 2 && bindings.find(entry => entry.source === source && entry.type === type)
  if (bound) return { ...bound }
  if (source !== "session.tasks") return null
  const { source: _, ...options } = node
  const task = readTask(options)
  return task && { ...task, source }
}
