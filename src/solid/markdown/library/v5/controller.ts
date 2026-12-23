import { createSignal } from "solid-js"
import type { createComparisonHandoff } from "../../comparisonState"
import type { Group } from "./group"
import { decode, type View } from "./model"
import { submit } from "./workerClient"
import type { Change } from "./types"

type Handoff = ReturnType<typeof createComparisonHandoff>
const controllers = new WeakMap<object, ReturnType<typeof createController>>()

export function controller(identity: object, handoff: Handoff | null) {
  let entry = controllers.get(identity)
  if (!entry) {
    entry = createController(handoff)
    controllers.set(identity, entry)
  }
  return entry
}

function createController(handoff: Handoff | null) {
  const [trees, setTrees] = createSignal<View[] | null>([])
  let group: Group | undefined
  let state = "[]"
  let target: ReturnType<Handoff["jsx"]>
  let edited = false
  let busy = false
  let mounted = 0
  let failed = false
  const queue: Change[] = []

  async function run() {
    if (busy || failed || !group || !mounted) return
    busy = true
    const request = group
    const change = queue.shift()
    try {
      const output = await submit({ sources: request.sources, state, change }, () => mounted > 0)
      if (output && mounted) {
        const response = decode(output, request.sources.length)
        state = response.state
        edited ||= !!change
        if (edited && request === group) target?.save?.(state)
        setTrees(response.trees)
      }
    } catch {
      failed = true
      setTrees(null)
    } finally {
      busy = false
      if (request !== group || queue.length) void run()
    }
  }

  return {
    trees,
    attach(next: Group) {
      mounted++
      if (group !== next) {
        target = handoff?.jsx(next.messageId, next.streaming, next.lines[0], JSON.stringify([next.lines,next.sources]))
        if (!group && target?.initial) state = target.initial
        group = next
        void run()
      }
      return () => { mounted-- }
    },
    send(change: Change) {
      if (failed) return
      if (typeof change.value === "number" && queue.at(-1)?.id === change.id) queue.pop()
      if (queue.length < 16) queue.push(change)
      void run()
    },
  }
}
