import { cleanup, Text, View } from "nsh"
import { focusRing } from "../lotus-kit"
import type { ProjectReport } from "../../src/services/project/goalProtocol"
import { GoalEvidenceView, goalTime } from "./ProjectGoalDetails"
import { freshPress, visibleReports, type ReportFocus } from "./ProjectReportFocus"
import { text as t } from "./preferences"

const labels = {
  progress: "goals_progress", blocked: "goals_blocked", review: "goals_review",
  completed: "followups_status_completed", dispatched: "goals_dispatched", stopped: "goals_stopped",
} as const

type Actions = { focus: ReportFocus; disabled: boolean }
function Action(p: Actions & { id: string; label: string; selected?: boolean; run: () => void }) {
  const key = p.id
  const press = () => { if (!p.disabled) p.run() }
  cleanup(() => p.focus.refs.delete(key))
  // Keep the current tab stop during a write. Native key repeat must never
  // acknowledge a second row after the first one leaves the unread list.
  return (
    <View role="button" accessible focusable testID={"report-" + key}
      accessibilityLabel={p.label} accessibilityState={{ busy: p.disabled, pressed: p.selected }}
      ref={(ref) => p.focus.refs.set(key, ref)} focusStyle={focusRing()}
      onFocus={() => p.focus.enter(key)} onBlur={() => p.focus.blur(key)}
      captureKeys={["enter", "space"]} onKeyDown={(e) => { if (freshPress(e)) press() }}
      onPress={() => {
        if (!p.disabled) {
          p.focus.refs.get(key)?.focus()
          press()
        }
      }} style={{ opacity: p.disabled ? 0.55 : 1 }}
      class={p.selected
        ? "min-h-8 justify-center rounded-lg bg-primary px-3 py-1"
        : "min-h-8 justify-center rounded-lg bg-muted px-3 py-1 hover:bg-accent"}>
      <Text class={p.selected ? "text-sm font-medium text-primary-foreground" : "text-sm font-medium text-foreground"}>
        {p.label}
      </Text>
    </View>
  )
}

type ListProps = Actions & {
  reports: ProjectReport[]
  projectName?: (id: string) => string | undefined
  open?: (id: string) => void
  ack: (ids: string[]) => void
}

export function ProjectReportList(p: ListProps) {
  const filter = p.focus.filter
  const unread = () => p.reports.filter((r) => !r.read)
  const visible = () => visibleReports(p.reports, filter())
  const muted = "text-xs text-muted-foreground"
  return (
    <View class="gap-3">
      <If when={!p.open}><Text class="text-sm font-semibold text-foreground">{t("followups_reports")}</Text></If>
      <View class="flex-row flex-wrap items-center gap-2">
        <Action focus={p.focus} id="all" disabled={p.disabled} selected={filter() === "all"}
          label={t("goals_all_reports") + " · " + p.reports.length} run={() => filter.set("all")} />
        <Action focus={p.focus} id="unread" disabled={p.disabled} selected={filter() === "unread"}
          label={t("goals_unread_only") + " · " + unread().length} run={() => filter.set("unread")} />
        <If when={unread().length > 1}>
          <Action focus={p.focus} id="mark-all" disabled={p.disabled} label={t("followups_read_all")}
            run={() => p.ack(unread().map((r) => r.id))} />
        </If>
      </View>
      <If when={!visible().length}>
        <Text testID="reports-empty" role="status" class="p-4 text-sm text-muted-foreground">
          {t(p.reports.length ? "goals_no_unread" : "goals_no_reports")}
        </Text>
      </If>
      <Each of={visible()} key={(r) => JSON.stringify([r.project_id, r.goal_id, r.id])}>
        {(row) => (
          <View testID={"report-row-" + row().id} class="gap-2 rounded-xl border border-border p-3">
            <If when={!!p.open}>
              <Text class="text-sm font-semibold text-foreground">{p.projectName?.(row().project_id)}</Text>
            </If>
            <View class="flex-row flex-wrap items-center gap-2">
              <If when={!row().read}><View class="size-2 rounded-full bg-primary" /></If>
              <Text class="text-sm font-medium text-foreground">{t(labels[row().kind])}</Text>
              <If when={!!row().origin}>
                <Text class={muted}>{t(row().origin === "manager" ? "goals_manager" : "goals_host")}</Text>
              </If>
              <Text class={muted}>{goalTime(row().created_at)}</Text>
            </View>
            <Text class="text-sm leading-5 text-foreground">{row().text}</Text>
            <Each of={row().evidence ? [row().evidence!] : []} key={(e) => JSON.stringify(e)}>
              {(e) => <GoalEvidenceView id={"report-evidence-" + row().id} evidence={e()} />}
            </Each>
            <If when={!!p.open || !row().read}>
              <View class="flex-row flex-wrap gap-2">
                <If when={!row().read}>
                  <Action focus={p.focus} id={"ack-" + row().id} disabled={p.disabled} label={t("followups_read")}
                    run={() => p.ack([row().id])} />
                </If>
                <If when={!!p.open}>
                  <Action focus={p.focus} id={"open-" + row().id} disabled={p.disabled} label={t("goals_open")}
                    run={() => p.open?.(row().project_id)} />
                </If>
              </View>
            </If>
          </View>
        )}
      </Each>
    </View>
  )
}
