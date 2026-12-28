import { Bell, CalendarClock, Check, ChevronRight, CirclePause, Inbox, Play, RefreshCw, Telescope, X } from "@lucide/solid"
import { For, Match, Show, Switch } from "solid-js"
import type { FollowupSnapshot, FollowupStatus } from "@services/personalFollowups"
import { createUiLocale, createUiText } from "../shell/uiText"
import { ResponsiveDialog, ResponsiveDialogContent, ResponsiveDialogDescription, ResponsiveDialogTitle } from "../ui/responsive-dialog"
import { createFollowups, type Followups } from "./controller"
import { snapshotStatus, type FollowupLauncher, type FollowupView } from "./model"
import { BriefForm, WatchList } from "./FollowupForms"
import "./followups.css"

export function FollowupCenter(props: { visible: boolean; neutral: boolean; register: (launcher?: FollowupLauncher) => void }) {
  const text = createUiText()
  const c = createFollowups(props.register)
  const noticeText = (s: FollowupStatus) => [
    s.paused && text("followups_paused"),
    s.proposed && text("followups_pending", { count: s.proposed }),
    s.unread && text("followups_unread", { count: s.unread }),
  ].filter(Boolean).join(" · ")
  return <>
    <Show when={props.visible && c.showNotice() && c.status()}>{state =>
      <div class="followup-notice" data-neutral-accent={props.neutral ? "" : undefined} aria-live="polite">
        <button type="button" aria-haspopup="dialog" onClick={event =>
          c.show(event.currentTarget, state().unread && !state().paused && !state().proposed ? "reports" : "watches")}>
          <Bell aria-hidden="true" />
          <span>{text("personal_bot_title")} · {noticeText(state())}</span>
          <ChevronRight aria-hidden="true" />
        </button>
        <button type="button" aria-label={text("followups_dismiss")} onClick={c.dismiss}><X aria-hidden="true" /></button>
      </div>
    }</Show>
    <ResponsiveDialog open={c.open()} onOpenChange={next => { if (!next) c.close() }}>
      <ResponsiveDialogContent class="followups" data-neutral-accent={props.neutral ? "" : undefined} dismissable={!c.writing()}
        onCloseAutoFocus={(event: Event) => { event.preventDefault(); c.restoreFocus() }}>
        <header class="fu-header">
          <div class="fu-line">
            <span class="fu-icon"><Telescope aria-hidden="true" /></span>
            <ResponsiveDialogTitle>{text("followups_title")}</ResponsiveDialogTitle>
            <button type="button" class="fu-refresh" aria-label={text("followups_reload")} title={text("followups_reload")}
              disabled={c.busy() || c.error() === "followups_denied"} onClick={() => void c.load()}>
              <RefreshCw aria-hidden="true" />
            </button>
          </div>
          <ResponsiveDialogDescription>{text("followups_lifetime")}</ResponsiveDialogDescription>
        </header>
        <div class="fu-body" aria-busy={c.busy() ? "true" : "false"}>
          <Show when={c.error()}>{error => <p role="alert" class="fu-warning">{text(error())}</p>}</Show>
          <Show when={c.loading()}><p role="status">{text("loading_4927a53b")}</p></Show>
          <Show when={c.snapshot()} keyed>{data =>
            <Panel c={c} data={data} />
          }</Show>
          <Show when={c.error() && !c.snapshot() && c.error() !== "followups_denied"}>
            <button type="button" onClick={() => void c.load()}>{text("followups_reload")}</button>
          </Show>
        </div>
      </ResponsiveDialogContent>
    </ResponsiveDialog>
  </>
}

