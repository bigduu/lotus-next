import { cleanup, computed, effect, signal, Scroll, Text, View, windowSize } from "nsh"
import { type Glyph, DialogFrame, Icon, IconButton, focusRing, getKitLabels } from "../lotus-kit"
import { PERSONAL_ASSISTANT_FEATURE, PERSONAL_STARTERS, sessionDisplayTitle } from "../../src/lib/supervisor"
import type { Conversation } from "./conversation"
import { createLedger } from "./ledger/Controller"
import { createFollowups, type Followups } from "./followups/Controller"
import { sameAuthorization, watchAuthorization } from "./Transport"
import { createPersonalReports, showReportButton, reportTitle } from "./ProjectReportsController"
import { text as t } from "./preferences"

type Starter = typeof PERSONAL_STARTERS[number]
const icons = { today: "calendar", reminder: "bell", follow_up: "chat", project: "folder" } as const
type Editor = { focus(): void; composing(): boolean }

export type PersonalActions = ReturnType<typeof createPersonalAssistant>

// Only connect() publishes a fresh capabilities list. A same-host sign-in
// from another pane retires this visit, even if the login is rolled back.
function personalAccount(chat: Conversation) {
  const connection = computed(() => {
    const base = chat.base()
    if (!base || !chat.capabilities().length) return
    const same = sameAuthorization(base), retired = signal(false)
    return { watch: watchAuthorization(base), retired, current: () => !retired() && same() }
  })
  effect(() => {
    const grant = connection()
    if (grant && !grant.watch()) grant.retired.set(true)
  })
  return () => !!connection()?.current()
}

export function createPersonalAssistant(chat: Conversation) {
  const authorized = personalAccount(chat)
  const ledger = createLedger(chat, authorized)
  const followups = createFollowups(chat, authorized)
  const reports = createPersonalReports(chat)
  const editor = signal<Editor | null>(null)
  const drafting = () => chat.capabilities().includes(PERSONAL_ASSISTANT_FEATURE)
  const identity = computed(() => authorized() && (drafting() || followups.enabled() || reports.entry())
    ? chat.personalTarget() : "")
  const opened = signal("")
  const close = () => opened.set("")
  const current = (key: string) => authorized() && !!key && key === identity()
  const label = () => sessionDisplayTitle({
    id: chat.selected(), title: chat.info()?.title ?? "", titleVersion: chat.info()?.assistantTitleVersion,
  }, t("personal_bot_title")) || t("personal_bot_title")
  const blocked = () => !editor() || editor()?.composing() ? "busy" : chat.personalBlock()
  const locked = () => chat.busy() || chat.connecting()
  effect(() => {
    if (opened() && !current(opened())) close()
  })
  function bind(input: Editor) {
    editor.set(input)
    cleanup(() => editor.update(active => active === input ? null : active))
  }
  function fill(key: string, kind: Starter) {
    const target = editor()
    if (!current(key) || !target || !drafting() || blocked()) return
    const text = t(`personal_bot_${kind}_draft`)
    if (!chat.fillPersonalDraft(key, text)) return
    close()
    // Restore focus after the native modal has released its focus scope.
    requestAnimationFrame(() => {
      if (current(key) && editor() === target && !opened() && !locked() && chat.draft() === text) target.focus()
    })
  }
  function go(key: string, page: "ledger" | "followups" | "reports") {
    if (!current(key) || locked()) return
    close()
    if (page === "ledger" && drafting() && ledger.enabled()) ledger.open()
    if (page === "followups" && followups.enabled()) followups.open()
    if (page === "reports" && reports.entry()?.current()) reports.open()
  }
  const home = () => !!identity() && !chat.loading() && !chat.running() && !chat.info()?.waiting &&
    !chat.truncated() && !chat.rows().length && !chat.lines().live.length
  return {
    identity, ledger, followups, reports, home, opened, close, label, bind, blocked, drafting, locked, fill, go,
    open: () => { if (!locked() && identity()) opened.set(identity()) },
  }
}

function status(c: Followups) {
  const s = c.status()
  if (s?.paused) return t("followups_paused")
  if (s?.proposed) return t("followups_pending").replace("{{count}}", String(s.proposed))
  if (s?.unread) return t("followups_unread").replace("{{count}}", String(s.unread))
  if (s?.active) return t("followups_watching").replace("{{count}}", String(s.active))
  return t("followups_hint")
}

function PageLink(p: {
  id: string; icon: Glyph; label: string; detail?: string; disabled: boolean; onPress: () => void
}) {
  return (
    <View testID={p.id} role="button" focusable accessible focusStyle={focusRing()}
      accessibilityLabel={p.detail ? p.label + " · " + p.detail : p.label}
      class="min-h-11 flex-row items-center gap-3 rounded-lg px-3 py-2 hover:bg-accent disabled:opacity-60"
      disabled={p.disabled} onPress={p.onPress}>
      <Icon name={p.icon} size={18} />
      <View class="min-w-0 flex-1 gap-1">
        <Text class="text-sm font-medium text-foreground">{p.label}</Text>
        <If when={!!p.detail}>
          <Text class="text-xs leading-4 text-muted-foreground">{p.detail}</Text>
        </If>
      </View>
      <Icon name="next" size={14} />
    </View>
  )
}

