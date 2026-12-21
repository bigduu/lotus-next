import { readComposedBlocks, type ComposedBlock } from "./library/v4/model"
import { readComparison, type Comparison } from "./comparison"
import { readBlocks, readLibraryLeaf, readTask, record, type LayoutNode, type LibraryBlock, type TaskLeaf } from "./library/schema"
export { taskStates } from "./library/schema"

export type TaskBlock = LayoutNode<TaskLeaf>
export type AnswerLayout =
  | { version: 1; data: Comparison }
  | { version: 2; blocks: TaskBlock[] }
  | { version: 3; blocks: LibraryBlock[] }
  | { version: 4; blocks: ComposedBlock[] }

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
  if (input.version === 4 && Object.keys(input).length === 2) {
    const blocks = readComposedBlocks(input.blocks)
    return blocks ? { version: 4, blocks } : null
  }
  if (input.version === 3 && Object.keys(input).length === 2) {
    const blocks = readBlocks(input.blocks, readLibraryLeaf)
    return blocks ? { version: 3, blocks } : null
  }
  if (input.version !== 2 || input.source !== "session.tasks" || Object.keys(input).length !== 3) return null
  const blocks = readBlocks(input.blocks, readTask)
  return blocks ? { version: 2, blocks } : null
}