function Panel(props: { c: Followups; data: FollowupSnapshot }) {
  const text = createUiText()
  const locale = createUiLocale()
  const { c, data } = props
  const status = snapshotStatus(data)
  const date = (at: string) => new Date(at).toLocaleString(locale(), { dateStyle: "medium", timeStyle: "short" })
  const apply = (action: Parameters<typeof c.apply>[0]) => void c.apply(action, data)
  const tabs: FollowupView[] = ["watches", "briefs", "reports"]
  const unread = data.reports.filter(item => !item.read)
  const stale = () => {
    const latest = c.status()
    return latest && (latest.paused !== status.paused || latest.active !== status.active ||
      latest.proposed !== status.proposed || latest.unread !== status.unread)
  }
  const counts = (tab: FollowupView) => tab === "reports" ? unread.length : tab === "watches" ? status.proposed : 0
  return <>
    <Show when={c.writing() || c.saved()}>
      <p role="status" class="fu-receipt">{text(c.writing() ? "followups_saving" : "followups_updated")}</p>
    </Show>
    <Show when={stale()}><p role="status" class="fu-warning">{text("followups_refresh")}</p></Show>
    <Show when={data.paused || status.active || data.settings?.morning || data.settings?.evening}>
      <div class="fu-banner" data-paused={data.paused ? "true" : "false"}>
        <div>
          <strong>{text(data.paused ? "followups_paused" : status.active ? "followups_watching" : "followups_scheduled",
            { count: status.active })}</strong>
          <Show when={data.paused} fallback={
            <Show when={data.next_brief_at}>{at => <p>{text("followups_next_brief", { time: date(at()) })}</p>}</Show>
          }>
            <p>{text("followups_resume_hint")}</p>
          </Show>
        </div>
        <button type="button" disabled={c.busy()} onClick={() => apply({ action: data.paused ? "resume_all" : "pause_all" })}>
          <Show when={data.paused} fallback={<CirclePause aria-hidden="true" />}><Play aria-hidden="true" /></Show>
          {text(data.paused ? "followups_resume_all" : "followups_pause_all")}
        </button>
      </div>
    </Show>
    <nav aria-label={text("followups_title")}>
      <For each={tabs}>{tab =>
        <button type="button" aria-pressed={c.view() === tab ? "true" : "false"} disabled={c.busy()} onClick={() => c.setView(tab)}>
          {text(`followups_${tab}`)}<Show when={counts(tab)}><span class="fu-count">{counts(tab)}</span></Show>
        </button>
      }</For>
    </nav>
    <fieldset class="fu-page" disabled={c.busy()}>
      <Switch>
        <Match when={c.view() === "watches"}>
          <Show when={!data.settings?.morning && !data.settings?.evening && !data.watches.length}>
            <button type="button" class="fu-brief-demo" onClick={() => c.setView("briefs")}>
              <CalendarClock aria-hidden="true" />
              <span><strong>{text("followups_brief_invite")}</strong><small>{text("followups_brief_hint")}</small></span>
              <ChevronRight aria-hidden="true" />
            </button>
          </Show>
          <WatchList data={data} apply={apply} date={date} />
        </Match>
        <Match when={c.view() === "briefs"}>
          <BriefForm data={data} apply={apply} />
        </Match>
        <Match when={c.view() === "reports"}>
          <Show when={data.reports.length} fallback={
            <div class="fu-empty"><Inbox aria-hidden="true" /><p>{text("followups_no_reports")}</p></div>
          }>
            <Show when={unread.length > 1}>
              <button type="button" onClick={() => apply({ action: "ack", ids: unread.map(item => item.id) })}>
                <Check aria-hidden="true" />{text("followups_read_all")}
              </button>
            </Show>
            <For each={[...data.reports].sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at))}>{report =>
              <article class="fu-card" data-unread={!report.read}>
                <div class="fu-line">
                  <strong>{text(`followups_report_${report.kind}`)}</strong>
                  <time datetime={report.created_at}>{date(report.created_at)}</time>
                </div>
                <Show when={data.watches.find(item => item.id === report.watch_id)}>{watch =>
                  <small>{watch().goal}</small>
                }</Show>
                <p class="fu-report" dir="auto">{report.text}</p>
                <Show when={!report.read}>
                  <button type="button" onClick={() => apply({ action: "ack", ids: [report.id] })}>
                    <Check aria-hidden="true" />{text("followups_read")}
                  </button>
                </Show>
              </article>
            }</For>
          </Show>
        </Match>
      </Switch>
    </fieldset>
  </>
}
