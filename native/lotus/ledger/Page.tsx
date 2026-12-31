import { computed, Scroll, signal, Text, View, windowSize } from "nsh"
import { Button, Checkbox, focusRing, Icon, IconButton, Modal, SelectField, TextField } from "../../lotus-kit"
import { keyOf, local, tabs, type Tab } from "../../../src/lib/ledger/model"
import type { Item } from "../../../src/lib/ledger/protocol"
import { nativeText } from "../locales/native"
import { text as t } from "../preferences"
import type { Ledger } from "./Controller"
import { LedgerEditor } from "./Editor"

export function LedgerLink(p: { ledger: Ledger; close: () => void }) {
  const c = p.ledger
  const label = () => "Ledger" + (c.pending() ? " · " + t("ledger_pending") + " " + c.pending() : "")
  return (
    <If when={c.enabled()}>
      <View testID="open-ledger" accessible accessibilityLabel={label()} role="button" focusable
        focusStyle={focusRing()} class="h-8 flex-row items-center gap-2 rounded-lg px-3 hover:bg-accent"
        onPress={() => { p.close(); c.open() }}>
        <Icon name="list" />
        <Text class="min-w-0 flex-1 truncate text-sm text-foreground">Ledger</Text>
        <If when={c.pending() > 0}>
          <View class="rounded-full bg-muted px-2 py-0.5">
            <Text testID="ledger-count" class="text-xs font-semibold text-foreground">{String(c.pending())}</Text>
          </View>
        </If>
      </View>
    </If>
  )
}

export function LedgerReminder(p: { ledger: Ledger }) {
  const c = p.ledger, alert = () => c.alerts()[0]
  const blocked = () => c.blocked() || c.needsRead() || c.dirty()
  return (
    <If when={c.enabled() && !!alert()}>
      <View testID="ledger-alert" class="mx-3 my-1 gap-2 rounded-xl border border-border bg-card p-3">
        <View class="flex-row items-center gap-2">
          <Icon name="calendar" />
          <View class="min-w-0 flex-1 gap-0.5" accessibilityLiveRegion="polite">
            <Text class="text-xs text-muted-foreground">
              {t("ledger_scheduled") + " · " + local(alert()?.at).replace("T", " ")}
            </Text>
            <Text class="truncate text-sm font-semibold text-foreground">{alert()?.title}</Text>
          </View>
          <IconButton id="ledger-dismiss" label={t("ledger_close")} icon="close" disabled={c.busy()}
            onPress={() => c.dismiss(alert())} />
        </View>
        <View class="flex-row flex-wrap gap-2">
          <Button id="ledger-view" label={t("ledger_view")} compact variant="primary" disabled={c.blocked()}
            onPress={() => void c.act(alert(), "view")} />
          <Button id="ledger-snooze" label={t("ledger_snooze")} compact disabled={blocked()}
            onPress={() => void c.act(alert(), "snooze")} />
          <Button id="ledger-alert-finish" label={t("ledger_finish")} compact disabled={blocked()}
            onPress={() => void c.act(alert(), "done")} />
        </View>
      </View>
    </If>
  )
}

function Entry(props: { ledger: Ledger; item: Item }) {
  const c = props.ledger, record = () => props.item.record
  const active = () => c.selected() && keyOf(c.selected()!.record) === keyOf(record())
  const info = () => {
    const r = record()
    const status = r.status === "blocked" ? t("ledger_blocked")
      : r.status === "in_progress" ? t("ledger_in_progress") : r.status === "expired" ? t("ledger_expired") : ""
    return [
      status,
      r.time?.due_at ? local(r.time.due_at).replace("T", " ") : "",
      c.tab() === "active" ? r.project_key ? c.name(r.project_key) : t("ledger_global") : "",
      r.source?.session_id ? c.title(r.source.session_id) : "",
    ].filter(Boolean).join("  ·  ")
  }
  const priority = () => t(`ledger_${record().priority}`)
  return (
    <View testID={"ledger-item-" + (record().project_key || "global") + "-" + record().id}
      role="button" accessible accessibilityLabel={[record().title, priority(), info()].filter(Boolean).join(", ")}
      focusable focusStyle={focusRing()} disabled={c.blocked()} onPress={() => c.edit(props.item)}
      class={"flex-row items-center gap-3 rounded-xl px-3 py-3 hover:bg-accent " + (active() ? "bg-accent" : "")}>
      <View class="min-w-0 flex-1 gap-1">
        <Text class="truncate text-sm font-medium text-foreground">{record().title}</Text>
        <If when={!!info()}>
          <Text class="truncate text-xs text-muted-foreground">{info()}</Text>
        </If>
        <If when={!props.item.synced}>
          <Text class="text-xs text-destructive">{t("ledger_not_synced")}</Text>
        </If>
      </View>
      <Text class={record().priority === "critical" ? "text-xs font-semibold text-destructive" :
        record().priority === "high" ? "text-xs font-semibold text-foreground" : "text-xs text-muted-foreground"}>
        {priority()}
      </Text>
      <Icon name="next" size={14} />
    </View>
  )
}

