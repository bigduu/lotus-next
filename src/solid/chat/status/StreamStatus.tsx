import { ArrowUp, CircleHelp, ShieldCheck } from "@lucide/solid"
import { Match, onCleanup, Show, Switch } from "solid-js"
import { createUiText } from "../../shell/uiText"
import { LiveActivity } from "../history/LiveActivity"
import type { RenderItem } from "../history/historyProjection"
import type { TimelineAttachment } from "../interactions/timelineAttachments"

export function StreamStatus(props: {
  tail?: RenderItem
  attention?: TimelineAttachment
  onPreviewImage: (url: string) => void
  viewport: () => HTMLElement | null
  pauseFollow: () => void
  scrollToEntry: (key: string) => void
}) {
  const text = createUiText()
  const process = () => {
    const item = props.tail
    return item?.kind === "process" && item.active ? item : undefined
  }
  let frame: number | undefined
  onCleanup(() => { if (frame !== undefined) cancelAnimationFrame(frame) })
  const reveal = (request: TimelineAttachment) => {
    if (frame !== undefined) cancelAnimationFrame(frame)
    const origin = document.activeElement
    const focus = () => {
      const viewport = props.viewport()
      if (!viewport) return false
      const target = viewport.querySelector<HTMLElement>(`[data-attention-key="${CSS.escape(request.key)}"]`)
      if (!target) return false
      const card = target.querySelector<HTMLElement>("article") ?? target
      const view = viewport.getBoundingClientRect()
      const bounds = card.getBoundingClientRect()
      if (bounds.top < view.top || bounds.bottom > view.bottom) {
        props.pauseFollow()
        card.scrollIntoView({ block: bounds.height > view.height ? "start" : "center", behavior: "instant" })
      }
      // VirtualHistory mounts the first rows hidden while measuring their height.
      card.focus({ preventScroll: true })
      return card.ownerDocument.activeElement === card
    }
    if (focus()) return
    // An earlier permission request may be outside the virtual window.
    props.pauseFollow()
    props.scrollToEntry(`timeline-${request.key}`)
    let attempts = 0
    const mounted = () => {
      if (props.attention?.key !== request.key || document.activeElement !== origin) return
      if (focus() || ++attempts >= 12) return
      frame = requestAnimationFrame(mounted)
    }
    frame = requestAnimationFrame(mounted)
  }
  return (
    <Switch>
      <Match when={props.attention}>{request => (
        <button data-stream-attention="" type="button" onClick={() => reveal(request())}>
          <Show when={request().attention === "question"} fallback={<ShieldCheck aria-hidden="true" />}>
            <CircleHelp aria-hidden="true" />
          </Show>
          <span class="truncate">{text(request().attention === "question" ? "jump_to_pending_question" : "task_send_request")}</span>
          <ArrowUp aria-hidden="true" />
        </button>
      )}</Match>
      <Match when={process()}>{item =>
        <LiveActivity item={item()} onPreviewImage={props.onPreviewImage} />
      }</Match>
      <Match when={props.tail?.kind === "msg" && props.tail.streaming}>
        <div role="status" data-stream-answer="" class="flex h-8 items-center gap-2 px-2 text-xs text-muted-foreground">
          <span aria-hidden="true" class="activity-pulse text-primary" />
          <span class="truncate">{text("stream_answering")}</span>
        </div>
      </Match>
    </Switch>
  )
}
