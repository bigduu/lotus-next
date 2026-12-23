import { createUniqueId, For, Show } from "solid-js"
import { createUiText } from "../../shell/uiText"
import { Select } from "../../ui/select"
import { Switch } from "../../ui/switch"
import { Textarea } from "../../ui/textarea"
import type { Action, Category, Presets } from "./presets"

const groups = [
  ["mask_credentials", "mask_coverage_credential", ["credential_mode"]],
  ["mask_contact", "mask_coverage_contact", ["email", "phone", "username", "person", "address"]],
  ["mask_identity", "mask_coverage_identity", ["china_resident_id"]],
  ["mask_paths", "mask_coverage_paths", ["path"]],
] as const

const restoration = [
  ["restore_replies", "mask_restore_replies", "mask_restore_replies_hint"],
  ["restore_file_paths", "mask_restore_file_paths", "mask_restore_file_paths_hint"],
] as const

const examples: Record<Category, string> = {
  credential_mode: "token=demo-value", email: "demo@example.invalid", phone: "+1 (202) 555-0102",
  person: "Name: Test Person", username: "demo_user", address: "Address: 123 Example Street",
  china_resident_id: "119999200002290015", path: "/Users/demo_user/notes.txt",
}

export function PresetFields(props: {
  draft: Presets
  editable: boolean
  restorationSupported: boolean
  disabled: boolean
  edit: (draft: Presets) => void
}) {
  const text = createUiText()
  const hintId = createUniqueId()
  const choose = (category: Category, value: string) => {
    const actions = { ...props.draft.actions }
    if (value === "off") delete actions[category]
    else if (value === "mask" || value === "warn" || value === "block") actions[category] = value
    props.edit({ ...props.draft, actions })
  }
  const actions: (Action | "off")[] = ["off", "mask", "warn", "block"]
  const names = (field: "accounts" | "folder_names", value: string) =>
    props.edit({ ...props.draft, [field]: value ? value.split("\n") : [] })

  return <>
    <p class="settings-help">{text("mask_detectable")}</p>
    <p class="settings-help">{text("mask_action_help")}</p>
    <For each={groups}>{([title, hint, fields]) =>
      <details class="py-1">
        <summary class="settings-field-label cursor-pointer">
          {text(title)}
          <span class="ml-2 text-xs font-normal text-muted-foreground">
            {text("mask_preset_count", { n: fields.filter((key) => props.draft.actions[key]).length })}
          </span>
        </summary>
        <p class="settings-help my-2">{text(hint)}</p>
        <For each={fields as readonly Category[]}>{(category) =>
          <div class="flex flex-wrap items-center justify-between gap-2 py-1.5">
            <div class="min-w-0 flex-1">
              <p class="settings-field-label">{text(`mask_cat_${category}`)}</p>
              <p class="settings-help font-mono [overflow-wrap:anywhere]">{examples[category]}</p>
            </div>
            <Show when={props.editable} fallback={
              <span class="text-sm">{text(`mask_rule_${props.draft.actions[category] ?? "off"}`)}</span>
            }>
              <Select size="sm" class="w-36" label={text(`mask_cat_${category}`)} disabled={props.disabled}
                value={props.draft.actions[category] ?? "off"} onValueChange={(v) => choose(category, v)}
                options={actions.map((value) => ({ value, label: text(`mask_rule_${value}`) }))} />
            </Show>
          </div>
        }</For>
        <Show when={props.editable && (title === "mask_paths" || (title === "mask_contact" && (props.draft.actions.username || props.draft.accounts.length > 0)))}>
          <label class="block space-y-1 py-2">
            <span class="settings-field-label">{text(title === "mask_paths" ? "mask_folders" : "mask_accounts")}</span>
            <Textarea class="min-h-16 border p-2 text-sm" autocomplete="off" spellcheck={false} disabled={props.disabled}
              value={props.draft[title === "mask_paths" ? "folder_names" : "accounts"].join("\n")}
              onInput={(e) => names(title === "mask_paths" ? "folder_names" : "accounts", e.currentTarget.value)} />
          </label>
          <p class="settings-help">{text("mask_names_hint")}</p>
        </Show>
      </details>
    }</For>
    <div class="flex items-center justify-between gap-3">
      <div><p class="settings-field-label">{text("mask_strict")}</p><p class="settings-help">{text("mask_strict_hint")}</p></div>
      <Switch checked={props.draft.strict} aria-label={text("mask_strict")} disabled={!props.editable || props.disabled}
        onCheckedChange={(strict) => props.edit({ ...props.draft, strict })} />
    </div>
    <Show when={props.restorationSupported}>
      <h3 class="settings-subheading mt-5">{text("mask_restoration")}</h3>
      <p class="settings-help" id={hintId}>{text("mask_restore_scope")}</p>
      <For each={restoration}>{([field, title, hint]) =>
        <div class="flex items-center justify-between gap-3">
          <div><p class="settings-field-label">{text(title)}</p><p class="settings-help" id={hintId + field}>{text(hint)}</p></div>
          <Switch checked={!!props.draft[field]} disabled={!props.editable || props.disabled} aria-label={text(title)}
            aria-describedby={hintId + " " + hintId + field}
            onCheckedChange={(checked) => props.edit({ ...props.draft, [field]: checked })} />
        </div>
      }</For>
    </Show>
  </>
}
