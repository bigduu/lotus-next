import { Show } from "solid-js"
import { createCopyFeedback } from "../../../chat/message-actions/createCopyFeedback"
import type { MarkdownText } from "../../text"

export interface Interaction {
  text: MarkdownText
  onDraft?: (value: string) => void
}

export function ReviewAnswer(props: Interaction & { value: string }) {
  const copy = createCopyFeedback(() => props.value, () => "answer-data")
  return <div class="grid min-w-0 gap-2">
    <pre dir="auto">{props.value}</pre>
    <div class="flex flex-wrap gap-2">
      <button type="button" onClick={() => void copy.copy()} aria-live="polite">
        {props.text(copy.feedback().status === "copied" ? "copied_8f6f8d97" : "copy_63d90d97")}
      </button>
      <Show when={props.onDraft}>
        <button type="button" onClick={() => props.onDraft?.(props.value)}>{props.text("answer_data_draft")}</button>
      </Show>
    </div>
    <Show when={copy.feedback().status === "error"}>
      <small role="alert">{props.text("answer_data_copy_failed")}</small>
    </Show>
  </div>
}
