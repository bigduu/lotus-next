import { Text, View } from "nsh"
import { Button, Checkbox, SelectField, TextField } from "../../lotus-kit"
import {
  APP_LOCALE_NATIVE_NAMES, isSupportedAppLocale, SUPPORTED_APP_LOCALES,
} from "../../../src/shared/i18n/localeOptions"
import { fits, settingsError } from "../../../src/lib/followups/model"
import type { BriefSettings, FollowupSource } from "../../../src/lib/followups/protocol"
import { text as t } from "../preferences"
import { validTicket, type Followups } from "./Controller"

export function NewWatch(p: { state: Followups }) {
  const c = p.state
  const edit = () => {
    const value = c.editing()
    return value?.kind === "new" ? value : undefined
  }
  const source = () => edit()?.source ?? "agenda"
  const value = () => edit()?.goal ?? ""
  const allowed = () => fits(value(), 500) && (source() !== "ticket" || validTicket(edit()?.ticket ?? ""))
  const kinds = ["agenda", "ticket", "inbox"] as const
  return (
    <View class="gap-3 rounded-2xl border border-border bg-card p-4">
      <Text class="font-semibold text-foreground">{t("followups_goal")}</Text>
      <TextField testID="follow-goal" accessibilityLabel={t("followups_goal")} multiline
        value={value()} disabled={c.blocked()} placeholder={t("followups_example")}
        onChange={(e) => { if (edit()) c.editing.set({ ...edit()!, goal: e.value }) }} />
      <If when={value().trim().length > 0 && !fits(value(), 500)}>
        <Text class="text-sm text-destructive">{t("followups_length").replace("{{count}}", "500")}</Text>
      </If>
      <View class="flex-row flex-wrap items-center justify-between gap-2">
        <Text class="text-sm text-muted-foreground">{t("followups_access")}</Text>
        <SelectField id="follow-source" value={source()} label={t("followups_access")} width={220} compact
          disabled={c.blocked()} options={kinds.map((value) => ({ value, label: t(`followups_source_${value}`) }))}
          onChange={(kind) => {
            if (edit()) c.editing.set({ ...edit()!, source: kind as FollowupSource["kind"], ticket: "" })
          }} />
      </View>
      <If when={source() === "ticket"}>
        <TextField testID="follow-ticket" verbatim variant="compact" value={edit()?.ticket ?? ""}
          accessibilityLabel={t("followups_ticket_id")} placeholder={t("followups_ticket_id")} disabled={c.blocked()}
          onChange={(e) => { if (edit()) c.editing.set({ ...edit()!, ticket: e.value }) }} />
      </If>
      <If when={source() === "ticket" && !!edit()?.ticket.trim() && !allowed() && fits(value(), 500)}>
        <Text class="text-sm text-destructive">{t("followups_invalid")}</Text>
      </If>
      <Consent source={source()} />
      <View class="flex-row flex-wrap items-center gap-2">
        <Button id="follow-start" variant="primary" label={t(c.snapshot()?.paused ? "followups_queue" : "followups_allow")}
          disabled={c.blocked() || !allowed() || c.full()} onPress={c.submit} />
        <If when={!!c.watches().length}>
          <Button id="follow-cancel" label={t("cancel_2cd0f3be")} disabled={c.blocked()} onPress={c.cancel} />
        </If>
      </View>
    </View>
  )
}

export function Consent(p: { source: FollowupSource["kind"] }) {
  return (
    <Text class="text-sm text-muted-foreground">
      {t(`followups_scope_${p.source}`) + " " + t("followups_consent")}
    </Text>
  )
}

export function SignalForm(p: { state: Followups }) {
  const c = p.state
  const note = () => {
    const e = c.editing()
    return e?.kind === "signal" ? e.note : ""
  }
  return (
    <View class="gap-2">
      <TextField testID="follow-note" multiline disabled={c.blocked()} value={note()}
        accessibilityLabel={t("followups_signal")} placeholder={t("followups_signal")}
        onChange={(e) => {
          const edit = c.editing()
          if (edit?.kind === "signal") c.editing.set({ ...edit, note: e.value })
        }} />
      <Text class="text-sm text-muted-foreground">{t("followups_signal_hint")}</Text>
      <If when={!!note().trim() && !fits(note(), 2000)}>
        <Text class="text-sm text-destructive">{t("followups_length").replace("{{count}}", "2000")}</Text>
      </If>
      <View class="flex-row flex-wrap gap-2">
        <Button id="follow-submit-note" variant="primary" label={t("followups_add_update")}
          disabled={c.blocked() || !fits(note(), 2000)} onPress={c.submit} />
        <Button id="follow-cancel" label={t("cancel_2cd0f3be")} disabled={c.blocked()} onPress={c.cancel} />
      </View>
    </View>
  )
}

