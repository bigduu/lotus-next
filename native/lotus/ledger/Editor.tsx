import { Scroll, Text, View } from "nsh"
import { Button, Icon, IconButton, SelectField, TextField } from "../../lotus-kit"
import { local, localInput, priorities, reminderTimes, tabOf } from "../../../src/lib/ledger/model"
import type { Priority } from "../../../src/lib/ledger/protocol"
import { text as t } from "../preferences"
import type { Ledger } from "./Controller"

const displayDate = (s: string) => s.replace("T", " ")
const inputDate = (s: string) => s.replace(" ", "T")
const alarmLabel = (value: string) => {
  if (value === "none" || value === "custom") return t(value === "none" ? "ledger_none" : "ledger_custom")
  if (value === "0") return t("ledger_at")
  if (value === "60") return t("ledger_hour")
  if (value === "1440") return t("ledger_day")
  return t("ledger_before").replace("{{n}}", value)
}

function Dates(props: { ledger: Ledger; readOnly: boolean }) {
  const c = props.ledger, draft = () => c.draft()!
  const mode = () => draft().mode
  const disabled = () => props.readOnly || c.blocked()
  const choices = () => [...new Set(["none", "0", "10", "30", "60", "1440", mode(), "custom"])]
    .map((value) => ({ value, label: alarmLabel(value), disabled: !draft().due && !["none", "custom"].includes(value) }))
  const changed = (index: number, value?: string) => {
    const dates = [...draft().dates]
    if (value === undefined) dates.splice(index, 1)
    else dates[index] = inputDate(value)
    c.update({ dates, mode: dates.length ? "custom" : "none" })
  }
  const formatted = (stamp: string) =>
    displayDate(/(?:Z|[+-]\d\d:\d\d)$/.test(stamp) && Number.isFinite(Date.parse(stamp)) ? local(stamp) : stamp)
  return (
    <View class="gap-2">
      <View class="flex-row items-center gap-2">
        <Icon name="calendar" />
        <Text class="flex-1 text-sm font-medium text-foreground">{t("ledger_due")}</Text>
        <If when={!!draft().due && !props.readOnly}>
          <IconButton id="ledger-clear-due" icon="close" label={t("ledger_clear")} disabled={disabled()}
            onPress={() => c.update({ due: "", mode: mode() === "custom" ? "custom" : "none" })} />
        </If>
      </View>
      <TextField
        testID="ledger-due" accessibilityLabel={t("ledger_due")} variant="compact" verbatim
        disabled={disabled()} value={displayDate(draft().due)} placeholder="YYYY-MM-DD HH:mm"
        onChange={(e) => c.update({ due: inputDate(e.value) })}
      />
      <View class="flex-row flex-wrap items-center justify-between gap-2">
        <Text class="text-sm text-muted-foreground">{t("ledger_rem")}</Text>
        <SelectField id="ledger-reminder" label={t("ledger_rem")} value={mode()} compact
          options={choices()} disabled={disabled()} width={190}
          onChange={(value) => c.update({
            mode: value, dates: value === "custom" && !draft().dates.length ? [""] : draft().dates,
          })}
        />
      </View>
      <If when={mode() === "custom"}>
        <Each of={draft().dates.map((_, i) => i)} key={(i) => i}>
          {(i) => (
            <View class="flex-row items-center gap-1">
              <TextField testID={"ledger-alarm-" + i()} variant="inline" verbatim
                accessibilityLabel={t("ledger_custom") + " " + (i() + 1)}
                disabled={disabled()} value={formatted(draft().dates[i()] ?? "")} placeholder="YYYY-MM-DD HH:mm"
                onChange={(e) => changed(i(), e.value)} />
              <IconButton id={"ledger-remove-alarm-" + i()} label={t("ledger_remove")} icon="close"
                disabled={disabled()} onPress={() => changed(i())} />
            </View>
          )}
        </Each>
        <If when={!props.readOnly}>
          <View class="items-start">
            <Button id="ledger-add-alarm" label={t("ledger_add")} compact disabled={disabled()}
              onPress={() => c.update({ dates: [...draft().dates, ""] })} />
          </View>
        </If>
      </If>
      <If when={!!draft().mode && mode() !== "none" && !props.readOnly && c.selected()?.synced !== false}>
        <Each of={reminderTimes(draft()).filter(Number.isFinite)}>
          {(when) => (
            <Text class="text-xs text-muted-foreground">
              {displayDate(localInput(new Date(when()))) + "  ·  " +
                t(c.selected() && tabOf(c.selected()!.record) === "pending" ? "ledger_after_confirm" :
                  c.dirty() || !c.selected() ? "ledger_after_save" : when() <= Date.now() ? "ledger_recent" : "ledger_synced")}
            </Text>
          )}
        </Each>
      </If>
      <If when={!!c.selected()?.record.time?.recurrence}>
        <Text class="text-xs text-muted-foreground">{t("ledger_repeating")}</Text>
      </If>
      <If when={props.readOnly}>
        <Text class="text-xs text-muted-foreground">{t("ledger_stopped")}</Text>
      </If>
    </View>
  )
}

