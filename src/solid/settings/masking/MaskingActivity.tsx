import { Info, RefreshCw } from "@lucide/solid"
import { For, Show } from "solid-js"
import { createUiLocale, createUiText } from "../../shell/uiText"
import { Button } from "../../ui/button"
import type { Activity } from "./activity"
import { MaskingDemo } from "./MaskingDemo"
import "./masking.css"

const colors = ["#8977fa", "#549ffc", "#ed9a50", "#d56bb0", "#3cb9a7", "#df7075", "#9aae55", "#8670ba", "#a08b76"]
const restoredColors = ["#23b99c", "#73cee8"]

function Metric(props: {
  label: string
  total: number
  parts: { label: string, n: number }[]
  colors: string[]
}) {
  const locale = createUiLocale()
  // A newer Host may report categories we don't know. Leave their arc neutral.
  const scale = () => Math.max(1, props.total, props.parts.reduce((sum, part) => sum + part.n, 0))
  return <div class="mask-metric">
    <svg viewBox="0 0 80 80" class="mask-ring" aria-hidden="true">
      <circle cx="40" cy="40" r="35" stroke="currentColor" opacity=".09" />
      <For each={props.parts}>{(part, index) => {
        const length = () => 100 * part.n / scale()
        const offset = () => 100 * props.parts.slice(0, index()).reduce((sum, item) => sum + item.n, 0) / scale()
        return <circle cx="40" cy="40" r="35" pathLength="100" stroke={props.colors[index()]}
          stroke-dasharray={Math.max(0, length() - (length() === 100 ? 0 : Math.min(length() * .1, 1.6))) + " 100"}
          stroke-dashoffset={-offset()} />
      }}</For>
    </svg>
    <dl>
      <dt>{props.label}</dt>
      <dd>{props.total.toLocaleString(locale())}</dd>
    </dl>
    <ul>
      <For each={props.parts}>{(item, index) =>
        <li><i style={{ background: props.colors[index()] }} />{item.label} <b>{item.n.toLocaleString(locale())}</b></li>
      }</For>
    </ul>
  </div>
}

export function MaskingActivity(props: {
  activity: Activity
  disabled: boolean
  refreshing: boolean
  refresh: () => void
}) {
  const text = createUiText()
  const locale = createUiLocale()
  return <section class="mask-activity" aria-label={text("mask_activity")}>
    <div class="flex items-start gap-2">
      <details class="flex-1">
        <summary class="flex cursor-pointer flex-wrap items-center gap-2 py-1">
          <span class="settings-subheading">{text("mask_activity")}</span>
          <Show when={props.activity}>{(stats) =>
            <span class="text-sm text-muted-foreground">{text("mask_requests", { n: stats().requests.toLocaleString(locale()) })}</span>
          }</Show>
          <Info class="size-3.5 text-muted-foreground" aria-hidden="true" />
        </summary>
        <p class="settings-help">{text("mask_activity_scope")}</p>
      </details>
      <Button size="icon" variant="ghost" class="size-8" disabled={props.disabled || props.refreshing}
        aria-label={text("mask_refresh")} title={text("mask_refresh")} onClick={props.refresh}>
        <RefreshCw aria-hidden="true" class={props.refreshing ? "motion-safe:animate-spin" : ""} />
      </Button>
    </div>
    <div role="status" aria-busy={props.refreshing ? "true" : "false"}>
      <Show when={props.activity} fallback={<p class="settings-help">{text("mask_activity_missing")}</p>}>{(stats) =>
        <div class="mask-metrics">
          <Metric label={text("mask_replacements")} total={stats().replacements} colors={colors}
            parts={stats().breakdown.map(({ label, n }) => ({ label: text(label), n }))} />
          <Metric label={text("mask_restored")} total={stats().restored_text + stats().restored_tool_arguments}
            colors={restoredColors} parts={[
              { label: text("mask_restored_text"), n: stats().restored_text },
              { label: text("mask_restored_tools"), n: stats().restored_tool_arguments },
            ]} />
        </div>
      }</Show>
    </div>
    <Show when={props.activity}><MaskingDemo /></Show>
  </section>
}