type Slot = "morning" | "evening" | "quiet_from" | "quiet_until"
const defaults = { morning: "08:30", evening: "18:00", quiet_from: "22:00", quiet_until: "07:00" }
const labels = {
  morning: "followups_report_morning", evening: "followups_report_evening",
  quiet_from: "followups_from", quiet_until: "followups_until",
} as const

function TimeRow(p: { field: Slot; state: Followups; update: (s: Partial<BriefSettings>) => void }) {
  const c = p.state, key = p.field, value = () => c.settings()?.[key] ?? null
  const label = () => t(labels[key])
  return (
    <View class="flex-row flex-wrap items-center justify-between gap-2">
      <Checkbox id={"follow-enable-" + key} label={label()} checked={value() != null} disabled={c.blocked()}
        onChange={(on) => p.update({ [key]: on ? defaults[key] : null })} />
      <View class="w-[118px]">
        <TextField testID={"follow-time-" + key} verbatim variant="compact" disabled={value() == null || c.blocked()}
          value={value() ?? ""} accessibilityLabel={label()} placeholder="HH:mm"
          onChange={(e) => p.update({ [key]: e.value })} />
      </View>
    </View>
  )
}

export function Briefs(p: { state: Followups }) {
  const c = p.state, draft = () => c.settings()!
  const languages = [...new Set([...SUPPORTED_APP_LOCALES, draft().language, "auto"])]
  const error = () => settingsError(draft())
  const update = (fields: Partial<BriefSettings>) => {
    if (c.settings() && !c.blocked()) c.settings.set({ ...draft(), ...fields })
  }
  return (
    <View class="gap-4 rounded-2xl border border-border bg-card p-4">
      <Text class="text-base font-semibold text-foreground">{t("followups_brief_invite")}</Text>
      <Text class="text-sm text-muted-foreground">{t("followups_schedule_hint")}</Text>
      <TimeRow field="morning" state={c} update={update} />
      <TimeRow field="evening" state={c} update={update} />
      <View class="h-px bg-border" />
      <Text class="text-sm font-semibold text-foreground">{t("followups_quiet")}</Text>
      <TimeRow field="quiet_from" state={c} update={update} />
      <TimeRow field="quiet_until" state={c} update={update} />
      <View class="h-px bg-border" />
      <View class="flex-row flex-wrap items-center justify-between gap-2">
        <Text class="text-sm text-foreground">{t("followups_timezone")}</Text>
        <View class="w-[200px]">
          <TextField testID="follow-zone" value={draft().timezone} verbatim variant="compact" placeholder="Asia/Shanghai"
            accessibilityLabel={t("followups_timezone")} disabled={c.blocked()}
            onChange={(e) => update({ timezone: e.value })} />
        </View>
      </View>
      <View class="flex-row flex-wrap items-center justify-between gap-2">
        <Text class="text-sm text-foreground">{t("followups_language")}</Text>
        <SelectField id="follow-language" value={draft().language} label={t("followups_language")} width={200}
          compact disabled={c.blocked()} onChange={(language) => update({ language })}
          options={languages.map((value) => ({
            value, label: isSupportedAppLocale(value) ? APP_LOCALE_NATIVE_NAMES[value] : value === "auto" ? t("followups_auto") : value,
          }))} />
      </View>
      <If when={!!draft().morning || !!draft().evening}>
        <Text class="text-sm text-muted-foreground">{t("followups_brief_consent")}</Text>
      </If>
      <If when={!!error()}>
        <Text testID="follow-settings-error" class="text-sm text-destructive" accessibilityLiveRegion="polite">
          {t(error() ?? "followups_time_error")}
        </Text>
      </If>
      <View class="items-start">
        <Button id="follow-save-briefs" disabled={c.blocked() || !!error()} variant="primary" onPress={c.submit}
          label={t(draft().morning || draft().evening ? "followups_allow_brief" : "followups_save_off")} />
      </View>
    </View>
  )
}
