import { ChevronDown, ChevronRight, FileDiff, Image, Maximize2 } from "@lucide/solid"
import { createMemo, For, Show, useContext } from "solid-js"
import type { Message } from "@shared/types/chatMessages"
import { displayFileChangePath } from "@/lib/chat/fileChangePresentation"
import { createUiText } from "../../shell/uiText"
import { FileReviewContext } from "./fileReviewContext"
import type { HistoryDisclosure } from "./ToolActivity"
import { turnResults } from "./collectTurnResults"
import "../../ui/result-tile.css"

const limit = 2

export function TurnResults(props: {
  sources: Message[][]
  workspace?: string
  disclosure: HistoryDisclosure
  rowKey: string
  onPreviewImage: (url: string) => void
}) {
  const review = useContext(FileReviewContext)
  const text = createUiText()
  const results = createMemo(() => turnResults(props.sources, props.workspace)
    .filter(item => review || item.kind === "image"))
  const key = () => "results-" + props.rowKey
  const expanded = () => props.disclosure.isOpen(key())
  const visible = createMemo(() => expanded() ? results() : results().slice(0, limit))
  return <Show when={results().length}>
    <div class="turn-results" data-expansion-key={key()}>
      <div class="turn-tiles">
        <For each={visible()} keyed={item => item.id}>{(item) => {
          const group = () => {
            const result = item()
            return result.kind === "file" ? result.group : null
          }
          const image = () => {
            const result = item()
            return result.kind === "image" ? result : null
          }
          const label = () => image()?.name || text("tool_image_7b8fcc11", { v0: image()?.number ?? 1 })
          const path = () => displayFileChangePath(group()?.filePath ?? "", "relative", props.workspace)
          return <>
            <Show when={group()}>{(file) =>
              <button type="button" class="result-tile" data-result="file" title={file().filePath}
                aria-label={text("view_in_review_93af0688", { v0: path() })}
                onClick={() => review?.(file().changes[0].payload)}>
                <span class="result-icon"><FileDiff aria-hidden="true" /></span>
                <span class="result-copy">
                  <span class="truncate">{displayFileChangePath(path(), "basename")}</span>
                  <span class="result-detail">
                    <span class="text-green-700 dark:text-green-400">+{file().addedLines}</span>
                    <span class="text-red-700 dark:text-red-400">−{file().removedLines}</span>
                    <Show when={file().truncated}>{text("truncated_4fb9aa6e")}</Show>
                    <Show when={path().includes("/")}><span class="truncate" dir="auto">{path().split("/").slice(-3, -1).join("/")}</span></Show>
                  </span>
                </span>
                <ChevronRight aria-hidden="true" />
              </button>}
            </Show>
            <Show when={image()}>{(preview) =>
              <button type="button" class="result-tile" data-result="image" aria-haspopup="dialog"
                aria-label={text("preview_image_1689cf75", { v0: label() })} onClick={() => props.onPreviewImage(preview().src)}>
                <span class="result-icon">
                  <Show when={/^data:image\/(?:jpeg|png|webp);/i.test(preview().src)} fallback={<Image aria-hidden="true" />}>
                    <img alt="" loading="lazy" decoding="async" src={preview().src} />
                  </Show>
                </span>
                <span class="result-copy"><span class="truncate">{label()}</span>
                  <span class="result-detail">{text("preview_13d61fea")}</span>
                </span>
                <Maximize2 aria-hidden="true" />
              </button>}
            </Show>
          </>
        }}</For>
      </div>
      <Show when={results().length > limit}>
        <button type="button" class="result-more" aria-expanded={expanded() ? "true" : "false"}
          onClick={() => props.disclosure.toggle(key())}>
          <ChevronDown aria-hidden="true" />
          {expanded() ? text("collapse_afd4b783") : text("more_38844b13") + " · " + (results().length - limit)}
        </button>
      </Show>
    </div>
  </Show>
}
