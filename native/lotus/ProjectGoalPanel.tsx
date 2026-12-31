import { Scroll, Text, View, signal, windowSize, type ScrollRef } from "nsh"
import { Button, Checkbox, DialogFrame, getKitLabels, Icon, IconButton, TextField } from "../lotus-kit"
import type { GoalAction, ProjectGoal, ProjectGoals } from "../../src/services/project/goalProtocol"
import { createGoalController, goalFields, type GoalScope } from "./ProjectGoalController"
import { GoalDetails } from "./ProjectGoalDetails"
import { ProjectTicketPlan } from "./ProjectTicketPlan"
import { createReportFocus } from "./ProjectReportFocus"
import { ProjectReportList } from "./ProjectReportList"
import { localize, text as t } from "./preferences"

type Controls = {
  scope: GoalScope
  data: ProjectGoals
  disabled: boolean
  readOnly: boolean
  openTicket: (id: string) => void
  apply: (action: GoalAction) => void
}
const body = "text-sm leading-5 text-foreground"
const muted = "text-sm leading-5 text-muted-foreground"
const title = "text-sm font-semibold text-foreground"

function Consent(p: Controls & { proposed?: ProjectGoal }) {
  const draft = signal(p.scope.draft ?? { objective: "", acceptance: "", tickets: "" })
  const manage = signal(false)
  const dispatch = p.data.dispatch_enabled === true
  const fields = () => goalFields(draft())
  const update = (key: keyof ReturnType<typeof draft>, value: string) => {
    if (p.disabled || !p.scope.current() || !p.scope.authorized()) return
    const next = { ...draft(), [key]: value }
    p.scope.draft = next.objective || next.acceptance || next.tickets ? next : undefined
    draft.set(next)
  }
  function submit() {
    const mode = manage() && dispatch ? "manage" : "observe"
    const language = p.scope.language()
    if (p.proposed) p.apply({ action: "approve", id: p.proposed.id, mode, language })
    else {
      const payload = fields()
      if (payload) p.apply({ action: "start", mode, language, ...payload })
    }
  }
  return (
    <View class="gap-3">
      <If when={!p.proposed}>
        <View class="gap-2">
          <Text class={title}>{t("goals_objective")}</Text>
          <TextField testID="goal-input" multiline class="h-16" disabled={p.disabled}
            value={draft().objective} accessibilityLabel={t("goals_objective")} placeholder={t("goals_example")}
            onChange={({ value }) => update("objective", value)} />
          <Text class={title}>{t("goals_acceptance")}</Text>
          <TextField testID="goal-acceptance" multiline class="h-16" disabled={p.disabled}
            value={draft().acceptance} accessibilityLabel={t("goals_acceptance")} placeholder={t("goals_acceptance_example")}
            onChange={({ value }) => update("acceptance", value)} />
          <Text class={title}>{t("goals_tickets")}</Text>
          <TextField testID="goal-tickets" multiline verbatim class="h-16" disabled={p.disabled}
            value={draft().tickets} accessibilityLabel={t("goals_tickets")}
            onChange={({ value }) => update("tickets", value)} />
          <Text class={muted}>{t("goals_ticket_hint")}</Text>
          <If when={!!draft().objective && !!draft().acceptance && !fields()}>
            <Text class="text-sm text-destructive">{t("goals_invalid")}</Text>
          </If>
        </View>
      </If>
      <View class="gap-2 rounded-xl bg-muted p-3">
        <Text class={body}>{t("goals_consent")}</Text>
        <If when={dispatch} else={<Text class={muted}>{t("goals_dispatch_off")}</Text>}>
          <Checkbox id="goal-manage" label={t("goals_opt_in")} checked={manage()} disabled={p.disabled} onChange={manage.set} />
          <Text class={muted}>{t("goals_manage_hint")}</Text>
        </If>
      </View>
      <View class="items-start">
        <Button id="goal-start" label={t(manage() ? "goals_start_manage" : "goals_start_observe")}
          disabled={p.disabled || (!p.proposed && !fields())} variant="primary" onPress={submit} />
      </View>
    </View>
  )
}

