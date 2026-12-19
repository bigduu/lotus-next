import { cleanup, signal, Text, View } from "nsh"
import { Button, Card, typography } from "../lotus-kit"
import { SKILL_CURATOR_ID } from "../../src/services/workflow/proposalProtocol"
import type {
  workflowRunClient,
  WorkflowRunEvent,
  WorkflowRunSnapshot,
  WorkflowStepStatus,
} from "../../src/services/workflow/runProtocol"
import { localize, text } from "./preferences"
import { panelMessage } from "./WorkbenchLabels"
import { safeId, type withPanel } from "./WorkbenchParts"

export const statusLabel = (status: WorkflowStepStatus) => text(`workflow_run_status_${status}`)

type Client = ReturnType<typeof workflowRunClient>
export function createWorkflowHistory(
  io: ReturnType<typeof withPanel>,
  client: Client,
  reviewing: () => boolean,
  initialRunId = "",
) {
  const api = client.workflowRuns
  const sid = io.ref.session
  const runs = signal<WorkflowRunSnapshot[]>([]),
    selected = signal(initialRunId)
  const warning = panelMessage(),
    phases = signal<WorkflowRunEvent[]>([])
  let cursor = 0
  let timer: ReturnType<typeof setTimeout> | undefined
  cleanup(() => clearTimeout(timer))
  function schedule() {
    clearTimeout(timer)
    if (io.alive() && runs().some((run) => !client.isWorkflowRunTerminal(run))) timer = setTimeout(poll, 4500)
  }
  function poll() {
    if (!io.alive()) return
    if (reviewing() || io.pending()) return schedule()
    void io.run(refresh)
  }
  function select(id: string) {
    if (id === selected()) return
    cursor = 0
    phases.set([])
    selected.set(id)
  }
  function newest(previous: WorkflowRunSnapshot | undefined, next: WorkflowRunSnapshot) {
    if (!previous) return next
    if (previous.workflow_id !== next.workflow_id || previous.workflow_revision !== next.workflow_revision)
      throw Error(text("workflow_run_invalid_response"))
    return previous.last_sequence > next.last_sequence ? previous : next
  }
  function adopt(run: WorkflowRunSnapshot) {
    safeId(run.run_id)
    const latest = newest(
      runs().find((item) => item.run_id === run.run_id),
      run,
    )
    runs.set([latest, ...runs().filter((item) => item.run_id !== run.run_id)])
    select(run.run_id)
    schedule()
  }
  async function follow(id: string) {
    safeId(id)
    const [detail, tail] = await Promise.allSettled([api.detail(sid, id), api.events(sid, id, cursor)])
    if (!io.alive() || selected() !== id) return
    if (detail.status === "fulfilled") {
      runs.set(runs().map((run) => (run.run_id === id ? newest(run, detail.value) : run)))
    }
    // The snapshot controls status and cancellation. Events only carry progress.
    if (tail.status === "fulfilled" && tail.value.length) {
      cursor = tail.value[tail.value.length - 1].sequence
      phases.set([...phases(), ...tail.value.filter((event) => event.phase)].slice(-4))
    }
    warning.set(
      detail.status === "rejected" || tail.status === "rejected" ? () => text("workflow_run_unavailable") : "",
    )
  }
  async function refresh() {
    try {
      const list = await api.list(sid)
      if (!io.alive()) return
      const previous = new Map(runs().map((run) => [run.run_id, run]))
      const current = list.map((run) => {
        safeId(run.run_id)
        return newest(previous.get(run.run_id), run)
      })
      runs.set(current)
      const id = selected() || current[0]?.run_id
      if (!id) {
        warning.set("")
        return
      }
      if (!current.some((item) => item.run_id === id)) {
        // Do not silently switch a selected run to a different task.
        cursor = 0
        phases.set([])
        warning.set(() => text("workflow_run_not_found"))
        return
      }
      select(id)
      await follow(id)
    } catch {
      if (io.alive()) warning.set(() => text("workflow_run_unavailable"))
    } finally {
      schedule()
    }
  }
  function choose(id: string) {
    if (io.pending() || reviewing() || !runs().some((item) => item.run_id === id)) return
    select(id)
    void io.run(refresh)
  }
  return { runs, selected, warning, phases, refresh, choose, adopt }
}

