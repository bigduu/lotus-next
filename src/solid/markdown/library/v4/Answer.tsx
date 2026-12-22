import { createMemo, For, Show, useContext } from "solid-js"
import { Dynamic, type JSX } from "@solidjs/web"
import { Calendar, ChartColumn, Clock, Coffee, Info, Package, TrendingUp } from "@lucide/solid"
import type { MarkdownText } from "../../text"
import type { ComposedTransfer } from "../../comparisonState"
import { TaskSource } from "../../taskSource"
import { LibraryNode } from "../LibraryAnswer"
import { DataView } from "../data"
import { Options, Range, Result } from "./Controls"
import { createAnswerState, type AnswerState } from "./runtime"
import type { ComposedBlock } from "./model"
import "./design.css"

const icons = { coffee: Coffee, clock: Clock, package: Package, info: Info, chart: ChartColumn, trend: TrendingUp, calendar: Calendar }

type Controls = {
  text: MarkdownText
  complete: boolean
  onPreviewImage?: (src: string) => void
}

function containsData(block: ComposedBlock): boolean {
  if ("children" in block) return block.children.some(containsData)
  return !("source" in block) || block.source === "answer.data"
}

export function ComposedNode(props: Controls & { block: ComposedBlock; state: AnswerState }): JSX.Element {
  const { block, state } = props
  const host = useContext(TaskSource)
  if ("children" in block) {
    const children = () => <For each={block.children}>{child => <ComposedNode {...props} block={child} />}</For>
    // A grid must query its own slot, even when the parent is itself a multi-column grid.
    if (block.type === "grid") return <div class="lu-grid-slot">
      <div class="lu-grid" data-columns={block.columns}>{children()}</div>
    </div>
    return <div class={"lu-" + block.type} data-tone={block.tone}>{children()}</div>
  }
  if ("source" in block) {
    if (block.source === "answer.data") {
      const binding = "id" in block ? {
        field: block.field, read: () => state.read(block), write: (value: number) => state.write(block, value),
      } : undefined
      return <div data-ui-block={block.type} data-ui-source={block.source}>
        <DataView block={block} binding={binding} text={props.text} onDraft={props.complete ? host?.onDraft : undefined} />
      </div>
    }
    // The host provides all evidence and approvals. Never act on an unfinished declaration.
    return <Show when={props.complete}>
      <LibraryNode block={block} compact text={props.text} onPreviewImage={props.onPreviewImage} />
    </Show>
  }
  switch (block.type) {
    case "heading": return <h3 class="lu-heading" dir="auto">{block.text}</h3>
    case "text": return <p class="lu-text" dir="auto">{block.text}</p>
    case "badge": return <span class="lu-badge" data-tone={block.tone} dir="auto">{block.text}</span>
    case "divider": return <hr class="lu-divider" />
    case "icon": return <Dynamic component={icons[block.name]} class="lu-icon" aria-hidden="true" />
    case "slider": return <Range block={block} state={state} />
    case "segmented": case "bars": return <Options block={block} state={state} />
    case "value": return <Result block={block} state={state} unavailable={props.text("ui_value_unavailable")} />
  }
}

/** Keep each completed subtree mounted as the next validated sibling arrives. */
export function ComposedAnswer(props: Controls & {
  blocks: ComposedBlock[]
  source: string
  transfer?: ComposedTransfer
}) {
  const nodes = createMemo<ComposedBlock[]>((prev) => props.blocks.map((node, i) =>
    prev?.[i] && JSON.stringify(prev[i]) === JSON.stringify(node) ? prev[i] : node))
  const state = createAnswerState(nodes, () => props.transfer)
  return <section class="not-prose lotus-library lotus-composed" aria-label={props.text("library_title")}
    data-ready={props.complete ? "true" : "false"}>
    <div class="lu-stack">
      <For each={nodes()}>{block =>
        <ComposedNode state={state} block={block} complete={props.complete}
          text={props.text} onPreviewImage={props.onPreviewImage} />
      }</For>
    </div>
    <div class="lu-footer">
      <Show when={nodes().some(containsData)}><span>{props.text("answer_data_origin")}</span></Show>
      <Show when={props.complete} fallback={<span role="status">{props.text("library_loading")}</span>}>
        <details class="library-spec"><summary>{props.text("task_view_layout")}</summary><pre>{props.source}</pre></details>
      </Show>
    </div>
  </section>
}
