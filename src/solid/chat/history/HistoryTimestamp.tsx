import { isCompletedAnswerHandoff } from "@/lib/completedAnswerHandoff"
import { uiText } from "@shared/i18n/text"
import { createUiLocale } from "../../shell/uiText"
import { itemTimestamp, messageRuntimeNotice, type MessageHistoryEntry } from "./historyProjection"

const minute = 60_000
const hour = 60 * minute
const day = 24 * hour

export function historyTimestamps(entries: readonly MessageHistoryEntry[]): Map<string, Date> {
  const timestamps = new Map<string, Date>()
  let previous: number | undefined
  let lastMarker: Date | undefined
  for (const { key, item } of entries) {
    if (item.kind !== "msg" || isCompletedAnswerHandoff(item.m) || messageRuntimeNotice(item.m)) continue
    if (item.m.role === "assistant" && item.m.type === "text" && item.m.phase === "commentary") continue
    const timestamp = itemTimestamp(item)
    if (timestamp === null || (previous !== undefined && timestamp < previous)) continue

    const time = new Date(timestamp)
    const afterGap = previous !== undefined && timestamp - previous >= 5 * minute
    if (!lastMarker || afterGap || timestamp - lastMarker.getTime() >= 15 * minute
      || time.toDateString() !== lastMarker.toDateString()) {
      timestamps.set(key, time)
      lastMarker = time
    }
    previous = timestamp
  }
  return timestamps
}

function relativeLabel(time: Date, now: number, locale: string): string {
  const age = Math.max(0, now - time.getTime())
  if (age < minute) return uiText("just_now_de6785d9", { lng: locale })
  const relative = new Intl.RelativeTimeFormat(locale, { numeric: "auto" })
  if (age < hour) return relative.format(-Math.floor(age / minute), "minute")
  if (age < day) return relative.format(-Math.floor(age / hour), "hour")
  if (age < 7 * day) return relative.format(-Math.floor(age / day), "day")
  return new Intl.DateTimeFormat(locale, { dateStyle: "medium" }).format(time)
}

export function HistoryTimestamp(props: { time: Date; now: number }) {
  const locale = createUiLocale()
  return (
    <time data-history-timestamp="" datetime={props.time.toISOString()}
      title={new Intl.DateTimeFormat(locale(), { dateStyle: "medium", timeStyle: "short" }).format(props.time)}
      class="mb-2 block text-center text-xs text-muted-foreground">
      {relativeLabel(props.time, props.now, locale())}
    </time>
  )
}
