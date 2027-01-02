import { createMemo, createSignal, untrack } from "solid-js"
import type { ComposedTransfer, ComposedValues } from "../../comparisonState"
import type { ComposedBlock, Output } from "./model"
import { evaluateBlocks, initial, type Control } from "./values"
export { total } from "./values"

export function createAnswerState(nodes: () => ComposedBlock[], transfer: () => ComposedTransfer | undefined) {
  const [inputs, update] = createSignal<ComposedValues>(untrack(transfer)?.initial ?? {})
  const read = (block: Control) => inputs()[block.id] ?? initial(block)
  function write(block: Control, value: number) {
    const next = { ...inputs(), [block.id]: value }
    update(next)
    transfer()?.save?.(next)
  }
  const results = createMemo(() => evaluateBlocks(nodes(), read))
  return { read, write, output: (block: Output) => results().get(block) ?? null }
}

export type AnswerState = ReturnType<typeof createAnswerState>
