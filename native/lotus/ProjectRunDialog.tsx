import { computed, Scroll, signal, Text, View, windowSize } from "nsh"
import { Modal, SelectField, ToggleRow } from "../lotus-kit"
import { projectText } from "./locales/project"
import { text } from "./preferences"
import type { RunChoice, RunOptions } from "./ProjectRun"

export function ProjectRunDialog(props: {
  plan: RunOptions
  title: string
  disabled: boolean
  cancel(): void
  submit(choice: RunChoice): void
}) {
  const plan = props.plan, coding = signal(false)
  const available = plan.coding_available === true
  const path = signal(available && plan.worktrees.length === 1 ? plan.worktrees[0].worktree : "")
  const section = signal(available && plan.sections.length === 1 ? plan.sections[0].id : "")
  const tree = computed(() => plan.worktrees.find(t => t.worktree === path()))
  const blocked = () => props.disabled || !tree() || (!!plan.sections.length && !section())
  const caption = () => text("project_coding_target")
    .replace(/{{(project|revision|ticket|record)}}/g, (_, key: string) =>
      String(key === "project" ? plan.target.project_id : key === "revision" ? plan.project_revision :
        key === "ticket" ? plan.target.work_id : plan.target.record_revision))
  return (
    <Modal title={projectText("run")} cancel={props.cancel} compact={windowSize().width < 460}
      action={coding() ? text("project_coding_confirm") : projectText("run")}
      disabled={blocked()} danger={coding()}
      confirm={() => {
        if (!blocked()) props.submit({ plan, path: path(), section: section(), coding: coding() })
      }}>
      <Scroll class="shrink" style={{ maxHeight: Math.max(80, windowSize().height * 0.92 - 170) }}>
        <View class="gap-3">
          <Text class="text-sm font-medium text-foreground">{props.title}</Text>
          <Text class="text-sm text-muted-foreground">{projectText("runHint")}</Text>
          <SelectField id="work-tree" label={projectText("tree")} placeholder={projectText("pickTree")}
            options={plan.worktrees.map(t => ({ value: t.worktree, label: t.branch + " · " + t.worktree }))}
            value={path()} searchable onChange={value => { coding.set(false); path.set(value) }} />
          <If when={!!plan.sections.length}>
            <SelectField id="work-section" label={text("org_plan_group")} placeholder={projectText("pickSection")}
              options={plan.sections.map(s => ({ value: s.id, label: s.name }))}
              value={section()} onChange={value => { coding.set(false); section.set(value) }} />
          </If>
          <If when={available && !!tree()}>
            <View class="rounded-lg border border-border bg-card p-3 gap-2">
              <View selectable class="gap-1">
                <Text class="text-sm font-medium text-foreground">{caption()}</Text>
                <Text class="font-mono text-xs text-foreground">{tree()?.worktree}</Text>
                <Text class="font-mono text-xs text-foreground">{tree()?.branch}</Text>
                <Text class="font-mono text-xs text-foreground">{"HEAD"}</Text>
                <Text class="font-mono text-xs text-foreground">{tree()?.head}</Text>
              </View>
              <Text class="text-sm text-muted-foreground">{text("project_coding_scope")}</Text>
              <ToggleRow id="work-coding" label={text("project_coding_allow")} leading
                value={coding()} disabled={blocked()} change={value => { if (!blocked()) coding.set(value) }} />
            </View>
          </If>
        </View>
      </Scroll>
    </Modal>
  )
}