export function LedgerEditor(props: { ledger: Ledger }) {
  const c = props.ledger
  const d = () => c.draft()!
  const record = () => c.selected()?.record
  const state = () => record() ? tabOf(record()!) : null
  const readOnly = () => state() === "done" || state() === "ignored"
  const locked = () => c.blocked() || c.needsRead()
  const source = () => record()?.source
  const step = (by: number) => {
    const item = c.visible()[c.index() + by]
    if (item) c.edit(item)
  }
  return (
    <View testID="ledger-editor" class="min-w-0 flex-1 bg-background">
      <View class="h-12 flex-row items-center gap-2 px-4">
        <IconButton id="ledger-back" icon="arrowLeft" label={t("ledger_close")} disabled={c.busy()}
          onPress={() => c.edit()} />
        <Text class="min-w-0 flex-1 truncate text-sm font-semibold text-foreground">
          {state() ? t(("ledger_" + state()) as "ledger_pending" | "ledger_active" | "ledger_done" | "ledger_ignored") : t("ledger_new")}
        </Text>
        <If when={c.index() >= 0}>
          <Text class="text-xs text-muted-foreground">{(c.index() + 1) + " / " + c.visible().length}</Text>
          <IconButton id="ledger-prev" icon="back" label={t("ledger_prev")} disabled={locked() || c.index() <= 0}
            onPress={() => step(-1)} />
          <IconButton id="ledger-next" icon="next" label={t("ledger_next")} disabled={locked() || c.index() + 1 >= c.visible().length}
            onPress={() => step(1)} />
        </If>
      </View>
      <Scroll class="min-h-0 flex-1">
        <View class="mx-auto w-full max-w-[620px] gap-4 px-5 pb-6 pt-2">
          <TextField testID="ledger-title" value={d().title} accessibilityLabel={t("ledger_title")}
            placeholder={t("ledger_title")} disabled={readOnly() || c.blocked()}
            class="text-lg font-semibold" onChange={(e) => c.update({ title: e.value })} />
          <TextField testID="ledger-body" value={d().body} accessibilityLabel={t("ledger_body")}
            placeholder={t("ledger_body")} multiline disabled={readOnly() || c.blocked()}
            onChange={(e) => c.update({ body: e.value })} />
          <View class="flex-row flex-wrap items-center justify-between gap-2">
            <Text class="text-sm text-muted-foreground">{t("ledger_scope")}</Text>
            <If when={!record()} else={
              <Text class="min-w-0 shrink truncate text-sm text-foreground">{d().project ? c.name(d().project) : t("ledger_global")}</Text>
            }>
              <SelectField id="ledger-project" label={t("ledger_scope")} value={d().project || "*"} compact
                options={[{ value: "*", label: t("ledger_global") }, ...c.activeProjects().map((p) => ({ value: p.id, label: p.name }))]}
                width={190} disabled={c.blocked()} searchable={c.activeProjects().length > 10}
                onChange={(key) => c.update({ project: key === "*" ? "" : key })} />
            </If>
          </View>
          <View class="flex-row flex-wrap items-center justify-between gap-2">
            <Text class="text-sm text-muted-foreground">{t("ledger_priority")}</Text>
            <SelectField id="ledger-priority" label={t("ledger_priority")} value={d().priority} compact
              options={priorities.map((value) => ({ value, label: t(`ledger_${value}`) }))}
              disabled={readOnly() || c.blocked()} width={190}
              onChange={(value) => c.update({ priority: value as Priority })} />
          </View>
          <View class="h-px bg-border" />
          <Dates ledger={c} readOnly={readOnly()} />
          <If when={c.selected()?.synced === false}>
            <View class="items-start gap-2 rounded-lg bg-muted p-3">
              <Text testID="ledger-unsynced" class="text-sm font-medium text-destructive">{t("ledger_not_synced")}</Text>
              <Button id="ledger-sync" label={t("ledger_retry")} compact disabled={locked()} onPress={() => c.perform({})} />
            </View>
          </If>
          <If when={!!source()?.excerpt || !!source()?.session_id}>
            <View class="items-start gap-2 rounded-xl bg-muted p-3">
              <Text class="text-xs font-medium text-muted-foreground">{t("ledger_source")}</Text>
              <If when={!!source()?.excerpt}>
                <Text class="text-sm text-foreground">{source()?.excerpt}</Text>
              </If>
              <If when={!!source()?.session_id}>
                <View role="button" focusable testID="ledger-source" class="w-full flex-row items-center gap-1 py-1"
                  disabled={c.busy()} accessibilityLabel={t("ledger_open_source")}
                  onPress={() => c.leave(source()?.session_id)}>
                  <Text class="min-w-0 flex-1 truncate text-sm font-medium text-foreground">
                    {c.title(source()!.session_id!) || t("ledger_open_source")}
                  </Text>
                  <Icon name="next" size={14} />
                </View>
              </If>
            </View>
          </If>
        </View>
      </Scroll>
      <View class="flex-row flex-wrap items-center justify-end gap-2 border-t border-border px-4 py-3">
        <If when={state() === "pending"}>
          <Button id="ledger-ignore" label={t("ledger_ignore")} disabled={locked()}
            onPress={() => c.perform({ status: "cancelled" }, true)} />
        </If>
        <If when={!state() || state() === "pending"}>
          <Button id="ledger-save" variant="primary" disabled={locked()}
            label={t(state() ? "ledger_confirm" : "ledger_create")} onPress={() => c.save()} />
        </If>
        <If when={state() === "active"}>
          <Button id="ledger-save" label={t("ledger_save")} disabled={locked() || !c.dirty()} onPress={() => c.save()} />
          <Button id="ledger-finish" label={t("ledger_finish")} variant="primary"
            disabled={locked()} onPress={() => c.save(true)} />
        </If>
        <If when={readOnly()}>
          <Button id="ledger-reopen" label={t(state() === "done" ? "ledger_reopen" : "ledger_restore")}
            variant="primary" disabled={locked()} onPress={() => c.perform({ status: "open" })} />
        </If>
      </View>
    </View>
  )
}
