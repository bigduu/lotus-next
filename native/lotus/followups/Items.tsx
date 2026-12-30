import { Text, View } from "nsh"
import { Button } from "../../lotus-kit"
import { local } from "../../../src/lib/ledger/model"
import { ongoing, watchLimit } from "../../../src/lib/followups/model"
import type { Watch } from "../../../src/lib/followups/protocol"
import { text as t } from "../preferences"
import type { Followups } from "./Controller"
import { Consent, NewWatch, SignalForm } from "./Forms"

export const date = (s?: string | null) => s ? local(s).replace("T", " ") : ""

function WatchRow(p: { state: Followups; watch: Watch }) {
  const c = p.state, w = () => p.watch
  const src = () => {
    const source = w().source
    return t(`followups_source_${source.kind}`) + (source.kind === "ticket" ? " · " + source.ticket_id : "")
  }
  const active = () => w().status === "active"
  const paused = () => !!c.snapshot()?.paused
  const approval = () => ["proposed", "expired"].includes(w().status)
  const signal = () => {
    const editor = c.editing()
    return editor?.kind === "signal" && editor.id === w().id
  }
  const resume = () => t(w().status === "expired" ? "followups_renew" : paused() ? "followups_queue" :
    w().status === "proposed" ? "followups_allow" : "followups_resume")
  return (
    <View class="gap-3 rounded-2xl border border-border bg-card p-4" testID={"watch-" + w().id}>
      <View class="flex-row flex-wrap items-center justify-between gap-2">
        <Text class="text-sm text-muted-foreground">{src()}</Text>
        <View class="rounded-lg bg-muted px-2 py-1">
          <Text class="text-xs font-semibold text-foreground">
            {t(`followups_status_${active() && paused() ? "queued" : w().status}`)}
          </Text>
        </View>
      </View>
      <Text class="text-base font-semibold text-foreground">{w().goal}</Text>
      <If when={approval()}><Consent source={w().source.kind} /></If>
      <If when={!!w().reason && !(active() && paused())}>
        <Text class="text-sm text-muted-foreground">{t(`followups_reason_${w().reason!}`)}</Text>
      </If>
      <View class="flex-row flex-wrap items-center gap-2">
        <If when={active() && !paused() && !!w().next_check_at}>
          <Text class="text-xs text-muted-foreground">{t("followups_next").replace("{{time}}", date(w().next_check_at))}</Text>
        </If>
        <If when={!!w().last_check_at}>
          <Text class="text-xs text-muted-foreground">{t("followups_last").replace("{{time}}", date(w().last_check_at))}</Text>
        </If>
        <If when={ongoing(w()) && !!w().expires_at}>
          <Text class="text-xs text-muted-foreground">{t("followups_expiry").replace("{{time}}", date(w().expires_at))}</Text>
        </If>
      </View>
      <If when={signal()} else={
        <View class="flex-row flex-wrap gap-2">
          <If when={active() && w().source.kind === "inbox" && !paused()}>
            <Button id={"follow-signal-" + w().id} label={t("followups_signal")} compact variant="primary"
              disabled={c.blocked()} onPress={() => c.signal(w().id)} />
          </If>
          <If when={active()}>
            <Button id={"follow-pause-" + w().id} label={t("followups_pause")} compact disabled={c.blocked()}
              onPress={() => c.command({ action: "pause", id: w().id })} />
          </If>
          <If when={!active() && w().status !== "completed"}>
            <Button id={"follow-resume-" + w().id} label={resume()} compact variant="primary"
              disabled={c.blocked() || (approval() && c.full())}
              onPress={() => c.command({ action: "resume", id: w().id })} />
          </If>
          <Button id={"follow-remove-" + w().id} label={t("followups_remove")} compact disabled={c.blocked()}
            onPress={() => c.removing.set(w())} />
        </View>
      }>
        <SignalForm state={c} />
      </If>
    </View>
  )
}

export function Watches(p: { state: Followups }) {
  const c = p.state
  return (
    <View class="gap-3">
      <If when={!c.full()} else={
        <Text class="text-sm text-muted-foreground">{t("followups_limit").replace("{{count}}", String(watchLimit))}</Text>
      }>
        <If when={c.editing()?.kind === "new"} else={
          <View class="items-start">
            <Button id="follow-add" label={t("followups_new")} disabled={c.blocked()} onPress={c.add} />
          </View>
        }>
          <NewWatch state={c} />
        </If>
      </If>
      <Each of={c.watches()} key={(w) => w.id}>
        {(w) => <WatchRow state={c} watch={w()} />}
      </Each>
    </View>
  )
}

export function Reports(p: { state: Followups }) {
  const c = p.state
  return (
    <View class="gap-3">
      <If when={!c.snapshot()?.reports.length}>
        <Text class="text-sm text-muted-foreground">{t("followups_no_reports")}</Text>
      </If>
      <If when={c.unread().length > 1}>
        <View class="items-start">
          <Button id="follow-read-all" label={t("followups_read_all")} disabled={c.blocked()}
            onPress={() => c.command({ action: "ack", ids: c.unread().map((r) => r.id) })} />
        </View>
      </If>
      <Each of={c.snapshot()?.reports ?? []} key={(r) => r.id}>
        {(r) => (
          <View testID={"follow-report-" + r().id} class="gap-3 rounded-2xl border border-border bg-card p-4">
            <View class="flex-row flex-wrap items-center justify-between gap-2">
              <Text class="text-base font-semibold text-foreground">{t(`followups_report_${r().kind}`)}</Text>
              <Text class="text-xs text-muted-foreground">{date(r().created_at)}</Text>
            </View>
            <If when={c.watches().some((w) => w.id === r().watch_id)}>
              <Text class="text-sm text-muted-foreground">{c.watches().find((w) => w.id === r().watch_id)?.goal}</Text>
            </If>
            <Text class="text-sm text-foreground">{r().text}</Text>
            <If when={!r().read}>
              <View class="items-start">
                <Button id={"follow-read-" + r().id} label={t("followups_read")} compact disabled={c.blocked()}
                  onPress={() => c.command({ action: "ack", ids: [r().id] })} />
              </View>
            </If>
          </View>
        )}
      </Each>
    </View>
  )
}
