import { Show } from "solid-js"
import { workDeadlineStatus, type WorkControlCopy } from "@/lib/project-work/projectWorkControls"
import { workPriorities, type Work } from "@services/tickets/types"

export function ProjectWorkPlanningRead(props: {
  ticket: Work
  supported: boolean
  asOf: string | null
  copy: WorkControlCopy
  compact?: boolean
}) {
  const provided = () => props.supported || props.ticket.priority !== undefined || props.ticket.expected_completion_at !== undefined
  const priority = () => {
    const value = props.ticket.priority ?? "medium"
    return workPriorities.includes(value) ? props.copy.priorities[value] : props.copy.unsupported
  }
  const deadline = () => props.ticket.expected_completion_at === undefined && props.supported ? null : props.ticket.expected_completion_at
  const status = () => workDeadlineStatus(deadline(), props.asOf, props.ticket.state)
  const unavailable = () => status() === "invalid" ? props.copy.deadlineInvalid
    : status() === "unset" ? props.copy.deadlineUnset : props.copy.deadlineUnknown
  const time = () => status() !== "invalid" ? deadline() : null

  return (
    <Show when={provided()}>
      <span class={["flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-1 text-xs text-muted-foreground wrap-anywhere", { "mt-1.5": props.compact }]}
        data-deadline-status={status()}>
        <span>{props.copy.priority}: {priority()}</span>
        <Show when={time()} fallback={
          <Show when={!props.compact || status() === "invalid"}><span>{unavailable()}</span></Show>
        }>{(value) => (
          <span>{props.copy.desiredDeadline}: <time datetime={value()} title={value()} class="tabular-nums">
            <span class="whitespace-nowrap">{value().slice(0, 10)}</span><wbr />
            <span class="whitespace-nowrap">{value().slice(10, 19)}</span><wbr />{value().slice(19)}
          </time></span>
        )}</Show>
        <Show when={status() === "overdue"}><span class="font-medium text-destructive">{props.copy.overdueOnly}</span></Show>
      </span>
    </Show>
  )
}
