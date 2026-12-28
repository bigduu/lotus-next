import { createMemo } from "solid-js"
import { formatDateTime, formatDuration } from "@/lib/settings/metricsFormat"
import { createUiLocale } from "../../shell/uiText"

export function createMetricFormatters() {
  const locale = createUiLocale()
  const formats = createMemo(() => ({
    exact: new Intl.NumberFormat(locale()),
    small: new Intl.NumberFormat(locale(), { maximumFractionDigits: 1 }),
    large: new Intl.NumberFormat(locale(), { maximumFractionDigits: 2 }),
    percent: new Intl.NumberFormat(locale(), { style: "percent", minimumFractionDigits: 1, maximumFractionDigits: 2 }),
    share: new Intl.NumberFormat(locale(), { style: "percent", minimumFractionDigits: 1, maximumFractionDigits: 1 }),
    date: new Intl.DateTimeFormat(locale(), { month: "short", day: "numeric", timeZone: "UTC" }),
  }))
  return {
    compact: (input?: number | null) => {
      const value = input == null || !Number.isFinite(input) ? 0 : input
      const { small, large } = formats()
      if (value >= 1e9) return large.format(value / 1e9) + "B"
      if (value >= 1e6) return large.format(value / 1e6) + "M"
      if (value >= 1e3) return small.format(value / 1e3) + "K"
      return small.format(value)
    },
    exact: (value = 0) => formats().exact.format(value),
    percent: (value = 0) => formats().percent.format(value / 100),
    share: (part: number, total: number) => total ? formats().share.format(part / total) : "—",
    day: (iso: string) => formats().date.format(new Date(iso)),
    dateTime: (value: Parameters<typeof formatDateTime>[0]) => {
      locale()
      return formatDateTime(value)
    },
  }
}

export function elapsed(ms?: number | null): string {
  if (ms == null || ms < 0) return "—"
  if (ms < 1000) return `${Math.round(ms)} ms`
  if (ms < 60_000) return `${Number((ms / 1000).toFixed(2))} s`
  return formatDuration(ms)
}
