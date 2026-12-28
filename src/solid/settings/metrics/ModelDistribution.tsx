import { createMemo, createSignal, For, Show } from "solid-js"
import { ArrowRight } from "@lucide/solid"
import type { ModelMetrics } from "@services/metrics"
import { createUiText } from "../../shell/uiText"
import { Button } from "../../ui/button"
import { createMetricFormatters } from "./format"
import { MetricDialog } from "./MetricDialog"
import { ModelMark } from "./ModelMark"

export function ModelDistribution(props: {
  models: ModelMetrics[]
  day: string | null
  period: string
  onSessions: (model: string) => void
}) {
  const t = createUiText()
  const { exact, compact, share, day } = createMetricFormatters()
  const [selected, setSelected] = createSignal<string | null>(null)
  const ranked = createMemo(() => [...props.models].sort((a, b) => b.tokens.total_tokens - a.tokens.total_tokens))
  const total = createMemo(() => ranked().reduce((sum, item) => sum + item.tokens.total_tokens, 0))
  const active = createMemo(() => ranked().find((item) => item.model === selected()))
  const ratio = (item: ModelMetrics) => total() > 0 ? 100 * item.tokens.total_tokens / total() : 0
  const name = (item: ModelMetrics) => item.model || t("metrics_unknown_model")
  return (
    <>
      <div class="mx-row">
        <h3 class="mx-heading">{t("metrics_models")}</h3>
        <span class="mx-tag">{t("metrics_session_only")}</span>
      </div>
      <Show when={ranked().length} fallback={<p class="mx-caption">{t("no_model_usage_in_this_range_2b5f1863")}</p>}>
        <p class="mx-caption" title={exact(total())}>
          {props.day ? day(props.day) + " · " : ""}{t("metrics_model_total", { v0: compact(total()) })}
        </p>
        <div class="mx-ranking">
          <For each={ranked()}>{(item) => (
            <button type="button" title={name(item)} aria-haspopup="dialog" onClick={() => setSelected(item.model)}>
              <span class="mx-model-line">
                <ModelMark model={item.model} />
                <span>{name(item)}</span>
                <b title={exact(item.tokens.total_tokens)}>{compact(item.tokens.total_tokens)}</b>
                <small>{share(item.tokens.total_tokens, total())}</small>
              </span>
              <span class="mx-track"><span style={{ width: `${ratio(item)}%` }} /></span>
            </button>
          )}</For>
        </div>
      </Show>
      <Show when={active()}>{(item) => (
        <MetricDialog title={t("metrics_model_detail")} onClose={() => setSelected(null)}>
          <div class="mx-model-title">
            <ModelMark model={item().model} size={22} />
            <strong>{name(item())}</strong>
            <span class="mx-tag">{t("metrics_rank", { v0: ranked().indexOf(item()) + 1 })}</span>
          </div>
          <div class="mx-model-summary">
            <div class="mx-ring" style={{ "--mx-part": `${ratio(item())}%` }}>
              <b>{share(item().tokens.total_tokens, total())}</b>
              <small>{t("metrics_token_share")}</small>
            </div>
            <div>
              <small>{t("session_tokens_17dc5fdb")}</small>
              <strong title={exact(item().tokens.total_tokens)}>{compact(item().tokens.total_tokens)}</strong>
              <small>{t("metrics_rounds", { v0: exact(item().rounds) })}</small>
            </div>
          </div>
          <dl class="mx-counts">
            <div><dt>{t("metrics_sessions")}</dt><dd>{exact(item().sessions)}</dd></div>
            <div><dt>{t("tool_calls_a8ca3c13")}</dt><dd>{exact(item().tool_calls)}</dd></div>
            <div><dt>{t("metrics_input")}</dt><dd>{exact(item().tokens.prompt_tokens)}</dd></div>
            <div><dt>{t("metrics_output")}</dt><dd>{exact(item().tokens.completion_tokens)}</dd></div>
          </dl>
          <p class="text-xs text-muted-foreground">{props.day || props.period} · {t("metrics_session_only")}</p>
          <Show when={item().model}>
            <Button class="w-full" onClick={() => { props.onSessions(item().model); setSelected(null) }}>
              {t("metrics_view_sessions")} <ArrowRight />
            </Button>
          </Show>
        </MetricDialog>
      )}</Show>
    </>
  )
}
