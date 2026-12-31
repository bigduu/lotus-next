import { Text, View } from "nsh"
import { Card, SelectField, TextField, ToggleRow } from "../lotus-kit"
import { categories, type Action, type Category, type Presets } from "../../src/services/masking/presets"
import type { MaskController } from "./MaskingController"
import { text } from "./preferences"

const options = ["off", "mask", "warn", "block"] as const
const restore = ["restore_replies", "restore_file_paths"] as const
const names = ["accounts", "folder_names"] as const
export const actionLabel = (value?: Action | "off") => text(`mask_rule_${value ?? "off"}`)
export const categoryLabel = (key: Category) => text(`mask_cat_${key}`)
const scope = (key: Category) => key === "credential_mode" ? text("mask_coverage_credential")
  : key === "person" ? text("mask_coverage_contact") : key === "china_resident_id" ? text("mask_coverage_identity")
  : key === "path" ? text("mask_coverage_paths") : ""

export function MaskingPresets(props: { page: MaskController; editable: boolean }) {
  const c = props.page
  const readOnly = () => c.busy() || !props.editable
  function update(value: Partial<Presets>) {
    if (!readOnly()) c.setPresets({ ...c.presets(), ...value })
  }
  function choose(key: Category, action: string) {
    const actions = { ...c.presets().actions }
    if (action === "off") delete actions[key]
    else if (action === "mask" || action === "warn" || action === "block") actions[key] = action
    update({ actions })
  }
  return (
    <Card>
      <ToggleRow id="mask-strict" label={text("mask_strict")} value={c.presets().strict} disabled={readOnly()}
        change={strict => update({ strict })} />
      <Text class="text-xs text-muted-foreground">{text("mask_strict_hint")}</Text>
      <If when={c.restoration()}>
        <Text class="text-sm font-semibold text-foreground">{text("mask_restoration")}</Text>
        <Each of={restore} key={field => field}>
          {field => (
            <View class="gap-1">
              <ToggleRow id={"mask-" + field()} label={text(`mask_${field()}`)} disabled={readOnly()}
                value={!!c.presets()[field()]} change={value => update({ [field()]: value })} />
              <Text class="text-xs text-muted-foreground">{text(`mask_${field()}_hint`)}</Text>
            </View>
          )}
        </Each>
        <Text class="text-xs text-muted-foreground">{text("mask_restore_scope")}</Text>
      </If>
      <Text class="text-sm font-semibold text-foreground">{text("mask_presets")}</Text>
      <Text class="text-xs text-muted-foreground">{text("mask_action_help") + " " + text("mask_detectable")}</Text>
      <Each of={categories} key={field => field}>
        {field => (
          <View class="gap-1">
            <If when={!!scope(field())}><Text class="text-xs text-muted-foreground">{scope(field())}</Text></If>
            <Text class="text-sm text-foreground">{categoryLabel(field())}</Text>
            <If when={props.editable} else={<Text class="text-sm text-muted-foreground">{actionLabel(c.presets().actions[field()])}</Text>}>
              <SelectField compact id={"mask-rule-" + field()} label={categoryLabel(field())}
                value={c.presets().actions[field()] ?? "off"} disabled={readOnly()}
                options={options.map(value => ({ value, label: actionLabel(value) }))} onChange={value => choose(field(), value)} />
            </If>
          </View>
        )}
      </Each>
      <If when={props.editable}>
        <Each of={names} key={field => field}>
          {field => (
            <View class="gap-1">
              <Text class="text-sm text-foreground">{text(field() === "accounts" ? "mask_accounts" : "mask_folders")}</Text>
              <TextField multiline verbatim testID={"mask-" + field()} value={c.presets()[field()].join("\n")}
                accessibilityLabel={text(field() === "accounts" ? "mask_accounts" : "mask_folders")} disabled={readOnly()}
                onChange={e => update({ [field()]: e.value ? e.value.split("\n") : [] })} />
            </View>
          )}
        </Each>
        <Text class="text-xs text-muted-foreground">{text("mask_names_hint")}</Text>
      </If>
    </Card>
  )
}
