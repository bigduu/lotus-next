import { cleanup, computed, effect, lifecycle, signal, Text, untracked, View } from "nsh"
import { Button, Card, focusRing, IconButton, typography } from "../lotus-kit"
import { states } from "../../src/lib/project-work/patrolEvidence"
import { text as tr } from "./preferences"
import { supervisorLabels } from "./SupervisorLabels"
import { projectErrorKey } from "./ProjectService"
import { projectText, type ProjectMessage } from "./locales/project"
import { accessDenied, readProjectPatrol, type ProjectPatrolReport, type PatrolSelection } from "./ProjectPatrol"
import { attemptFacts, runtimeFacts, checkpointFacts, type Facts } from "./ProjectPatrolFacts"

function Fields(p: { rows: Facts }) {
  return (
    <View selectable class="gap-2">
      <Each of={p.rows} key={row => row[0]}>
        {row => (
          <View class="gap-0.5">
            <Text class={typography.muted}>{tr(row()[0])}</Text>
            <Text class={typography.body} testID={"fact-" + row()[0]}>{String(row()[1])}</Text>
          </View>
        )}
      </Each>
    </View>
  )
}

type Props = { selection: PatrolSelection; allowed(): boolean; revoke(): void }

export function ProjectPatrolPanel(p: Props) {
  const open = signal(false), pending = signal(false), revision = signal(0), error = signal<ProjectMessage>("")
  const report = signal<ProjectPatrolReport | undefined>(undefined)
  const ready = () => p.allowed() && lifecycle() !== "background"
  effect(() => {
    const visible = open(), allowed = ready(), version = revision()
    report.set(undefined)
    error.set("")
    pending.set(false)
    if (!allowed) {
      open.set(false)
      return
    }
    if (!visible) return
    const request = new AbortController()
    const selection = p.selection
    const current = () => !request.signal.aborted && ready() && open() && revision() === version
    cleanup(() => request.abort())
    pending.set(true)
    untracked(() => {
      void readProjectPatrol(selection, current, request.signal).then(result => {
        if (current()) report.set(result)
      }).catch(failure => {
        if (!current()) return
        if (accessDenied(failure)) {
          request.abort()
          p.revoke()
          return
        }
        error.set(projectErrorKey(failure))
      }).finally(() => { if (current()) pending.set(false) })
    })
  })
  const title = () => tr("assignment_health_runtime_title") + " · " + tr("patrol_status_heading")
  return (
    <Card>
      <View class="flex-row items-center gap-1">
        <View testID="patrol-toggle" accessible focusable role="button" focusStyle={focusRing()}
          class="min-h-9 flex-1 flex-row gap-2 items-center rounded-lg px-2 py-1 hover:bg-accent"
          accessibilityLabel={title()} accessibilityState={{ expanded: open() }} disabled={!ready()}
          onPress={() => { if (ready()) open.set(!open()) }}>
          <Text class={typography.muted}>{open() ? "⌄" : "›"}</Text>
          <Text class="flex-1 text-sm font-medium text-foreground">{title()}</Text>
        </View>
        <If when={open()}>
          <IconButton id="patrol-refresh" icon="refresh" label={supervisorLabels.refresh} disabled={!ready() || pending()}
            onPress={() => revision.update(n => n + 1)} />
        </If>
      </View>
      <If when={!ready()}>
        <Text testID="patrol-offline" class={typography.muted}>{tr("assignment_health_stale_hint")}</Text>
      </If>
      <If when={open() && ready()}>
        <If when={pending()}><Text class={typography.muted}>{tr("loading_4927a53b")}</Text></If>
        <If when={!!error()}>
          <Text testID="patrol-error" class={typography.muted}>
            {error() === "unsupported" ? tr("assignment_health_unsupported") : error() === "conflict" || error() === "invalid"
              ? tr("assignment_health_stale_hint") : projectText(error())}
          </Text>
        </If>
        <If when={!!report()}>
          <Report data={report()!} ticket={p.selection.ticket} />
        </If>
      </If>
    </Card>
  )
}

function Report(p: { data: ProjectPatrolReport; ticket: PatrolSelection["ticket"] }) {
  const data = p.data
  const live = computed(() => runtimeFacts(p.ticket, data))
  const saved = computed(() => checkpointFacts(data))
  const attempt = computed(() => data.owner.attempt ? attemptFacts(data.owner.attempt) : [])
  const prior = signal(-1)
  const historical = computed(() => prior() < 0 ? [] : attemptFacts(data.history[prior()]))
  return (
    <View testID="patrol-report" class="gap-2">
      <Text class={typography.subtitle}>{tr("assignment_health_current_executor")}</Text>
      <Text class={typography.body}>{tr(data.owner.status === "confirmed" ? "assignment_health_confirmed"
        : data.owner.status === "none" ? "assignment_health_no_current_executor" : "assignment_health_owner_unknown")}</Text>
      <If when={data.owner.status === "none"}>
        <Text class={typography.muted}>{tr("assignment_health_no_current_hint")}</Text>
      </If>
      <If when={!data.owner.attempt && !!p.ticket.active_assignment}>
        <Text class={typography.muted}>{tr("assignment_health_assignment") + " · " + p.ticket.active_assignment}</Text>
      </If>
      <Fields rows={attempt()} />
      <Text class={typography.subtitle}>{tr("assignment_health_runtime_title")}</Text>
      <Text class={typography.muted}>{tr("assignment_health_runtime_snapshot")}</Text>
      <If when={data.observation.status === "unavailable"}>
        <Text class={typography.muted}>{tr("assignment_health_runtime_unavailable")}</Text>
      </If>
      <Fields rows={live()} />
      <If when={data.observation.status === "sample" && data.observation.facts.outcomeUnknown}>
        <Text class={typography.muted}>{tr("assignment_health_outcome_unknown")}</Text>
      </If>
      <Text class={typography.muted}>{tr("assignment_health_heartbeat_hint")}</Text>
      <View class="gap-2 border-t border-border pt-3">
        <Text class={typography.subtitle}>{tr("patrol_status_heading")}</Text>
        <Text class={typography.body} testID="patrol-state">{tr(states[data.patrol.status])}</Text>
        <Text class={typography.muted}>{tr("patrol_status_hint")}</Text>
        <If when={!!saved().cursor}>
          <Text class={typography.muted}>{saved().cursor}</Text>
          <Text class={typography.body} testID="patrol-revision">{saved().revision}</Text>
        </If>
        <Fields rows={saved().rows} />
        <Each of={saved().notes}>{line => <Text class={typography.muted}>{line()}</Text>}</Each>
      </View>
      <If when={data.history.length > 0}>
        <Button compact id="patrol-history" label={(prior() < 0 ? tr("assignment_health_history") : tr("collapse_afd4b783"))
          + " · " + data.history.length} onPress={() => prior.set(prior() < 0 ? 0 : -1)} />
        <If when={prior() >= 0}>
          <Text class={typography.subtitle}>{tr("assignment_health_history")}</Text>
          <View class="flex-row flex-wrap items-center gap-2">
            <Button compact id="patrol-previous" label={tr("subagent_previous_page")} disabled={prior() < 1}
              onPress={() => prior.update(n => n - 1)} />
            <Text class={typography.muted}>{(prior() + 1) + " / " + data.history.length}</Text>
            <Button compact id="patrol-next" label={tr("subagent_next_page")} disabled={prior() + 1 >= data.history.length}
              onPress={() => prior.update(n => n + 1)} />
          </View>
          <Fields rows={historical()} />
        </If>
      </If>
    </View>
  )
}