function groupLabel(name: string, c: Ledger) {
  if (c.tab() !== "active") return name ? c.name(name) : t("ledger_global")
  switch (name) {
    case "overdue": return t("ledger_overdue")
    case "today": return t("ledger_today")
    case "upcoming": return t("ledger_upcoming")
    default: return t("ledger_undated")
  }
}

function Group(props: { ledger: Ledger; group: { name: string; list: Item[] } }) {
  const c = props.ledger, g = () => props.group
  const limit = signal(40)
  const folded = () => c.folded().includes(g().name)
  return (
    <View class="gap-0.5">
      <View testID={"ledger-section-" + (g().name || "global")} role="button" focusable focusStyle={focusRing()}
        accessibilityLabel={groupLabel(g().name, c)} accessibilityState={{ expanded: !folded() }}
        class="h-9 flex-row items-center gap-2 rounded-lg px-2 hover:bg-accent"
        onPress={() => c.fold(g().name)}>
        <Icon name={folded() ? "next" : "down"} size={14} />
        <Text class="min-w-0 flex-1 truncate text-xs font-semibold text-muted-foreground">{groupLabel(g().name, c)}</Text>
        <Text class="text-xs text-muted-foreground">{String(g().list.length)}</Text>
      </View>
      <If when={!folded()}>
        <Each of={g().list.slice(0, limit())} key={(item) => keyOf(item.record)}>
          {(item) => <Entry ledger={c} item={item()} />}
        </Each>
        <If when={g().list.length > limit()}>
          <Button id={"ledger-more-" + g().name} label={t("ui_review_show_more")} compact
            onPress={() => limit.update((n) => n + 40)} />
        </If>
      </If>
    </View>
  )
}

function LedgerList(p: { ledger: Ledger; split: boolean }) {
  const c = p.ledger
  const filtered = () => !!c.query() || c.scope() !== "*"
  const options = computed(() => [
    { value: "*", label: t("ledger_all") },
    { value: "@global", label: t("ledger_global") },
    ...c.projectKeys().map((key) => ({ value: "project:" + key, label: c.name(key) })),
  ])
  return (
    <View testID="ledger-list" class={p.split ? "gap-3 border-r border-border bg-card pt-3" : "flex-1 gap-3 pt-3"}
      style={p.split ? { width: Math.min(470, Math.round(windowSize().width * 0.46)) } : {}}>
      <View class="gap-2 px-4">
        <View class="flex-row flex-wrap gap-1">
          <Each of={[...tabs]} key={(v) => v}>
            {(value) => (
              <View testID={"ledger-tab-" + value()} role="button" focusable focusStyle={focusRing()}
                accessibilityLabel={t(`ledger_${value()}`)} accessibilityState={{ selected: value() === c.tab() }}
                disabled={c.blocked()} onPress={() => c.changeTab(value() as Tab)}
                class={value() === c.tab()
                  ? "h-8 flex-row items-center gap-1 rounded-lg bg-foreground px-3"
                  : "h-8 flex-row items-center gap-1 rounded-lg px-3 hover:bg-muted"}>
                <Text class={value() === c.tab() ? "text-sm font-semibold text-background" : "text-sm text-muted-foreground"}>
                  {t(`ledger_${value()}`) + (value() === "pending" && c.pending() ? " " + c.pending() : "")}
                </Text>
              </View>
            )}
          </Each>
        </View>
        <TextField testID="ledger-search" variant="compact" value={c.query()} disabled={c.blocked()}
          accessibilityLabel={t("ledger_search")} placeholder={t("ledger_search")} onChange={(e) => c.search(e.value)} />
        <View class="flex-row flex-wrap items-center justify-between gap-2">
          <SelectField id="ledger-scope" compact label={t("ledger_scope")} options={options()} width={158}
            value={c.scope() === "*" ? "*" : c.scope() ? "project:" + c.scope() : "@global"}
            searchable={options().length > 12} disabled={c.blocked()}
            onChange={(v) => c.filter(v === "*" ? "*" : v === "@global" ? "" : v.slice(8))} />
          <Checkbox id="ledger-sort" label={t("ledger_sort")} checked={c.sorted()} onChange={c.sorted.set} />
        </View>
      </View>
      <Scroll testID="ledger-results" class="min-h-0 flex-1">
        <View class="gap-4 px-3 pb-6">
          <Each of={c.groups()} key={(g) => g.name}>
            {(group) => <Group ledger={c} group={group()} />}
          </Each>
          <If when={!c.groups().length}>
            <View class="items-center gap-3 px-3 pt-10">
              <Icon name="list" size={25} />
              <Text class="text-sm text-muted-foreground">
                {t(c.loading() ? "ledger_loading" : !filtered() && c.tab() === "pending" ? "ledger_empty_inbox" : "ledger_empty")}
              </Text>
              <If when={filtered()}>
                <Button id="ledger-clear-filter" label={t("ledger_clear_filter")} compact onPress={c.clearFilter} />
              </If>
            </View>
          </If>
        </View>
      </Scroll>
    </View>
  )
}

