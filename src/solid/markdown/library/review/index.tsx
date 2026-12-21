import { createMemo, createSignal, For, Show, type Accessor } from "solid-js"
import { apiClient } from "@services/api"
import type { Message } from "@shared/types/chatMessages"
import { turnResults } from "../../../chat/history/collectTurnResults"
import type { MarkdownText } from "../../text"
import type { ReviewBlock } from "../schema"
import { Changes, gitEntries } from "./changes"
import { PagePreview } from "./preview"
import "./review.css"

type ImageEntry = Extract<ReturnType<typeof turnResults>[number], { kind: "image" }>

// turnResults already validates the raster type, base64 contents and API route.
// Only embedded data can be loaded on render, attachments require explicit preview.
const embedded = (image: ImageEntry) => /^data:image\/(?:jpeg|png|webp|gif);base64,/i.test(image.src)
function scopedImage(image: ImageEntry, sessionId?: string) {
  if (embedded(image)) return true
  const attachment = /\/attachments\/([a-zA-Z0-9_-][a-zA-Z0-9_.-]*)$/.exec(image.src)
  return !!sessionId && !!attachment &&
    image.src === apiClient.resolveUrl(`sessions/${encodeURIComponent(sessionId)}/attachments/${attachment[1]}`)
}

function Gallery(props: {
  images: ImageEntry[]
  sessionId?: string
  text: MarkdownText
  onPreviewImage?: (src: string) => void
}) {
  const [compare, setCompare] = createSignal(false)
  const [limit, setLimit] = createSignal(12)
  const label = (image: ImageEntry) => image.name || props.text("tool_image_7b8fcc11", { v0: String(image.number) })
  const available = createMemo(() => props.images.slice(0, limit()))
  const inline = createMemo(() => available().filter(embedded))
  const thumbnail = (image: Accessor<ImageEntry>) => <button type="button" class="lv-image"
    disabled={!props.onPreviewImage} aria-label={props.text("preview_image_1689cf75", { v0: label(image()) })}
    onClick={() => {
      if (scopedImage(image(), props.sessionId)) props.onPreviewImage?.(image().src)
    }}>
    <Show when={embedded(image()) ? image().src : undefined} fallback={<span>{props.text("preview_13d61fea")}</span>}>
      {src => <img alt="" loading="lazy" decoding="async" src={src()} />}
    </Show>
    <span dir="auto">{label(image())}</span>
  </button>
  return <Show when={props.images.length} fallback={<span role="status">{props.text("ui_review_no_images")}</span>}>
    <Show when={inline().length > 1}>
      <div class="lv-controls">
        <button type="button" aria-pressed={compare() ? "true" : "false"} onClick={() => setCompare(value => !value)}>
          {props.text("compare_side_by_side_a17b7763")}
        </button>
      </div>
    </Show>
    <Show when={compare() && inline().length > 1} fallback={
      <div class="lv-images">
        <For each={available()} keyed={image => image.id}>{thumbnail}</For>
      </div>
    }>
      <div class="lv-pair">
        <For each={["ui_review_first", "ui_review_second"] as const}>{(key, index) => {
          const [choice, choose] = createSignal<number>()
          const selected = () => {
            const value = choice() ?? index()
            return inline()[value] ? value : index()
          }
          return <div>
            <select aria-label={props.text(key)} value={selected()} onChange={event => choose(Number(event.currentTarget.value))}>
              <For each={inline()} keyed={image => image.id}>{(image, i) =>
                <option value={i()}>{label(image())}</option>}
              </For>
            </select>
            <Show when={inline()[selected()]}>{thumbnail}</Show>
          </div>
        }}</For>
      </div>
    </Show>
    <Show when={props.images.length > limit()}>
      <button type="button" onClick={() => setLimit(value => value + 12)}>{props.text("ui_review_show_more")}</button>
    </Show>
  </Show>
}

export function ReviewView(props: {
  block: ReviewBlock
  compact?: boolean
  text: MarkdownText
  sources: Message[][]
  workspace?: string
  sessionId?: string
  onPreviewImage?: (src: string) => void
}) {
  const results = createMemo(() => turnResults(props.sources, props.workspace))
  const git = createMemo(() => props.block.source === "turn.gitDiff" ? gitEntries(props.sources) : undefined)
  const groups = createMemo(() => git() ? [] : results().flatMap(item => item.kind === "file" ? [item.group] : []))
  const images = createMemo(() => results().filter(item => item.kind === "image").filter(image => scopedImage(image, props.sessionId)))
  return <div class="lotus-review not-prose">
    <Show when={props.block.type === "preview" && props.block} fallback={
      <Show when={props.block.type === "gallery"} fallback={
        <Changes groups={groups()} workspace={props.workspace} git={git()} tree={props.block.type === "fileTree"}
          compact={props.compact && props.block.type === "diff"}
          split={props.block.type === "diff" && props.block.mode === "split"} text={props.text} />
      }>
        <Gallery images={images()} sessionId={props.sessionId} text={props.text} onPreviewImage={props.onPreviewImage} />
      </Show>
    }>{block => <PagePreview html={block().html} text={props.text} />}</Show>
  </div>
}
