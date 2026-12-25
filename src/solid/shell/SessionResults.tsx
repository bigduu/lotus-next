import { ArrowLeft, FileCheck2 } from "@lucide/solid"
import { createMemo, createSignal, Show } from "solid-js"
import { messageOccurrenceKey, type Message } from "@shared/types/chatMessages"
import { MessageBody } from "../chat/MessageBody"
import { buildDisplayItems, buildHistoryEntries, buildRenderItems, collectMessageActions, formatElapsedDuration } from "../chat/history/historyProjection"
import { TurnResults } from "../chat/history/TurnResults"
import { Button } from "../ui/button"
import { createUiText } from "./uiText"

export function SessionResults(props: {
  messages: readonly Message[]
  settled: boolean
  workspace?: string
  theme: "light" | "dark"
  onOpenLink: (url: string) => void
  onPreviewImage: (src: string) => void
  onReveal: (id: string) => void
}) {
  const text = createUiText()
  const answer = createMemo(() => {
    const entries = buildHistoryEntries(buildDisplayItems(buildRenderItems(props.messages), props.settled))
    const replies = collectMessageActions(entries, props.settled)
    const item = entries.findLast(entry => replies.get(entry.key)?.role === "assistant")?.item
    return item?.kind === "msg" ? item : undefined
  })
  const [expanded, setExpanded] = createSignal<string>()
  return (
    <Show when={answer()} fallback={
      <div class="m-auto flex flex-col items-center gap-3 p-6 text-center text-sm text-muted-foreground">
        <FileCheck2 class="size-5" />{text("workbench_results_empty")}
      </div>
    }>{reply => (
      <div class="min-h-0 min-w-0 flex-1 overflow-y-auto p-3" data-session-results="">
        <div class="flex flex-wrap items-baseline justify-between gap-1 px-3.5 py-2">
          <h2 class="text-sm font-semibold">{text("workbench_results_latest")}</h2>
          <Show when={reply().durationMs}>{duration =>
            <span class="text-xs text-muted-foreground">{formatElapsedDuration(duration(), text)}</span>
          }</Show>
        </div>
        <MessageBody message={reply().m} theme={props.theme}
          onOpenLink={props.onOpenLink} onPreviewImage={props.onPreviewImage} />
        <Show when={reply().resultSources}>{sources =>
          <TurnResults sources={sources()} workspace={props.workspace} rowKey={messageOccurrenceKey(reply().m)}
            disclosure={{ isOpen: key => expanded() === key, toggle: key => setExpanded(old => old === key ? undefined : key) }}
            onPreviewImage={props.onPreviewImage} />
        }</Show>
        <Button class="mt-3 gap-2" variant="ghost" size="sm" onClick={() => props.onReveal(reply().m.id)}>
          <ArrowLeft />{text("workbench_results_jump")}
        </Button>
      </div>
    )}</Show>
  )
}