function Decisions(p: Controls & { goal: ProjectGoal; paused: boolean }) {
  const { id, status, mode } = p.goal
  const confirm = signal<"complete" | "stop" | undefined>(undefined)
  const resumes = ["paused", "blocked", "failed", "review", "expired"].includes(status)
  const revoked = mode === "manage" && p.data.dispatch_enabled !== true
  return (
    <View class="gap-3">
      <If when={status === "proposed" && !p.paused}><Consent {...p} proposed={p.goal} /></If>
      <If when={revoked && (resumes || status === "active")}>
        <Text class={muted}>{t("goals_dispatch_off")}</Text>
      </If>
      <If when={resumes && !p.paused && !revoked && mode === "manage"}>
        <Text class={muted}>{t("goals_manage_hint")}</Text>
      </If>
      <If when={!!confirm()} else={
        <View class="flex-row flex-wrap gap-2">
          <If when={status === "review"}>
            <Button id="goal-complete" variant="primary" label={t("goals_complete")} disabled={p.disabled}
              onPress={() => confirm.set("complete")} />
          </If>
          <If when={status === "active" || status === "blocked"}>
            <Button id="goal-pause" label={t("followups_pause")} disabled={p.disabled}
              onPress={() => p.apply({ action: "pause", id })} />
          </If>
          <If when={resumes && !p.paused}>
            <Button id="goal-resume" label={t(status === "expired" ? "goals_renew" : "followups_resume")}
              disabled={p.disabled || revoked} onPress={() => p.apply({ action: "resume", id })} />
          </If>
          <Button id="goal-stop" label={t(status === "proposed" ? "goals_discard" : "goals_stop")}
            disabled={p.disabled} onPress={() => confirm.set("stop")} />
        </View>
      }>
        <View class="gap-2 rounded-xl border border-border p-3">
          <Text class={body}>{t(confirm() === "complete" ? "goals_complete_hint" : "goals_stop_hint")}</Text>
          <View class="flex-row flex-wrap gap-2">
            <Button id="goal-cancel" label={t("goals_cancel")} disabled={p.disabled} onPress={() => confirm.set(undefined)} />
            <Button id="goal-confirm" variant={confirm() === "complete" ? "primary" : "danger"}
              label={t(confirm() === "complete" ? "goals_confirm_complete" : "goals_confirm_stop")}
              disabled={p.disabled} onPress={() => { if (confirm()) p.apply({ action: confirm()!, id }) }} />
          </View>
        </View>
      </If>
    </View>
  )
}

function Activity(p: Controls & { paused: boolean }) {
  const { activity, goal } = p.data
  const blocked = p.paused && goal?.status === "active" && goal.mode === "manage" && p.data.dispatch_enabled !== true
  return (
    <View class="gap-2 rounded-xl border border-border p-3">
      <Text class={title}>{t(activity.needs_resume ? "goals_restart" : p.paused ? "goals_paused" : "goals_enabled")}</Text>
      <Text class={muted}>{t(p.paused ? "goals_resume_hint" : "goals_activity_hint")}</Text>
      <If when={p.paused}>
        <Text class={muted}>{t(activity.scan_enabled ? "goals_scan_on" : "goals_scan_off")}</Text>
      </If>
      <If when={blocked}>
        <Text class="text-sm text-destructive">{t("goals_dispatch_off") + " " + t("goals_pause_first")}</Text>
      </If>
      <View class="items-start">
        <Button id="goal-activity" compact label={t(p.paused ? "goals_resume_activity" : "goals_pause_activity")}
          disabled={p.disabled || blocked} variant={p.paused ? "primary" : "outline"}
          onPress={() => p.apply({ action: p.paused ? "resume_activity" : "pause_activity" })} />
      </View>
    </View>
  )
}

function GoalControls(p: Controls) {
  const { goal, activity } = p.data
  const paused = activity.paused || activity.needs_resume
  const ended = goal?.status === "completed" || goal?.status === "stopped"
  const starting = signal(!goal || !!p.scope.draft)
  return (
    <View class="gap-4">
      <If when={p.readOnly}><Text role="status" class="text-sm text-destructive">{t("followups_uncertain")}</Text></If>
      <If when={paused}><Activity {...p} paused /></If>
      <If when={!!goal}>
        <GoalDetails goal={goal!} paused={paused} ended={ended} />
        <ProjectTicketPlan {...p} />
        <If when={!ended}><Decisions {...p} goal={goal!} paused={paused} /></If>
      </If>
      <If when={!paused && (!goal || ended)}>
        <If when={starting()} else={
          <Button id="goal-new" label={t("goals_new")} variant="primary" disabled={p.disabled}
            onPress={() => starting.set(true)} />
        }>
          <Consent {...p} />
        </If>
      </If>
      <If when={!paused}><Activity {...p} paused={false} /></If>
    </View>
  )
}

