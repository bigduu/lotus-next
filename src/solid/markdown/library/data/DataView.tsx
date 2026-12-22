import { Show } from "solid-js"
import type { MarkdownText } from "../../text"
import { SeriesChart } from "./SeriesChart"
import { AnswerForm } from "./AnswerForm"
import { AnswerTable } from "./AnswerTable"
import type { DataBlock } from "./model"
import "./data.css"

export interface NumericBinding {
  field?: string
  read: () => number
  write: (value: number) => void
}

/** Local interactions only. The owner may supply an explicit draft insertion callback. */
export function DataView(props: { binding?: NumericBinding; block: DataBlock; text: MarkdownText; onDraft?: (value: string) => void }) {
  return <Show when={props.block} keyed>{block =>
    <section class="not-prose answer-data" aria-label={block.title} data-answer-data={block.type}>
      <strong dir="auto">{block.title}</strong>
      {block.type === "chart" ? <SeriesChart binding={props.binding} data={block} text={props.text} />
        : block.type === "form" ? <AnswerForm binding={props.binding} data={block} text={props.text} onDraft={props.onDraft} />
        : <AnswerTable binding={props.binding} data={block} text={props.text} onDraft={props.onDraft} />}
    </section>
  }</Show>
}
