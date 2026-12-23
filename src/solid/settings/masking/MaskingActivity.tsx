import { RefreshCw } from "@lucide/solid"
import { For, Show } from "solid-js"
import { createUiLocale, createUiText } from "../../shell/uiText"
import { Button } from "../../ui/button"
import type { Activity } from "./activity"

const totals = [
  ["requests", "mask_requests"], ["replacements", "mask_replacements"],
  ["restored_text", "mask_restored_text"], ["restored_tool_arguments", "mask_restored_tools"],
] as const

const examples = [
  ["mask_example_reply", "alex@example.invalid", "[EMAIL_f3a1…]"],
  ["mask_example_path", "/Users/demo/notes.txt", "/Users/[PATH_9bc2…]/notes.txt"],
] as const

export function MaskingActivity(props: {
  activity: Activity
  disabled: boolean
  refreshing: boolean
  refresh: () => void
}) {
  const text = createUiText()
  const locale = createUiLocale()
  return <section class="space-y-2" aria-label={text("mask_activity")}>
    <div class="flex flex-wrap items-center justify-between gap-2">
      <h3 class="settings-subheading">{text("mask_activity")}</h3>
      <Button size="sm" variant="ghost" disabled={props.disabled || props.refreshing} onClick={props.refresh}>
        <RefreshCw aria-hidden="true" class="size-4" />{text(props.refreshing ? "loading_4927a53b" : "mask_refresh")}
      </Button>
    </div>
    <div role="status" aria-busy={props.refreshing ? "true" : "false"} class="space-y-2">
      <Show when={props.activity} fallback={<p class="settings-help">{text("mask_activity_missing")}</p>}>{(stats) => <>
        <dl class="grid grid-cols-2 gap-3 md:grid-cols-4">
          <For each={totals}>{([field, label]) =>
            <div class="min-w-0">
              <dt class="settings-help">{text(label)}</dt>
              <dd class="text-xl font-semibold tabular-nums [overflow-wrap:anywhere]">{stats()[field].toLocaleString(locale())}</dd>
            </div>
          }</For>
        </dl>
        <Show when={stats().breakdown.length}>
          <div class="settings-help flex flex-wrap gap-x-4 gap-y-1">
            <span>{text("mask_breakdown")}</span>
            <For each={stats().breakdown}>{(item) =>
              <span>{text(item.label)} <strong class="font-medium text-foreground tabular-nums">{item.n.toLocaleString(locale())}</strong></span>
            }</For>
          </div>
        </Show>
        <p class="settings-help">{text("mask_activity_scope")}</p>
      </>}</Show>
    </div>
    <Show when={props.activity}>
      <details class="space-y-3">
        <summary class="settings-field-label cursor-pointer">{text("mask_examples")}</summary>
        <p class="settings-help">{text("mask_example_hint")}</p>
        <For each={examples}>{([label, original, masked]) =>
          <div class="space-y-1">
            <h4 class="text-sm font-medium">{text(label)}</h4>
            <dl class="grid gap-1 md:grid-cols-3 md:gap-3">
              <For each={[["mask_original", original], ["mask_example_model", masked], ["mask_example_restored", original]] as const}>
                {([step, value]) => <div class="flex min-w-0 flex-wrap items-baseline gap-x-2 md:block">
                  <dt class="settings-help">{text(step)}</dt>
                  <dd class="font-mono text-xs [overflow-wrap:anywhere]">{value}</dd>
                </div>}
              </For>
            </dl>
          </div>
        }</For>
      </details>
    </Show>
  </section>
}
