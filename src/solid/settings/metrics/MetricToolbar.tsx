import { createMemo, createSignal, For, Show } from "solid-js"
import { CalendarDays, ChevronDown, RefreshCw } from "@lucide/solid"
import { addDays, todayString } from "@/lib/settings/metricsFormat"
import { createUiLocale, createUiText } from "../../shell/uiText"
import { Button } from "../../ui/button"
import { Input } from "../../ui/input"
import { MetricDialog } from "./MetricDialog"
import { createMetricFormatters } from "./format"

const PRESETS = [
  { label: "today_d5f5a7a0", days: 1 },
  { label: "7_days_38eefacb", days: 7 },
  { label: "30_days_84ad2952", days: 30 },
] as const

export type Period = { start: string; end: string }

export function lastDays(days: number): Period {
  const end = todayString()
  return { start: addDays(end, 1 - days), end }
}

function DateEditor(props: { period: Period; apply: (range: Period) => void; close: () => void }) {
  const t = createUiText()
  const [start, setStart] = createSignal(props.period.start)
  const [end, setEnd] = createSignal(props.period.end)
  const reversed = () => start() && end() && start() > end()
  return (
    <MetricDialog title={t("metrics_date_range")} onClose={props.close}>
      <form onSubmit={(event) => {
        event.preventDefault()
        if (start() && end() && !reversed()) props.apply({ start: start(), end: end() })
      }}>
        <div class="grid gap-3 sm:grid-cols-2">
          <label class="grid min-w-0 gap-2 text-sm">{t("start_date_76050649")}
            <Input type="date" required value={start()} onInput={(event) => setStart(event.currentTarget.value)} />
          </label>
          <label class="grid min-w-0 gap-2 text-sm">{t("end_date_895cd52f")}
            <Input type="date" required value={end()} onInput={(event) => setEnd(event.currentTarget.value)} />
          </label>
        </div>
        <Show when={reversed()}><p role="alert" class="mt-2 text-sm text-destructive">{t("metrics_date_order")}</p></Show>
        <div class="mt-5 flex justify-end gap-2">
          <Button type="button" variant="outline" onClick={props.close}>{t("cancel_2cd0f3be")}</Button>
          <Button type="submit" disabled={!start() || !end() || Boolean(reversed())}>{t("metrics_apply")}</Button>
        </div>
      </form>
    </MetricDialog>
  )
}

export function MetricToolbar(props: {
  period: Period
  onPeriod: (period: Period) => void
  lastUpdated: number | null
  refreshing: boolean
  onRefresh: () => void
}) {
  const t = createUiText()
  const locale = createUiLocale()
  const { day } = createMetricFormatters()
  const [editing, setEditing] = createSignal(false)
  const time = createMemo(() => {
    const updated = props.lastUpdated
    return updated === null ? "" : new Date(updated).toLocaleTimeString(locale(), { hour: "2-digit", minute: "2-digit" })
  })
  const rangeLabel = createMemo(() => {
    const { start, end } = props.period
    if (start.slice(0, 4) !== end.slice(0, 4) || end.slice(0, 4) !== todayString().slice(0, 4)) {
      return start === end ? start : start + " – " + end
    }
    return start === end ? day(start) : day(start) + " – " + day(end)
  })
  return (
    <div class="mx-toolbar">
      <button type="button" class="mx-refresh" aria-label={t("refresh_aee88743")}
        title={t("refreshes_every_30_seconds_while_visible_e02cda1f")} disabled={props.refreshing} onClick={props.onRefresh}>
        <Show when={time()}><span>{t("metrics_updated", { v0: time() })}</span></Show>
        <RefreshCw size={14} class={props.refreshing ? "motion-safe:animate-spin" : ""} />
      </button>
      <div class="mx-period">
        <div class="mx-segment">
          <For each={PRESETS}>{(preset) => (
            <button type="button" aria-pressed={props.period.end === todayString() && props.period.start === addDays(props.period.end, 1 - preset.days) ? "true" : "false"}
              onClick={() => props.onPeriod(lastDays(preset.days))}>{t(preset.label)}</button>
          )}</For>
        </div>
        <button type="button" class="mx-dates" aria-label={t("metrics_date_range")} aria-haspopup="dialog"
          title={rangeLabel()} onClick={() => setEditing(true)}>
          <CalendarDays size={15} />
          <span>{rangeLabel()}</span>
          <ChevronDown size={14} />
        </button>
      </div>
      <Show when={editing()}>
        <DateEditor period={props.period} close={() => setEditing(false)}
          apply={(value) => { setEditing(false); props.onPeriod(value) }} />
      </Show>
    </div>
  )
}
