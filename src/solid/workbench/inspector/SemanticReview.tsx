import { createMemo, For, Show } from "solid-js"
import type { CurrentSummaryReview } from "@services/chat/AgentService"
import { createUiText } from "../../shell/uiText"
import { Button } from "../../ui/button"

const labels = {
  goal_missing: "semantic_goal_missing",
  constraint_missing: "semantic_constraint_missing",
  constraint_conflict: "semantic_constraint_conflict",
  withdrawn_active: "semantic_withdrawn_active",
  task_conflict: "semantic_task_conflict",
  completion_unverified: "semantic_completion_unverified",
} as const

export function SemanticReview(props: {
  report: CurrentSummaryReview; content: string; disabled: boolean; reveal?: (id: string) => void
}) {
  const text = createUiText()
  const summary = createMemo(() => props.content.split("\n"))
  const checked = () => props.report.goals + props.report.constraints + props.report.withdrawn + props.report.tasks
  return <details data-semantic-review="" class="rounded-md border px-3" open={props.report.total > 0}>
    <summary>
      {text("semantic_title")}
      <Show when={props.report.total > 0}>
        <span class="rounded bg-destructive/10 px-2 py-1 text-xs">{text("semantic_flags", { count: props.report.total })}</span>
      </Show>
    </summary>
    <div class="space-y-2 pb-3">
      <p class="text-muted-foreground">{text("semantic_scope", {
        goals: props.report.goals, constraints: props.report.constraints, withdrawn: props.report.withdrawn, tasks: props.report.tasks,
      })}</p>
      <Show when={!props.report.total}>
        <p>{text(checked() ? "semantic_clear" : "semantic_no_data")}</p>
      </Show>
      <Show when={props.report.partial}><p>{text("semantic_partial")}</p></Show>
      <Show when={props.report.total > props.report.findings.length}><p>{text("semantic_limited")}</p></Show>
      <For each={props.report.findings}>{finding =>
        <div class="space-y-1 border-t pt-2" data-semantic-kind={finding.kind}>
          <p class="font-medium">{text(labels[finding.kind])}</p>
          <p class="select-text whitespace-pre-wrap">
            <span class="text-muted-foreground">{text(finding.source ? "semantic_original" : "semantic_task")} · </span>
            {finding.reference}
          </p>
          <Show when={finding.line}>{line =>
            <p class="max-h-24 overflow-auto rounded bg-muted p-2 whitespace-pre-wrap select-text">
              <span class="text-muted-foreground">{text("semantic_line", { number: line() })} · </span>
              {summary()[line() - 1]}
            </p>
          }</Show>
          <Show when={props.reveal && finding.source}>{id =>
            <Button size="sm" variant="outline" disabled={props.disabled}
              onClick={() => props.reveal?.(id())}>{text("summary_history_reveal")}</Button>
          }</Show>
        </div>
      }</For>
      <p class="text-muted-foreground">{text("semantic_hint")}</p>
    </div>
  </details>
}
