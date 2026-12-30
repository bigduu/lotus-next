import { Text, View, windowSize } from "nsh"
import { Icon, ProgressBar } from "../lotus-kit"
import type { GoalEvidence, ProjectGoal } from "../../src/services/project/goalProtocol"
import { text as t } from "./preferences"

const statuses = {
  active: "followups_status_active", paused: "followups_status_paused", proposed: "followups_status_proposed",
  completed: "followups_status_completed", expired: "followups_status_expired", failed: "followups_status_failed",
  blocked: "goals_blocked", review: "goals_review", stopped: "goals_stopped",
} as const
const reasons = {
  budget: "followups_reason_budget", model: "followups_reason_model", source: "followups_reason_source",
  owner: "followups_reason_owner", permission: "goals_permission", busy: "goals_busy",
  stale: "goals_stale", capacity: "goals_capacity", cooldown: "goals_cooldown", changes: "goals_changes",
} as const

const label = "text-xs font-medium text-muted-foreground"
const body = "text-sm leading-5 text-foreground"
export function goalTime(timestamp: string) {
  return new Date(timestamp).toLocaleString()
}

export function GoalEvidenceView(p: { evidence: GoalEvidence; id: string }) {
  const e = p.evidence
  const verified = () => t("goals_verified")
    .replace("{{total}}", String(e.ticket_count)).replace("{{accepted}}", String(e.accepted_count))
  return (
    <View class="gap-2 rounded-xl bg-muted p-3">
      <View class="flex-row flex-wrap items-center gap-2">
        <Icon name="chart" size={16} />
        <Text class="text-sm font-semibold text-foreground">{t("goals_snapshot")}</Text>
        <Text class={label}>{goalTime(e.observed_at)}</Text>
      </View>
      <Text class={body}>{verified()}</Text>
      <If when={e.ticket_count > 0}>
        <ProgressBar id={p.id} label={verified()} fraction={e.accepted_count / e.ticket_count} />
      </If>
      <View class="flex-row flex-wrap gap-2">
        <Text class={label}>{t("goals_workers").replace("{{workers}}", String(e.worker_count))}</Text>
        <If when={e.pending}><Text class={label}>{t("goals_pending")}</Text></If>
        <If when={e.needs_attention}><Text class="text-xs font-semibold text-foreground">{t("goals_attention")}</Text></If>
      </View>
    </View>
  )
}

function Assessment(p: { goal: ProjectGoal; paused: boolean }) {
  const g = p.goal
  const next = !p.paused && (g.status === "active" || g.status === "blocked") && g.next_check_at
  const reviewing = g.status === "active" && !!g.proposed_plan?.length
  const reason = (g.reason === "changes" && (p.paused || g.status !== "active" || next)) ||
    (reviewing && g.reason === "owner") ? null : g.reason
  return (
    <View class="gap-3">
      <If when={!!g.blocker && !reviewing}>
        <View class="gap-1 rounded-xl border border-border p-3">
          <Text class="text-sm font-semibold text-destructive">{t("goals_blocked")}</Text>
          <Text testID="goal-blocker" class={body}>{g.blocker}</Text>
        </View>
      </If>
      <If when={!!next}>
        <View class="gap-1">
          <Text class="text-sm font-semibold text-foreground">{t("followups_next").replace("{{time}}", goalTime(g.next_check_at!))}</Text>
          <If when={!!g.next_reason}><Text class={body}>{g.next_reason}</Text></If>
        </View>
      </If>
      <If when={!!reason}><Text testID="goal-wait" class={body}>{t(reasons[reason!])}</Text></If>
      <If when={!!g.progress}>
        <View class="gap-1">
          <Text class={label}>{t("goals_manager")}</Text>
          <Text class={body}>{g.progress}</Text>
        </View>
      </If>
      <If when={!!g.steps?.length}>
        <View class="gap-2">
          <Text class={label}>{t("goals_plan")}</Text>
          <Each of={g.steps ?? []} key={(_, i) => i}>
            {(step) => (
              <View class="flex-row items-center gap-2">
                <Icon name={step().status === "done" ? "stageDone" : step().status === "doing" ? "stageDoing" : "stageTodo"} size={15} />
                <Text class="min-w-0 flex-1 text-sm text-foreground">{step().text}</Text>
                <Text class={label}>{t(`goals_step_${step().status}`)}</Text>
              </View>
            )}
          </Each>
        </View>
      </If>
    </View>
  )
}

export function GoalDetails(p: { goal: ProjectGoal; paused: boolean; ended: boolean }) {
  const g = p.goal
  const proposed = g.status === "proposed"
  const wide = () => windowSize().width >= 760 && !proposed
  return (
    <View class="gap-3">
      <Text testID="goal-objective" class="text-xl font-semibold leading-7 text-foreground">{g.objective}</Text>
      <View class="flex-row flex-wrap items-center gap-2">
        <If when={!p.paused || g.status !== "active"}>
          <Text class="rounded-lg bg-muted px-2 py-1 text-xs font-medium text-foreground">{t(statuses[g.status])}</Text>
        </If>
        <If when={!proposed && !p.ended}>
          <Text class={label}>{t(g.mode === "manage" ? "goals_manage" : "goals_observe")}</Text>
        </If>
      </View>
      <View class={wide() ? "flex-row gap-5" : "gap-3"}>
        <If when={!proposed}>
          <View class={wide() ? "min-w-0 flex-1" : ""}><Assessment goal={g} paused={p.paused} /></View>
        </If>
        <View class={wide() ? "min-w-0 flex-1 gap-2" : "gap-2"}>
          <If when={!!g.evidence}><GoalEvidenceView evidence={g.evidence!} id="goal-progress" /></If>
          <Text class={label}>{t("goals_acceptance")}</Text>
          <Text class={body}>{g.acceptance}</Text>
          <Text class={label}>{t("goals_scope")}</Text>
          <Text class={body}>{g.ticket_ids.length ? g.ticket_ids.join(" · ") : t("goals_board")}</Text>
          <If when={!!g.last_check_at}>
            <Text class={label}>{t("followups_last").replace("{{time}}", goalTime(g.last_check_at!))}</Text>
          </If>
          <If when={!!g.expires_at && !p.ended}>
            <Text class={label}>{t("followups_expiry").replace("{{time}}", goalTime(g.expires_at!))}</Text>
          </If>
        </View>
      </View>
    </View>
  )
}
