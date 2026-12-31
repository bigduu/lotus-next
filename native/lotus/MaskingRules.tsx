import { signal, Text, View } from "nsh"
import { Button, Card, SelectField, TextField, ToggleRow } from "../lotus-kit"
import type { MaskController } from "./MaskingController"
import { mt } from "./MaskingLabels"
import { catalog } from "./locales/catalog"
import { localize, text } from "./preferences"

const title = (index: number) => catalog("ruleName") + " " + (index + 1)
const keep = () => localize("留空保留匹配内容", "Leave blank to keep the pattern", "留空保留比對內容",
  "空欄なら現在のパターンを保持", "Laisser vide pour conserver le motif", "पैटर्न बनाए रखने के लिए खाली छोड़ें")

export function MaskingRules(props: { page: MaskController }) {
  const c = props.page, limit = signal(20), selected = signal(-1)
  const editing = () => (c.editor()?.index ?? -1) >= 0
  const update = (patch: Partial<NonNullable<ReturnType<typeof c.editor>>>) =>
    c.editor.update(value => value && !c.busy() ? { ...value, ...patch } : value)
  return (
    <Card>
      <View class="flex-row flex-wrap items-center gap-2">
        <Text class="min-w-0 flex-1 text-sm font-semibold text-foreground">{text("mask_custom")}</Text>
        <Button compact id="catalog-add" label={catalog("newRule")} disabled={c.busy() || !!c.editor()}
          onPress={() => { selected.set(-1); c.openRule() }} />
      </View>
      <Text class="text-xs text-muted-foreground">{text("mask_custom_hint")}</Text>
      <If when={!!c.editor()}>
        <View class="gap-2">
          <If when={editing()}><Text class="text-sm text-foreground">{title(c.editor()?.index ?? 0)}</Text></If>
          <SelectField compact id="catalog-match" label={catalog("matchType")} value={c.editor()?.match_type ?? "exact"}
            options={[{ value: "exact", label: catalog("exact") }, { value: "regex", label: catalog("regex") }]}
            disabled={c.busy()} onChange={value => { if (value === "exact" || value === "regex") update({ match_type: value }) }} />
          <TextField masked verbatim testID="catalog-pattern" accessibilityLabel={catalog("pattern")}
            placeholder={editing() ? keep() : catalog("maskHint")} value={c.editor()?.pattern ?? ""}
            disabled={c.busy()} onChange={e => update({ pattern: e.value })} />
          <ToggleRow id="mask-enabled" value={!!c.editor()?.enabled} disabled={c.busy()}
            label={mt("mask_enable", { n: editing() ? c.editor()!.index + 1 : c.draft().rules.length + 1 })}
            change={enabled => update({ enabled })} />
          <If when={!!c.editor()?.pattern && !c.proposedRule()}>
            <Text class="text-xs text-destructive">{text("mask_invalid")}</Text>
          </If>
          <View class="flex-row flex-wrap justify-end gap-2">
            <Button compact id="catalog-cancel" label={text("cancel_2cd0f3be")} disabled={c.busy()}
              onPress={() => c.editor.set(undefined)} />
            <Button compact id="mask-stage" label={text(editing() ? "edit_05183656" : "add_7a8a11ea")}
              disabled={c.busy() || !c.proposedRule()} onPress={() => c.stage(false)} />
            <Button compact id="catalog-save" variant="primary" label={text("save_a3030bf8")}
              disabled={c.busy() || !c.proposedRule() || !c.valid() || c.needsReload()} onPress={() => c.stage(true)} />
          </View>
        </View>
      </If>
      <Each of={c.draft().rules.slice(0, limit())} key={(_, i) => String(i)}>
        {(rule, i) => (
          <View class="gap-2">
            <View class="flex-row flex-wrap items-center gap-2">
              <Button compact id={"catalog-card-" + i()} label={title(i())} disabled={c.busy() || !!c.editor()}
                onPress={() => selected.set(selected() === i() ? -1 : i())} />
              <Text class="text-xs text-muted-foreground">
                {catalog(rule().match_type) + " · " + catalog(rule().enabled ? "active" : "disabled")}
              </Text>
            </View>
            <If when={selected() === i()}>
              <View testID="catalog-detail" class="flex-row flex-wrap items-center gap-2">
                <Text class="text-xs text-muted-foreground">{catalog("hidden")}</Text>
                <Button compact id="catalog-action-edit" label={text("edit_05183656")} disabled={c.busy()}
                  onPress={() => { selected.set(-1); c.openRule(i()) }} />
                <Button compact id="catalog-action-remove" label={mt("mask_delete", { n: i() + 1 })} disabled={c.busy()}
                  onPress={() => { selected.set(-1); c.remove(i()) }} />
              </View>
            </If>
          </View>
        )}
      </Each>
      <If when={c.draft().rules.length > limit()}>
        <Button compact id="mask-more" label={text("ui_review_show_more")} onPress={() => limit.update(n => n + 20)} />
      </If>
    </Card>
  )
}
