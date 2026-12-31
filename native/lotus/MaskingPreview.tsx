import { computed, Text, View } from "nsh"
import { Button, Card, TextField, ToggleRow } from "../lotus-kit"
import { illustrateLiterals } from "../../src/services/masking/rules"
import { enabledCount } from "../../src/services/masking/presets"
import type { MaskController } from "./MaskingController"
import { actionLabel, categoryLabel } from "./MaskingPresets"
import { held, maskRoles, mt } from "./MaskingLabels"
import { text } from "./preferences"

export function MaskingPreview(props: { page: MaskController; base: string }) {
  const c = props.page
  const local = computed(() => {
    if (!c.sample()) return ""
    const parts = illustrateLiterals(c.draft().rules, c.sample())
    return Array.isArray(parts) ? parts.join("[MASKED]") : text(parts)
  })
  const explanation = () => {
    const value = c.result()
    if (!value) return ""
    const parts = []
    if (value.hold) parts.push(held(value.hold, c.media(), c.presets().strict))
    else if (!enabledCount(c.presets()) && !c.draft().rules.some(rule => rule.enabled)) parts.push(text("mask_no_rules"))
    else if (value.replacements) parts.push(mt("mask_checked", { n: value.replacements }))
    else parts.push(text("mask_no_replacements"))
    for (const item of value.checks ?? [])
      parts.push(mt("mask_category_hits", { name: categoryLabel(item.category), n: item.count, action: actionLabel(item.action) }))
    if (value.roles) parts.push(maskRoles(value.roles))
    if (!value.matches || c.changed()) parts.push(text("mask_only_draft"))
    return parts.join("\n")
  }
  return (
    <Card>
      <Text class="text-sm text-foreground">{mt("mask_check_scope", { host: props.base })}</Text>
      <TextField multiline verbatim testID="mask-sample" value={c.sample()} placeholder={text("mask_enter_sample")}
        accessibilityLabel={text("mask_original")} disabled={c.busy()} onChange={e => c.setSample(e.value)} />
      <If when={!!c.policy()}>
        <ToggleRow id="mask-media" label={text("mask_media_test")} value={c.media()} disabled={c.busy()} change={c.setMedia} />
        <Text class="text-xs text-muted-foreground">{text(c.media() ? "mask_unchecked_pixels" : "mask_preset_scope")}</Text>
      </If>
      <View class="flex-row flex-wrap gap-2">
        <Button compact id="mask-try" label={text("mask_try")} disabled={c.busy()}
          onPress={() => c.setSample(text(c.policy() ? "mask_preset_sample" : "mask_sample"))} />
        <Button compact id="mask-preview" label={text(c.answer() === "checking" ? "mask_checking" : "mask_check")}
          disabled={!c.canPreview()} onPress={c.preview} />
      </View>
      <If when={c.tooLong()}><Text class="text-xs text-destructive">{text("mask_too_large")}</Text></If>
      <If when={!!c.editor()}><Text class="text-xs text-muted-foreground">{text("mask_add_first")}</Text></If>
      <If when={c.answer() === "failed"}><Text class="text-xs text-destructive">{text("mask_check_failed")}</Text></If>
      <If when={!!c.result()}>
        <View testID="mask-result" class="gap-1">
          <Text class="text-sm font-semibold text-foreground">{text("mask_host_result")}</Text>
          <Text class="text-sm text-foreground">{explanation()}</Text>
          <If when={!!c.result()?.text}>
            <Text class="text-xs text-muted-foreground">{text("mask_output")}</Text>
            <View selectable><Text class="text-sm text-foreground">{c.result()?.text}</Text></View>
            <If when={!!c.policy()}><Text class="text-xs text-muted-foreground">{text("mask_placeholder_preview")}</Text></If>
          </If>
        </View>
      </If>
      <If when={!!local() && !c.tooLong()}>
        <Text class="text-xs text-muted-foreground">{text("mask_local_example")}</Text>
        <Text class="text-sm text-foreground">{local()}</Text>
      </If>
      <If when={!c.policy()}><Text class="text-xs text-muted-foreground">{text("mask_media")}</Text></If>
    </Card>
  )
}
