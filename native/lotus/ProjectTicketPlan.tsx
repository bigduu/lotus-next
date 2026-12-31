import { cleanup, signal, Text, View } from "nsh"
import { Button } from "../lotus-kit"
import { canDecidePlan, type GoalAction, type ProjectGoals } from "../../src/services/project/goalProtocol"
import { planText as plan } from "./locales/goalPlan"
import { text as t } from "./preferences"

const title = "text-sm font-semibold text-foreground"
const body = "text-sm leading-5 text-foreground"
const muted = "text-sm leading-5 text-muted-foreground"
type Decision = "approve_plan" | "reject_plan"
type Props = {
  data: ProjectGoals
  disabled: boolean
  readOnly: boolean
  apply: (action: GoalAction) => void
  openTicket: (id: string) => void
}

function PlanDecision(p: Props) {
  const g = p.data.goal!
  const choice = signal<Decision | undefined>(undefined)
  const eligible = signal(canDecidePlan(p.data))
  // The dialog can outlive both the proposal and the maximum timer interval.
  let timer: ReturnType<typeof setTimeout>
  function expire() {
    const remaining = Date.parse(g.expires_at!) - Date.now()
    if (remaining <= 0) eligible.set(false)
    else timer = setTimeout(expire, Math.min(remaining, 2147483647))
  }
  if (eligible()) {
    expire()
    cleanup(() => clearTimeout(timer))
  }
  const approve = () => plan.goals_create_tickets().replace("{{total}}", String(g.proposed_plan!.length))
  function confirm() {
    const action = choice()
    if (action && !p.disabled && canDecidePlan(p.data)) p.apply({ action, id: g.id })
  }
  return (
    <If when={eligible() && !p.readOnly}>
      <View class="gap-2">
        <Text class={muted}>{plan.goals_ticket_hint_approval()}</Text>
        <If when={!!choice()} else={
          <View class="flex-row flex-wrap gap-2">
            <Button id="plan-approve" compact variant="primary" label={approve()}
              disabled={p.disabled} onPress={() => choice.set("approve_plan")} />
            <Button id="plan-reject" compact label={plan.goals_reject_plan()}
              disabled={p.disabled} onPress={() => choice.set("reject_plan")} />
          </View>
        }>
          <Text class={title}>{choice() === "approve_plan" ? approve() : plan.goals_reject_plan()}</Text>
          <View class="flex-row flex-wrap gap-2">
            <Button id="plan-cancel" compact label={t("goals_cancel")} disabled={p.disabled}
              onPress={() => choice.set(undefined)} />
            <Button id="plan-confirm" compact label={t("confirm_36f33ada")} disabled={p.disabled}
              variant={choice() === "approve_plan" ? "primary" : "danger"}
              onPress={confirm} />
          </View>
        </If>
      </View>
    </If>
  )
}

export function ProjectTicketPlan(p: Props) {
  const g = p.data.goal!
  const proposed = g.proposed_plan && g.status !== "stopped" && g.status !== "completed"
  return (
    <>
      <If when={!!proposed}>
        <View testID="goal-plan" class="gap-3 rounded-xl border border-border p-3">
          <Text class="text-base font-semibold text-foreground">{plan.goals_ticket_plan()}</Text>
          <Each of={g.proposed_plan ?? []} key={(_, i) => i}>
            {(item, index) => (
              <View class="gap-1 border-t border-border pt-2">
                <Text class={title}>{index() + 1 + ". " + item().title}</Text>
                <If when={!!item().depends_on.length}>
                  <Text class={muted}>{plan.goals_requires().replace("{{items}}",
                    item().depends_on.map((n) => "#" + n).join(", "))}</Text>
                </If>
                <Text class={body}>{item().objective}</Text>
                <Text class="text-xs font-medium text-muted-foreground">{t("goals_acceptance")}</Text>
                <Text class={body}>{item().acceptance}</Text>
              </View>
            )}
          </Each>
          <PlanDecision {...p} />
        </View>
      </If>
      <If when={!!g.planned_tickets}>
        <View testID="goal-cards" class="gap-2 rounded-xl border border-border p-3">
          <Text class={title}>{plan.goals_created_tickets()}</Text>
          <Each of={g.planned_tickets ?? []} key={(id) => id}>
            {(id, index) => (
              <View class="flex-row flex-wrap items-center gap-2">
                <Button id={"plan-open-" + (index() + 1)} compact disabled={p.disabled}
                  label={plan.goals_open_ticket().replace("{{index}}", String(index() + 1))}
                  onPress={() => p.openTicket(id())} />
                <Text class={muted}>{id()}</Text>
              </View>
            )}
          </Each>
        </View>
      </If>
    </>
  )
}
