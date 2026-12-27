import { ChevronUp } from "@lucide/solid"
import { createMemo, Show } from "solid-js"

import { createUiLocale } from "../../shell/uiText"
import { Popover, PopoverContent, PopoverTrigger } from "../../ui/popover"
import { createProcessSummary, ProcessBrief, ProcessDetails } from "./HistoryRow"
import type { ProcessItem } from "./historyProjection"
import { createHistoryDisclosure } from "./ToolActivity"
import { approvalStatus, buildEntries, presentTool } from "./toolPresentation"

export function LiveActivity(props: { item: ProcessItem; onPreviewImage: (url: string) => void }) {
  const locale = createUiLocale()
  const disclosure = createHistoryDisclosure()
  const summary = createProcessSummary(props)
  const current = createMemo(() => {
    const part = summary.runningPart()
    if (!part?.runningCallIds?.size) return
    locale()
    const id = [...part.runningCallIds].at(-1)
    const entry = buildEntries(part.items).find(entry => entry.id === id)
    if (!entry) return
    const { label, detail } = presentTool(entry)
    return { label, detail: entry.result?.text === approvalStatus() ? entry.result.text : detail }
  })
  const description = () => {
    const tool = current()
    return tool ? [tool.label, tool.detail, summary.concurrency(), summary.toolCountLabel()].filter(Boolean).join(" · ")
      : summary.brief()
  }
  return (
    <div data-live-activity="" class="flex h-[32px] w-full min-w-0 flex-nowrap items-center whitespace-nowrap text-xs">
      <Show when={props.item.parts.length} fallback={
        <div data-process-status="" role="status" class="flex w-full min-w-0 items-center gap-2 px-2">
          <ProcessBrief summary={summary} />
        </div>
      }>
        <Popover placement="top">
          <PopoverTrigger type="button" data-activity-toggle="" aria-label={summary.label()} aria-description={description()} title={description()}
            class="flex h-full w-full min-w-0 cursor-pointer items-center gap-2 overflow-hidden rounded-md px-2 text-start hover:bg-accent">
            <Show when={current()} fallback={<ProcessBrief summary={summary} />}>{tool => (
              <>
                <span class="activity-pulse" aria-hidden="true" />
                <span data-process-current="" class="flex min-w-0 flex-1 items-center gap-2 overflow-hidden">
                  <span class="max-w-full shrink-0 truncate font-medium text-primary">{tool().label}</span>
                  <Show when={tool().detail}>{detail =>
                    <span class="truncate font-mono text-muted-foreground">{detail()}</span>
                  }</Show>
                </span>
                <Show when={summary.concurrency()}>{running => <span data-running-count="" class="max-w-1/3 truncate">{running()}</span>}</Show>
                <span data-call-count={summary.count()} class="max-w-1/3 truncate text-primary tabular-nums">
                  <span>{summary.toolCountLabel()}</span>
                </span>
              </>
            )}</Show>
            <ChevronUp class="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
          </PopoverTrigger>
          <PopoverContent clipToViewport data-activity-preview="" aria-label={summary.label()}
            class="max-h-[45dvh] w-[min(38rem,100vw_-_1.5rem)] overflow-y-auto overscroll-contain rounded-xl px-3.5 py-2">
            <Show when={summary.count()}>
              <p class="mb-2 text-xs tabular-nums text-muted-foreground">
                {[summary.toolCountLabel(), summary.concurrency()].filter(Boolean).join(" · ")}
              </p>
            </Show>
            <ProcessDetails item={props.item} visible single={summary.count() === 1}
              disclosure={disclosure} onPreviewImage={props.onPreviewImage} />
          </PopoverContent>
        </Popover>
      </Show>
    </div>
  )
}