function Actions(p: { state: PersonalActions; scope: string; home?: boolean }) {
  const c = p.state
  const scope = p.scope
  const prefix = p.home ? "personal-home-" : "personal-"
  const prompt = () => t(c.blocked() === "busy" ? "personal_bot_busy" :
    c.blocked() === "draft" ? "personal_bot_keep_draft" : "personal_bot_hint")
  const reportHint = () => c.reports.unread()
    ? t("followups_unread").replace("{{count}}", String(c.reports.unread())) : t("goals_reports_hint")
  return (
    <View class="gap-3">
      <If when={c.drafting()}>
        <Text class="text-sm text-muted-foreground">{prompt()}</Text>
        <Each of={PERSONAL_STARTERS} key={key => key}>
          {choice => (
            <View testID={prefix + choice()} role="button" accessible focusable focusStyle={focusRing()}
              accessibilityLabel={t(`personal_bot_${choice()}`)}
              accessibilityDescription={t(`personal_bot_${choice()}_draft`)}
              class="min-h-12 flex-row items-center gap-3 rounded-xl border border-border bg-card px-3 py-2 hover:bg-accent disabled:opacity-60"
              disabled={!!c.blocked()} onPress={() => c.fill(scope, choice())}>
              <Icon name={icons[choice()]} size={18} />
              <View class="min-w-0 flex-1 gap-1">
                <Text class="text-sm font-semibold text-foreground">{t(`personal_bot_${choice()}`)}</Text>
                <Text class="text-xs leading-4 text-muted-foreground">{t(`personal_bot_${choice()}_detail`)}</Text>
              </View>
            </View>
          )}
        </Each>
      </If>
      <If when={c.followups.enabled()}>
        <PageLink id={prefix + "followups"} icon="bell" label={t("followups_title")} detail={status(c.followups)}
          disabled={c.locked()} onPress={() => c.go(scope, "followups")} />
      </If>
      <If when={!!c.reports.entry()}>
        <PageLink id={prefix + "reports"} icon="chart" label={t("goals_reports")} detail={reportHint()}
          disabled={c.locked()} onPress={() => c.go(scope, "reports")} />
      </If>
      <If when={c.drafting() && c.ledger.enabled()}>
        <PageLink id={prefix + "ledger"} icon="list" label={t("personal_bot_ledger")} disabled={c.locked()}
          onPress={() => c.go(scope, "ledger")} />
      </If>
    </View>
  )
}

export function PersonalHome(p: { state: PersonalActions }) {
  return (
    <Each of={p.state.home() ? [p.state.identity()] : []} key={key => key}>
      {key => <View testID="personal-home" class="mx-auto w-full max-w-[520px] gap-3 py-3">
        <Text class="text-lg font-semibold text-foreground">{t("personal_bot_welcome")}</Text>
        <Actions state={p.state} scope={key()} home />
      </View>}
    </Each>
  )
}

export function PersonalTitle(p: { state: PersonalActions; split: boolean }) {
  const c = p.state
  const count = () => showReportButton(p.split) ? 0 : c.reports.unread() ?? 0
  const label = () => t("personal_bot_actions").replace("{{name}}", () => c.label()) +
    (count() ? " · " + reportTitle(count()) : "")
  return (
    <View class="min-w-0 flex-1 flex-row">
      <View testID="personal-actions" role="button" accessible focusable accessibilityLabel={label()}
        focusStyle={focusRing()} disabled={c.locked()} onPress={c.open}
        class="h-9 min-w-0 shrink flex-row items-center gap-2 rounded-lg px-2 hover:bg-accent">
        <Text testID="chat-title" class="min-w-0 shrink truncate text-base font-semibold text-foreground">{c.label()}</Text>
        <If when={!!count()}>
          <View class="shrink-0 rounded-full bg-primary px-1.5">
            <Text testID="personal-unread" class="text-xs font-medium text-primary-foreground">
              {count() > 99 ? "99+" : String(count())}
            </Text>
          </View>
        </If>
        <Icon name="down" size={14} />
      </View>
      <If when={!!c.opened() && c.opened() === c.identity()}>
        <DialogFrame title={label()} onDismiss={c.close} width={480}>
          <View testID="personal-dialog" class="min-h-0 shrink gap-3 rounded-2xl bg-background p-4">
            <View class="flex-row items-center gap-2">
              <Text class="min-w-0 flex-1 truncate text-lg font-semibold text-foreground">{c.label()}</Text>
              <IconButton id="personal-close" icon="close" label={getKitLabels().close} onPress={c.close} />
            </View>
            <Scroll class="min-h-0 shrink" style={{ maxHeight: Math.max(90, windowSize().height * 0.9 - 92) }}>
              <Actions state={c} scope={c.opened()} />
            </Scroll>
          </View>
        </DialogFrame>
      </If>
    </View>
  )
}
