import { Check, CirclePause, MessageSquarePlus, Play, Plus, Trash2 } from "@lucide/solid"
import { createSignal, For, Show } from "solid-js"
import type { BriefSettings, FollowupAction, FollowupSnapshot, FollowupSource, Watch } from "@services/personalFollowups"
import { APP_LOCALE_NATIVE_NAMES, isSupportedAppLocale, SUPPORTED_APP_LOCALES } from "@shared/i18n/localeOptions"
import { createUiText } from "../shell/uiText"
import { browserLocale, defaultBriefs, fits, ongoing, settingsError, watchLimit } from "./model"

type FormProps = { data: FollowupSnapshot; apply: (action: FollowupAction) => void }
type WatchProps = FormProps & { date: (at: string) => string }

export function BriefForm(props: FormProps) {
  const text = createUiText()
  const initial = props.data.settings ?? defaultBriefs()
  const [settings, setSettings] = createSignal(initial)
  const languages = [...new Set([...SUPPORTED_APP_LOCALES, initial.language, "auto"])]
  const zones = [...new Set([initial.timezone, browserLocale().timezone, "UTC", ...Intl.supportedValuesOf?.("timeZone") ?? []])]
  const update = (next: Partial<BriefSettings>) => setSettings({ ...settings(), ...next })
  const error = () => settingsError(settings())
  const slots = ["morning", "evening"] as const
  return <div class="fu-card">
    <strong>{text("followups_brief_invite")}</strong>
    <p>{text("followups_brief_consent")}</p>
    <For each={slots}>{key => <div class="fu-line fu-slot">
      <label><input type="checkbox" checked={settings()[key] !== null}
        onChange={e => update({ [key]: e.currentTarget.checked ? initial[key] ?? (key === "morning" ? "08:30" : "18:00") : null })} />
        {text(`followups_report_${key}`)}</label>
      <Show when={settings()[key] !== null}>
        <input type="time" aria-label={text(`followups_report_${key}`)} value={settings()[key] ?? ""}
          onInput={e => update({ [key]: e.currentTarget.value })} />
      </Show>
    </div>}</For>
    <div class="fu-slot">
      <label><input type="checkbox" checked={settings().quiet_from !== null} onChange={e => update(e.currentTarget.checked
        ? { quiet_from: initial.quiet_from ?? "22:00", quiet_until: initial.quiet_until ?? "07:00" }
        : { quiet_from: null, quiet_until: null })} />{text("followups_quiet")}</label>
      <Show when={settings().quiet_from !== null}>
        <div class="fu-fields">
          <label>{text("followups_from")}<input type="time" value={settings().quiet_from ?? ""}
            onInput={e => update({ quiet_from: e.currentTarget.value })} /></label>
          <label>{text("followups_until")}<input type="time" value={settings().quiet_until ?? ""}
            onInput={e => update({ quiet_until: e.currentTarget.value })} /></label>
        </div>
      </Show>
    </div>
    <div class="fu-fields">
      <label>{text("followups_timezone")}<input type="text" spellcheck={false} value={settings().timezone} list="followup-timezones"
        onInput={e => update({ timezone: e.currentTarget.value.trim() })} /></label>
      <label>{text("followups_language")}
        <select value={settings().language} onChange={e => update({ language: e.currentTarget.value })}>
          <For each={languages}>{code => <option value={code} selected={code === settings().language}>
            {isSupportedAppLocale(code) ? APP_LOCALE_NATIVE_NAMES[code] : code === "auto" ? text("followups_auto") : code}
          </option>}</For>
        </select>
      </label>
    </div>
    <datalist id="followup-timezones"><For each={zones}>{zone => <option value={zone} />}</For></datalist>
    <small>{text("followups_schedule_hint")}</small>
    <Show when={error()}>{issue => <p role="alert" class="fu-warning">{text(issue())}</p>}</Show>
    <button type="button" class="fu-primary" disabled={!!error()}
      onClick={() => props.apply({ action: "configure", settings: settings() })}>
      <Check aria-hidden="true" />{text(settings().morning || settings().evening ? "followups_allow_brief" : "followups_save_off")}
    </button>
  </div>
}

function NewWatch(props: FormProps & { cancel?: () => void }) {
  const text = createUiText()
  const [goal, setGoal] = createSignal("")
  const [kind, setKind] = createSignal<FollowupSource["kind"]>("agenda")
  const [ticket, setTicket] = createSignal("")
  const options: FollowupSource["kind"][] = ["agenda", "ticket", "inbox"]
  const valid = () => fits(goal(), 500) && (kind() !== "ticket" || !!ticket().trim())
  const start = () => {
    if (!valid()) return
    const source = kind()
    props.apply({ action: "start", goal: goal().trim(), source: source === "ticket"
      ? { kind: source, ticket_id: ticket().trim() } : { kind: source } })
  }
  return <div class="fu-card">
    <label>{text("followups_goal")}
      <textarea rows={2} placeholder={text("followups_example")} dir="auto" value={goal()}
        onInput={e => setGoal(e.currentTarget.value)} />
    </label>
    <Show when={goal().trim() && !fits(goal(), 500)}><p role="alert" class="fu-warning">{text("followups_length", { count: 500 })}</p></Show>
    <fieldset class="fu-sources">
      <legend>{text("followups_access")}</legend>
      <For each={options}>{option =>
        <label><input type="radio" name="followup-source" checked={kind() === option}
          onChange={() => setKind(option)} />{text(`followups_source_${option}`)}</label>
      }</For>
    </fieldset>
    <Show when={kind() === "ticket"}>
      <label>{text("followups_ticket_id")}<input type="text" value={ticket()} spellcheck={false}
        onInput={e => setTicket(e.currentTarget.value)} /></label>
    </Show>
    <p class="fu-consent">{text(`followups_scope_${kind()}`)} {text("followups_consent")}</p>
    <div class="fu-line">
      <button type="button" class="fu-primary" disabled={!valid()} onClick={start}>
        <Play aria-hidden="true" />{text(props.data.paused ? "followups_queue" : "followups_allow")}
      </button>
      <Show when={props.cancel}>{cancel =>
        <button type="button" onClick={() => cancel()()}>{text("cancel_2cd0f3be")}</button>
      }</Show>
    </div>
  </div>
}