const lifetime = () => localize(
  "Bamboo 服务退出后，目标检查会停止。重启后请在此恢复。",
  "Checks stop when the Bamboo service exits. Resume them here after a restart.",
  "Bamboo 服務退出後，目標檢查會停止。重新啟動後請在此恢復。",
  "Bamboo サービスが終了すると確認も停止します。再起動後、ここで再開してください。",
  "Les vérifications cessent à l’arrêt du service Bamboo. Reprenez-les ici après le redémarrage.",
  "Bamboo सेवा बंद होने पर जाँच रुक जाती है। फिर से शुरू करने के बाद यहाँ जाँच बहाल करें।",
)

export function ProjectGoalPanel(p: { scope: GoalScope; close: (lost: boolean) => void }) {
  let dismiss: (() => void) | undefined
  return (
    <DialogFrame guardDismiss title={t("goals_title")} onDismiss={() => dismiss?.()} width={832} backdropId="goal-backdrop">
      <ProjectGoalBody scope={p.scope} close={p.close} register={(fn) => { dismiss = fn }} />
    </DialogFrame>
  )
}

export function ProjectGoalBody(p: {
  scope: GoalScope
  close: (lost: boolean) => void
  register: (dismiss: () => void) => void
  back?: () => void
}) {
  const scope = p.scope
  const focus = createReportFocus(false)
  const c = createGoalController(scope, focus.replacing)
  const close = () => { if (!c.writing()) p.close(c.visitLost()) }
  p.register(close)
  let scroll: ScrollRef | undefined
  return (
      <View testID="goal-dialog" class="shrink rounded-2xl border border-border bg-background shadow-xl">
        <View class="flex-row items-center gap-2 border-b border-border px-4 py-3" onFocusIn={() => focus.enter()}>
          <If when={!!p.back}>
            <IconButton id="goal-back" icon="arrowLeft" label={t("goals_reports")} disabled={c.writing() || c.denied()}
              onPress={() => { if (!c.writing() && !c.denied()) p.back?.() }} />
          </If>
          <Icon name="target" size={20} />
          <View class="min-w-0 flex-1">
            <Text class="text-base font-semibold text-foreground">{t("goals_title")}</Text>
            <If when={!c.denied()}>
              <Text class="truncate text-xs text-muted-foreground">{scope.project.name}</Text>
            </If>
          </View>
          <IconButton id="goal-reload" icon="reset" label={t("followups_reload")} disabled={c.busy() || c.denied()} onPress={c.reload} />
          <IconButton id="goal-close" icon="close" label={getKitLabels().close} disabled={c.writing()} onPress={close} />
        </View>
        <Scroll testID="goal-body" ref={(v) => { scroll = v }} class="min-h-0 shrink"
          style={{ maxHeight: Math.max(90, windowSize().height * 0.9 - 76) }}>
          <View class="gap-3 p-4">
            <If when={c.loading()}><Text class={muted}>{t("loading_4927a53b")}</Text></If>
            <If when={c.writing()} else={
              <If when={!!c.notice()}>
                <Text testID="goal-notice" class={c.notice() === "followups_updated" ? muted : "text-sm text-destructive"}>{t(c.notice()!)}</Text>
              </If>
            }>
              <Text class={muted}>{t("followups_saving")}</Text>
            </If>
            <Each of={c.view() ? [c.view()!] : []} key={(v) => v.key}>
              {(v) => (
                <GoalControls scope={scope} data={v().data} readOnly={c.readOnly(v().data)}
                  disabled={c.busy() || c.readOnly(v().data)}
                  openTicket={(id) => c.openTicket(v().data, id, close)}
                  apply={(action) => {
                    scroll?.scrollTo({ y: 0, animated: false })
                    c.apply(v().data, action)
                  }} />
              )}
            </Each>
            <If when={!!c.view()?.data.reports.length}>
              <ProjectReportList focus={focus} reports={c.view()?.data.reports ?? []}
                disabled={c.busy() || (!!c.view() && c.readOnly(c.view()!.data))}
                ack={(ids) => {
                  const source = c.view()?.data
                  if (source) c.apply(source, { action: "ack", ids })
                }} />
            </If>
            <Text class="text-xs leading-4 text-muted-foreground">{lifetime()}</Text>
          </View>
        </Scroll>
      </View>
  )
}
