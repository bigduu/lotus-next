import { signal, Text, View } from "nsh"
import { Button, Card, IconButton, Modal } from "../lotus-kit"
import { categories, enabledCount } from "../../src/services/masking/presets"
import { createMaskController, type MaskController, type MaskProps } from "./MaskingController"
import { mt } from "./MaskingLabels"
import { MaskingPresets, actionLabel, categoryLabel } from "./MaskingPresets"
import { MaskingPreview } from "./MaskingPreview"
import { MaskingRules } from "./MaskingRules"
import { text } from "./preferences"
import { catalog } from "./locales/catalog"

function Activity(props: { page: MaskController }) {
  const c = props.page
  const expanded = signal(false)
  const activity = () => c.observed().activity
  const counts = () => {
    const value = activity()
    if (!value) return ""
    return [
      text("mask_replacements") + " · " + value.replacements,
      ...value.breakdown.map(item => text(item.label) + " · " + item.n),
      text("mask_restored_text") + " · " + text("mask_restored") + " " + value.restored_text,
      text("mask_restored_tools") + " · " + text("mask_restored") + " " + value.restored_tool_arguments,
    ].join("\n")
  }
  return (
    <View class="gap-2">
      <View class="flex-row flex-wrap items-center gap-2">
        <If when={!!activity()} else={<Text class="min-w-0 flex-1 text-xs text-muted-foreground">{text("mask_activity_missing")}</Text>}>
          <Button compact id="mask-counts" label={text("mask_activity")} onPress={() => expanded.set(!expanded())} />
          <Text class="min-w-0 flex-1 text-xs text-foreground">
            {activity() ? mt("mask_requests", { n: activity()!.requests }) : ""}
          </Text>
        </If>
        <IconButton id="mask-refresh" icon="refresh" label={text("mask_refresh")} disabled={c.busy()} onPress={c.refresh} />
      </View>
      <If when={expanded() && !!activity()}>
        <Text class="text-sm text-foreground">{counts()}</Text>
        <Text class="text-xs text-muted-foreground">{text("mask_activity_scope")}</Text>
      </If>
    </View>
  )
}

function reviewText(c: MaskController) {
  const { rules, presets } = c.draft()
  const summary = [text("mask_custom") + " · " + rules.filter(rule => rule.enabled).length + "/" + rules.length]
  if (c.policy()) {
    for (const key of categories) {
      const action = presets.actions[key]
      if (action || c.saved()?.presets.actions[key]) summary.push(categoryLabel(key) + " · " + actionLabel(action))
    }
    summary.push(text("mask_strict") + " · " + text(presets.strict ? "enable_action" : "mask_rule_off"))
    if (presets.restore_replies) summary.push(text("mask_restore_replies") + " · " + text("mask_restore_warn"))
    if (presets.restore_file_paths) summary.push(text("mask_restore_file_paths"))
  }
  summary.push(text("mask_local"))
  return summary.join("\n")
}

export function MaskingSettings(props: MaskProps) {
  const c = createMaskController(props)
  const options = signal(false), samples = signal(false)
  const discard = () => c.review() === "discard"
  const applied = () => !!c.policy() && !c.needsReload() && c.observed().runtime.state === "applied"
  return (
    <View class="gap-3">
      <View class="flex-row flex-wrap items-center gap-2">
        <Text class="min-w-0 flex-1 text-base font-semibold text-foreground">{text("keyword_masking_62e701d9")}</Text>
        <If when={props.advanced && !!c.saved()}>
          <Button compact id="mask-publish" variant="primary" label={text("save_a3030bf8")}
            disabled={!c.canPublish()} onPress={() => { if (c.canPublish()) c.review.set("publish") }} />
        </If>
        <IconButton id="catalog-refresh" icon="refresh"
          label={text(c.dirty() ? "settings_discard_reload" : "refresh_aee88743")} disabled={c.busy()} onPress={c.reload} />
      </View>
      <If when={!!c.notice()}>
        <Text testID="catalog-error" class="text-sm text-destructive">
          {c.notice() === "mask_failed" ? catalog("unconfirmed") : c.notice() ? text(c.notice()!) : ""}
        </Text>
      </If>
      <If when={c.needsReload() || c.dirty()}>
        <View class="flex-row flex-wrap items-center gap-2">
          <Text class="min-w-0 flex-1 text-sm font-semibold text-foreground">{text("mask_privacy_draft")}</Text>
          <Button compact id="mask-discard" label={text("settings_discard_reload")} disabled={c.busy()} onPress={c.reload} />
        </View>
      </If>
      <Card>
        <Text class="text-sm font-semibold text-foreground" testID="mask-status">
          {c.title() + (applied() ? " · " + mt("mask_revision_short", { n: c.policy()!.revision }) : "")}
        </Text>
        <Text class="text-xs text-muted-foreground">{props.base}</Text>
        <If when={!!c.saved()}>
          <Text class="text-sm text-foreground">{mt("mask_scope", { saved: c.saved()?.rules.length ?? 0, enabled: c.enabled() })}</Text>
          <If when={!!c.policy()} else={<Text class="text-xs text-muted-foreground">{text("mask_presets_unavailable")}</Text>}>
            <Text class="text-sm text-foreground">{mt("mask_enabled_status", { n: c.saved() ? enabledCount(c.saved()!.presets) : 0 })}</Text>
          </If>
          <Text class="text-xs text-muted-foreground">{text("mask_local")}</Text>
          <Activity page={c} />
        </If>
      </Card>
      <If when={!!c.saved()}>
        <View class="flex-row flex-wrap gap-2">
          <If when={!!c.policy()}>
            <Button compact id="mask-options" label={text("mask_presets")} onPress={() => options.set(!options())} />
          </If>
          <If when={props.advanced} else={<Button compact id="mask-advanced" label={text("mask_open_advanced")} onPress={props.onAdvanced} />}>
            <Button compact id="mask-samples" label={text(c.changed() ? "mask_draft_preview" : "mask_example_preview")}
              onPress={() => samples.set(!samples())} />
          </If>
        </View>
        <If when={!c.valid()}><Text class="text-xs text-destructive">{text("mask_context_invalid")}</Text></If>
        <If when={samples() && props.advanced}><MaskingPreview page={c} base={props.base} /></If>
        <If when={options() && !!c.policy()}><MaskingPresets page={c} editable={props.advanced} /></If>
        <If when={props.advanced}><MaskingRules page={c} /></If>
      </If>
      <If when={!!c.review()}>
        <Modal guardDismiss danger={discard()} title={text(discard() ? "mask_discard" : "keyword_masking_62e701d9")}
          subject={props.base} description={discard() ? text("mask_discard_hint") : reviewText(c)}
          action={text(discard() ? "settings_discard_reload" : "save_a3030bf8")} disabled={c.busy()}
          confirm={c.confirm} cancel={() => { if (!c.busy()) c.review.set(null) }} />
      </If>
    </View>
  )
}