function SignalForm(props: { id: string; apply: FormProps["apply"]; cancel: () => void }) {
  const text = createUiText()
  const [note, setNote] = createSignal("")
  const send = () => {
    if (!fits(note(), 2000)) return
    const id = crypto.randomUUID?.() ?? Array.from(crypto.getRandomValues(new Uint8Array(16)), n => n.toString(16).padStart(2, "0")).join("")
    props.apply({ action: "signal", id: props.id, event_id: id, text: note().trim() })
  }
  return <>
    <label>{text("followups_signal")}<textarea rows={3} dir="auto" value={note()} onInput={e => setNote(e.currentTarget.value)} /></label>
    <small>{text("followups_signal_hint")}</small>
    <Show when={note().trim() && !fits(note(), 2000)}><p role="alert" class="fu-warning">{text("followups_length", { count: 2000 })}</p></Show>
    <div class="fu-line">
      <button type="button" class="fu-primary" disabled={!fits(note(), 2000)} onClick={send}>{text("followups_add_update")}</button>
      <button type="button" onClick={props.cancel}>{text("cancel_2cd0f3be")}</button>
    </div>
  </>
}

function WatchCard(props: WatchProps & { item: Watch; full: boolean }) {
  const text = createUiText()
  const { id, goal, source, reason, status, next_check_at, last_check_at, expires_at } = props.item
  const [editing, setEditing] = createSignal<"remove" | "signal">()
  const cancel = () => setEditing(undefined)
  const active = status === "active"
  const approval = status === "proposed" || status === "expired"
  return <article class="fu-card">
    <div class="fu-line">
      <span class="fu-tag">{text(`followups_status_${active && props.data.paused ? "queued" : status}`)}</span>
      <small>{text(`followups_source_${source.kind}`)}{source.kind === "ticket" && ` · ${source.ticket_id}`}</small>
    </div>
    <strong dir="auto">{goal}</strong>
    <Show when={approval}>
      <p class="fu-consent">{text(`followups_scope_${source.kind}`)} {text("followups_consent")}</p>
    </Show>
    <Show when={!(active && props.data.paused) && reason}>{why =>
      <p>{text(`followups_reason_${why()}`)}</p>
    }</Show>
    <div class="fu-times">
      <Show when={active && !props.data.paused && next_check_at}>{time =>
        <small>{text("followups_next", { time: props.date(time()) })}</small>
      }</Show>
      <Show when={last_check_at}>{time => <small>{text("followups_last", { time: props.date(time()) })}</small>}</Show>
      <Show when={ongoing(props.item) && expires_at}>{time =>
        <small>{text("followups_expiry", { time: props.date(time()) })}</small>
      }</Show>
    </div>
    <Show when={editing() === "remove"}>
      <p>{text("followups_remove_hint")}</p>
      <div class="fu-line">
        <button type="button" class="fu-danger" onClick={() => props.apply({ action: "remove", id })}>{text("followups_remove_now")}</button>
        <button type="button" onClick={cancel}>{text("cancel_2cd0f3be")}</button>
      </div>
    </Show>
    <Show when={editing() === "signal"}><SignalForm id={id} apply={props.apply} cancel={cancel} /></Show>
    <Show when={!editing()}>
      <div class="fu-line">
        <Show when={active && source.kind === "inbox" && !props.data.paused}>
          <button type="button" class="fu-primary" onClick={() => setEditing("signal")}>
            <MessageSquarePlus aria-hidden="true" />{text("followups_signal")}
          </button>
        </Show>
        <Show when={active}>
          <button type="button" onClick={() => props.apply({ action: "pause", id })}>
            <CirclePause aria-hidden="true" />{text("followups_pause")}
          </button>
        </Show>
        <Show when={!active && status !== "completed"}>
          <button type="button" class="fu-primary" disabled={approval && props.full} onClick={() => props.apply({ action: "resume", id })}>
            <Play aria-hidden="true" />{text(status === "expired" ? "followups_renew" : props.data.paused ? "followups_queue"
              : status === "proposed" ? "followups_allow" : "followups_resume")}
          </button>
        </Show>
        <button type="button" class="fu-danger" onClick={() => setEditing("remove")}>
          <Trash2 aria-hidden="true" />{text("followups_remove")}
        </button>
      </div>
    </Show>
  </article>
}

export function WatchList(props: WatchProps) {
  const text = createUiText()
  const watches = props.data.watches
  const full = watches.filter(ongoing).length >= watchLimit
  const [adding, setAdding] = createSignal(!watches.length)
  const rank = (w: Watch) => w.status === "proposed" ? 0 : ongoing(w) ? 1 : 2
  return <>
    <Show when={!full} fallback={<small>{text("followups_limit", { count: watchLimit })}</small>}>
      <Show when={adding()} fallback={
        <button type="button" class="fu-primary" onClick={() => setAdding(true)}><Plus aria-hidden="true" />{text("followups_new")}</button>
      }>
        <NewWatch {...props} cancel={watches.length ? () => setAdding(false) : undefined} />
      </Show>
    </Show>
    <For each={[...watches].sort((a, b) => rank(a) - rank(b))}>{item =>
      <WatchCard {...props} item={item} full={full} />
    }</For>
  </>
}