export function LedgerPage(p: { ledger: Ledger }) {
  const c = p.ledger, split = () => windowSize().width >= 850
  const message = () => {
    const key = c.problem() || c.notice() || "ledger_updated"
    return key === "ownerCheckUnavailable" ? nativeText(key) : t(key)
  }
  return (
    <View testID="ledger-page" class="flex-1 bg-background">
      <View class="h-[56px] flex-row items-center gap-2 border-b border-border px-4">
        <IconButton id="ledger-close" label={t("ledger_close")} icon="close" disabled={c.busy()} onPress={() => c.leave()} />
        <Text class="min-w-0 flex-1 truncate text-lg font-semibold text-foreground">Ledger</Text>
        <IconButton id="ledger-refresh" icon="refresh" label={t("ledger_refresh")} disabled={c.blocked()} onPress={c.refresh} />
        <Button id="ledger-new" variant="primary" label={t("ledger_new")} compact
          disabled={c.blocked() || c.needsRead()} onPress={c.add} />
      </View>
      <If when={!!c.problem() || !!c.notice()}>
        <View class="flex-row items-center gap-3 border-b border-border bg-muted px-5 py-2" accessibilityLiveRegion="polite">
          <Text testID="ledger-notice" class={c.problem() ? "flex-1 text-sm text-destructive" : "flex-1 text-sm text-foreground"}>
            {message()}
          </Text>
          <If when={!!c.undo() && !c.problem()}>
            <Button id="ledger-undo" compact label={t("ledger_undo")} disabled={c.blocked()} onPress={c.restore} />
          </If>
        </View>
      </If>
      <If when={!!c.alerts().length && !c.draft()}>
        <LedgerReminder ledger={c} />
      </If>
      <View class="min-h-0 flex-1 flex-row">
        <If when={split() || !c.draft()}>
          <LedgerList ledger={c} split={split()} />
        </If>
        <If when={!!c.draft()} else={
          <If when={split()}>
            <View class="flex-1 items-center justify-center gap-3">
              <Icon name="list" size={32} />
              <Text class="text-sm text-muted-foreground">{t(c.loading() ? "ledger_loading" : "ledger_view")}</Text>
              <Button id="ledger-new-detail" label={t("ledger_new")} disabled={c.blocked() || c.needsRead()} onPress={c.add} />
            </View>
          </If>
        }>
          <LedgerEditor ledger={c} />
        </If>
      </View>
      <If when={c.discard()}>
        <Modal title={t("ledger_discard")} detail={t("ledger_discard_detail")} action={t("ledger_discard_action")}
          danger cancel={c.cancelDiscard} confirm={c.acceptDiscard} />
      </If>
    </View>
  )
}