export function WorkflowHistory(props: {
  history: ReturnType<typeof createWorkflowHistory>
  busy: boolean
  canReview: boolean
  review: (run: string) => void
  cancel: (run: WorkflowRunSnapshot) => void
}) {
  const h = props.history
  const metric = (title: string, value: number, limit: number | null) =>
    title + "  " + value + (limit === null ? "" : " / " + limit)
  const budget = ({ usage: u, budget: b }: WorkflowRunSnapshot) =>
    [
      metric(text("workflow_run_steps"), u.steps, b.max_steps),
      metric(text("workflow_run_retries"), u.retries, b.max_retries),
      metric(text("workflow_run_agents"), u.agents, b.max_agents),
      text("workflow_run_time_budget") + "  " + b.wall_time_ms / 1000 + localize("s", "s", " 秒", " 秒", " s", " सेकंड"),
      metric(text("workflow_run_tokens"), u.tokens, b.max_tokens),
      u.cost_micros === null
        ? text("workflow_run_cost_unmetered")
        : metric(text("workflow_run_cost_metered"), u.cost_micros, b.max_cost_micros),
    ].join("   ·   ")
  const cause = (run: WorkflowRunSnapshot) =>
    [
      run.suspension ? text(`workflow_run_suspension_${run.suspension}`) : "",
      run.failure ? text(`workflow_run_failure_${run.failure.code}`) : "",
    ]
      .filter(Boolean)
      .join("   ·   ")
  return (
    <View class="gap-2">
      <Text class={typography.subtitle}>{text("workflow_run_history")}</Text>
      <If when={!!h.warning()}>
        <Text testID="workflow-run-warning" class="text-sm text-destructive">
          {h.warning()}
        </Text>
      </If>
      <If when={!h.runs().length && !props.busy && !h.warning()}>
        <Text class={typography.muted}>{text("workflow_run_empty")}</Text>
      </If>
      <Each of={h.runs()} key={(r) => r.run_id}>
        {(r) => (
          <Card variant="panel">
            <Button
              id={"workflow-run-" + r().run_id}
              compact
              label={r().workflow_id + " · r" + r().workflow_revision + " · " + statusLabel(r().status)}
              disabled={props.busy}
              onPress={() => h.choose(r().run_id)}
            />
            <If when={h.selected() === r().run_id}>
              <Text class="font-mono text-xs text-muted-foreground" testID="workflow-run-id">
                {r().run_id}
              </Text>
              <Each of={h.phases()} key={(event) => event.sequence}>
                {(event) => (
                  <Text testID={"workflow-phase-" + event().sequence} class={typography.body}>
                    {"#" + event().sequence + "  " + text(`workflow_run_phase_${event().phase!}`)}
                  </Text>
                )}
              </Each>
              <Text class={typography.muted}>{budget(r())}</Text>
              <If when={!!cause(r())}>
                <Text class="text-sm text-destructive">{cause(r())}</Text>
              </If>
              <Each of={r().steps} key={(s) => s.id}>
                {(s) => (
                  <Text class={typography.body}>
                    {s().id +
                      "   " +
                      statusLabel(s().status) +
                      " · " +
                      text("workflow_run_attempts").replace("{{count}}", String(s().attempts)) +
                      (s().failure ? " · " + text(`workflow_run_failure_${s().failure!.code}`) : "")}
                  </Text>
                )}
              </Each>
              <If when={r().workflow_id === SKILL_CURATOR_ID && props.canReview}>
                <Button
                  id="workflow-review-run"
                  compact
                  label={text("workflow_authoring_review")}
                  disabled={props.busy}
                  onPress={() => props.review(r().run_id)}
                />
              </If>
              <If when={r().can_cancel && !["succeeded", "failed", "cancelled"].includes(r().status)}>
                <Button
                  id={"stop-workflow-" + r().run_id}
                  compact
                  label={text("workflow_run_cancel")}
                  disabled={props.busy}
                  onPress={() => props.cancel(r())}
                />
              </If>
            </If>
          </Card>
        )}
      </Each>
    </View>
  )
}
