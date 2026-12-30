import { effect, Scroll, signal, Text, View, windowSize } from "nsh"
import { DialogFrame, getKitLabels, Icon, IconButton } from "../lotus-kit"
import { type GoalDraft, type GoalScope, type GoalVisit } from "./ProjectGoalController"
import { ProjectGoalBody } from "./ProjectGoalPanel"
import { createReportFocus, type Filter } from "./ProjectReportFocus"
import { ProjectReportList } from "./ProjectReportList"
import { createInbox, sameProject } from "./ProjectReportsController"
import type { ProjectSummary } from "./ProjectService"
import { text as t } from "./preferences"

type Props = { scope: GoalVisit; close: (lost: boolean) => void }
type Drafts = Map<string, { project: ProjectSummary; draft: GoalDraft }>

function Inbox(p: Props & {
  register: (dismiss: () => void) => void
  navigate: (project: ProjectSummary, filter: Filter) => void
  filter: Filter
  drafts: Drafts
}) {
  const focus = createReportFocus(true, p.filter)
  const c = createInbox(p.scope, focus.replacing)
  const close = () => { if (!c.writing()) p.close(c.denied()) }
  p.register(close)
  effect(() => {
    const data = c.view()?.data
    if (!data) return
    for (const [id, entry] of p.drafts) {
      if (!sameProject(entry.project, data.projects.get(id))) p.drafts.delete(id)
    }
  })
  const muted = "text-sm text-muted-foreground"
  return (
    <View testID="reports-dialog" class="shrink rounded-2xl border border-border bg-background shadow-xl">
      <View class="flex-row items-center gap-2 border-b border-border px-4 py-3" onFocusIn={() => focus.enter()}>
        <Icon name="list" size={20} />
        <View class="min-w-0 flex-1">
          <Text class="text-base font-semibold text-foreground">{t("goals_reports")}</Text>
          <Text class="text-xs text-muted-foreground">{t("goals_reports_hint")}</Text>
        </View>
        <IconButton id="reports-reload" icon="reset" label={t("followups_reload")}
          disabled={c.busy() || c.denied()} onPress={c.reload} />
        <IconButton id="reports-close" icon="close" label={getKitLabels().close} disabled={c.writing()} onPress={close} />
      </View>
      <Scroll testID="reports-body" class="min-h-0 shrink"
        style={{ maxHeight: Math.max(90, windowSize().height * 0.9 - 100) }}>
        <View class="gap-3 p-4">
          <If when={c.loading()}><Text class={muted}>{t("loading_4927a53b")}</Text></If>
          <If when={c.writing()} else={
            <If when={!!c.notice()}>
              <Text role="status" testID="reports-notice" class={c.notice() === "followups_updated" ? muted : "text-sm text-destructive"}>
                {t(c.notice()!)}
              </Text>
            </If>
          }>
            <Text class={muted}>{t("followups_saving")}</Text>
          </If>
          <If when={!!c.view()}>
            <ProjectReportList focus={focus} reports={c.view()?.data.reports ?? []}
              disabled={c.busy()} projectName={(id) => c.view()?.data.projects.get(id)?.name}
              open={(id) => {
                const project = c.view()?.data.projects.get(id)
                if (project && !c.busy() && p.scope.current()) p.navigate(project, focus.filter())
              }}
              ack={(ids) => {
                const data = c.view()?.data
                if (data) c.apply(data, { action: "ack", ids })
              }} />
          </If>
        </View>
      </Scroll>
    </View>
  )
}

// The inbox and project share a single dialog and a single active request
// scope. Returning mounts a fresh inbox and verifies membership again.
export function ProjectReportsPanel(p: Props) {
  const scope = p.scope
  const selected = signal<GoalScope | undefined>(undefined)
  const drafts: Drafts = new Map()
  let filter: Filter = "all"
  let dismiss: (() => void) | undefined
  const register = (fn: () => void) => { dismiss = fn }
  effect(() => {
    if (!scope.authorized()) drafts.clear()
  })
  function navigate(project: ProjectSummary, selectedFilter: Filter) {
    if (!scope.current() || !scope.authorized()) return
    filter = selectedFilter
    const entry = drafts.get(project.id)
    selected.set({
      ...scope, project, draft: sameProject(project, entry?.project) ? entry?.draft : undefined,
      current: () => scope.current() && selected()?.project === project,
    })
  }
  function back() {
    const visit = selected()
    if (!visit?.current() || !visit.authorized()) return
    const { project, draft } = visit
    if (draft) drafts.set(project.id, { project, draft })
    else drafts.delete(project.id)
    selected.set(undefined)
  }
  return (
    <DialogFrame guardDismiss title={t(selected() ? "goals_title" : "goals_reports")} onDismiss={() => dismiss?.()}
      width={832} backdropId="reports-backdrop">
      <If when={!!selected()} else={
        <Inbox scope={scope} close={p.close} navigate={navigate} register={register} filter={filter} drafts={drafts} />
      }>
        <ProjectGoalBody scope={selected()!} close={p.close} register={register} back={back} />
      </If>
    </DialogFrame>
  )
}
