import { createMemo, For, Show } from "solid-js"
import type { ForwardEndpointMetrics } from "@services/metrics"
import { createUiText } from "../../shell/uiText"
import { createMetricFormatters, elapsed } from "./format"

export function ForwardEndpointsList(props: { entries: ForwardEndpointMetrics[] }) {
  const t = createUiText()
  const { compact, exact, share } = createMetricFormatters()
  const sorted = createMemo(() => [...props.entries].sort((a, b) => b.requests - a.requests))
  const totals = createMemo(() => props.entries.reduce((sum, item) => ({
    requests: sum.requests + item.requests,
    tokens: sum.tokens + item.tokens.total_tokens,
  }), { requests: 0, tokens: 0 }))

  return (
    <>
      <div class="mx-row">
        <h3 class="mx-heading">{t("forward_endpoints_3e1263a7")}</h3>
        <Show when={sorted().length}>
          <span class="text-xs text-muted-foreground" title={exact(totals().tokens) + " Tokens"}>
            {t("metrics_requests")} {exact(totals().requests)} · {compact(totals().tokens)} Tokens
          </span>
        </Show>
      </div>
      <Show when={sorted().length} fallback={<p class="mx-caption">{t("no_forward_requests_in_this_range_78b60c7c")}</p>}>
        <table class="mx-data mx-endpoints mt-3">
          <thead>
            <tr>
              <th>{t("endpoint_52fff168")}</th>
              <th>{t("metrics_requests")}</th>
              <th>{t("success_rate_47d2ca13")}</th>
              <th>{t("failed_28384d7a")}</th>
              <th>{t("metrics_avg_duration")}</th>
              <th>Tokens</th>
            </tr>
          </thead>
          <tbody>
            <For each={sorted()}>{(item) => (
              <tr title={t("requests_successful_failed_3994db44", {
                v0: item.endpoint, v1: exact(item.requests), v2: exact(item.successful), v3: exact(item.failed),
              })}>
                <td>{item.endpoint}</td>
                <td><span>{t("metrics_requests")}</span>{exact(item.requests)}</td>
                <td><span>{t("success_rate_47d2ca13")}</span>{share(item.successful, item.successful + item.failed)}</td>
                <td class={item.failed ? "text-destructive" : ""}><span>{t("failed_28384d7a")}</span>{exact(item.failed)}</td>
                <td><span>{t("metrics_avg_duration")}</span>{elapsed(item.avg_duration_ms)}</td>
                <td title={exact(item.tokens.total_tokens)}><span>Tokens</span>{compact(item.tokens.total_tokens)}</td>
              </tr>
            )}</For>
          </tbody>
        </table>
      </Show>
    </>
  )
}
