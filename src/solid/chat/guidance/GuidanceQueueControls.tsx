import { ChevronDown, Clock3 } from "@lucide/solid"
import { createMemo, For, Show } from "solid-js"
import { guidanceService, type PendingGuidance } from "@services/chat/guidance"
import { createUiText } from "../../shell/uiText"
import { Button } from "../../ui/button"
import type { createGuidanceQueue } from "./createGuidanceQueue"

type Queue = ReturnType<typeof createGuidanceQueue>

export function GuidanceTimingControl(props: {
  queue: Queue
  compact?: boolean
  disabled?: boolean
}) {
  const text = createUiText()
  const timing = () => text(props.queue.mode === "after_run" ? "after_run_81638e07" : "after_tool_call_252b019e")
  return (
    <div class="relative h-8 shrink-0 text-muted-foreground">
      <Show when={props.compact} fallback={
        <ChevronDown aria-hidden="true" class="pointer-events-none absolute right-1 top-1/2 size-3 -translate-y-1/2" />
      }>
        <Clock3 aria-hidden="true" class="pointer-events-none absolute left-2 top-2 size-4 text-muted-foreground" />
      </Show>
      <select aria-label={`${text("send_timing_22388dde")} · ${timing()}`} value={props.queue.mode} disabled={props.disabled || props.queue.busy}
        onChange={(event) => {
          const mode = event.currentTarget.value
          if (mode === "after_round" || mode === "after_run") props.queue.setMode(mode)
        }}
        title={props.queue.mode === "after_run" ? text("send_when_the_run_finishes_1525b79a")
          : text("send_after_the_current_tool_call_before_the_next_model__ce3a9c75")}
        class="h-full cursor-pointer rounded-md border-0 bg-transparent text-sm hover:bg-accent disabled:cursor-not-allowed"
        style={{ appearance: "none", "padding-inline": props.compact ? "0" : ".25rem 1.25rem",
          width: props.compact ? "2rem" : undefined, color: props.compact ? "transparent" : undefined }}>
        <option class="text-foreground" value="after_round">{text("after_tool_call_252b019e")}</option>
        <option class="text-foreground" value="after_run">{text("after_run_81638e07")}</option>
      </select>
    </div>
  )
}

export function GuidanceQueueControls(props: {
  sessionId: string | null
  queue: Queue
  onPreview?: (url: string) => void
}) {
  const text = createUiText()
  const afterRun = createMemo(() => props.queue.pending.filter((item) => item.mode === "after_run"))
  return <>
    <Show when={props.queue.error}>
      <div role="alert" class="mx-auto mb-1 w-[calc(100%-1.5rem)] max-w-full rounded-lg border border-destructive/40 px-3 py-2 text-xs text-destructive">
        {props.queue.error}
      </div>
    </Show>
    <Show when={props.sessionId} keyed>
      {(sessionId) => (
        <Show when={afterRun().length > 0}>
          <details aria-label={text("message_queue_9dc5a845")} class="group mb-2 w-full rounded-lg bg-card text-xs">
            <summary aria-label={text("queued_messages_daa57141", { v0: afterRun().length, count: afterRun().length })}
              class="flex cursor-pointer list-none items-center gap-2 whitespace-nowrap rounded px-3 py-2 font-medium tabular-nums hover:bg-accent [&::-webkit-details-marker]:hidden">
              {text("queued_f9e719c6")} {afterRun().length}
              <ChevronDown aria-hidden="true" class="size-3.5 -rotate-90 text-muted-foreground group-open:rotate-0" />
            </summary>
            <div class="flex justify-end border-t px-2 py-1">
              <Button type="button" size="sm" variant="ghost" disabled={props.queue.busy}
                onClick={() => {
                  if (sessionId === props.sessionId && props.queue.sessionId === sessionId) void props.queue.clearQueue()
                }}>
                {text("clear_pending_queue")}
              </Button>
            </div>
            <div class="max-h-[min(12rem,25dvh)] divide-y overflow-y-auto overscroll-contain px-3 py-1">
              <For each={afterRun()} keyed={(item: PendingGuidance) => item.id}>
                {(item) => (
                  <div class="flex items-start gap-2 py-2">
                    <div class="min-w-0 flex-1">
                      <div class="mb-1 whitespace-pre-wrap break-words text-muted-foreground">
                        {text("message_queue_after_run")}
                      </div>
                      <Show when={item().text}>
                        <div class="whitespace-pre-wrap break-words [overflow-wrap:anywhere]">{item().text}</div>
                      </Show>
                      <Show when={item().images?.length}>
                        <div class="mt-1 flex flex-wrap gap-1">
                          <For each={item().images}>
                            {(id, index) => {
                              const url = guidanceService.imageUrl(sessionId, id)
                              return (
                                <Show when={props.onPreview} fallback={<img src={url} alt={text("queued_image_009dcc09", { v0: index() + 1 })}
                                  class="size-12 rounded border object-cover" />}>
                                  {(preview) => <button type="button" onClick={() => preview()(url)}
                                    aria-label={text("view_queued_image_81c3b7ba", { v0: index() + 1 })}>
                                    <img src={url} alt={text("queued_image_009dcc09", { v0: index() + 1 })}
                                      class="size-12 rounded border object-cover" />
                                  </button>}
                                </Show>
                              )
                            }}
                          </For>
                        </div>
                      </Show>
                    </div>
                    <Button type="button" class="shrink-0" size="sm" variant="ghost" disabled={props.queue.busy}
                      onClick={() => {
                        if (sessionId === props.sessionId) void props.queue.cancel(item().id)
                      }}>
                      {text("withdraw_6b581989")}
                    </Button>
                  </div>
                )}
              </For>
            </div>
          </details>
        </Show>
      )}
    </Show>
  </>
}
