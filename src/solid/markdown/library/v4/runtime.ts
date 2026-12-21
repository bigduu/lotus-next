import { createMemo, createSignal, untrack } from "solid-js"
import type { ComposedTransfer, ComposedValues } from "../../comparisonState"
import { evaluate } from "./expression"
import type { BoundData, Choice, ComposedBlock, Output, Slider } from "./model"

type Control = Slider | Choice | BoundData
export const total = (block: Choice, index: number) => block.points[index][1] + (block.second?.[index] ?? 0)

function initial(block: Control) {
  if (block.type === "slider") return block.value
  return "selected" in block ? block.selected : block.initial
}
function resolve(block: Control, value: number) {
  if ("points" in block && block.type !== "chart") return total(block, value)
  if (block.type === "chart") return block.points[value][1]
  if (block.type === "form") {
    // Keep an out-of-range edit visible across handoff but exclude it from calculations.
    const field = block.fields.find(item => item.label === block.field)
    if (field?.type !== "number" || value < (field.min ?? -Infinity) || value > (field.max ?? Infinity)) return NaN
  }
  if ("rows" in block) return Number(block.rows[value]?.[block.columns.indexOf(block.field!)])
  return value
}

/** One ordered evaluation per change. Referencing an earlier result never reruns it. */
export function createAnswerState(nodes: () => ComposedBlock[], transfer: () => ComposedTransfer | undefined) {
  const [inputs, update] = createSignal<ComposedValues>(untrack(transfer)?.initial ?? {})
  const read = (block: Control) => inputs()[block.id] ?? initial(block)
  function write(block: Control, value: number) {
    const next = { ...inputs(), [block.id]: value }
    update(next)
    transfer()?.save?.(next)
  }
  const results = createMemo(() => {
    const values = new Map<string, number>()
    const outputs = new Map<Output, number | null>()
    function walk(blocks: ComposedBlock[]) {
      for (const block of blocks) {
        if ("children" in block) walk(block.children)
        else if (block.type === "value") {
          const value = evaluate(block.expr, id => values.get(id) ?? NaN)
          outputs.set(block, value)
          if (block.id) values.set(block.id, value ?? NaN)
        } else if ("id" in block) values.set(block.id, resolve(block, read(block)))
      }
    }
    walk(nodes())
    return outputs
  })
  return { read, write, output: (block: Output) => results().get(block) ?? null }
}

export type AnswerState = ReturnType<typeof createAnswerState>
