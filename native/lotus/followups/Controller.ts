import { batch, cleanup, computed, effect, signal, untracked } from "nsh"
import {
  briefDefaults, fits, ongoing, settingsError, snapshotStatus, watchLimit, watchRank, type FollowupView,
} from "../../../src/lib/followups/model"
import type {
  BriefSettings, FollowupAction, FollowupSnapshot, FollowupSource, FollowupStatus, Watch,
} from "../../../src/lib/followups/protocol"
import type { Conversation } from "../conversation"
import { OwnerCheckUnavailable } from "../OwnerFeature"
import { followupOwner } from "./Identity"
import { AccessLost, ActionRejected, feature, followupService } from "./Service"

type Rejection = "followups_conflict" | "followups_action_denied"
type Notice = Rejection | "ownerCheckUnavailable" | "followups_uncertain" |
  "followups_invalid" | "followups_unavailable" | "followups_updated"
type Source = FollowupSource["kind"]
type Edit = { kind: "new"; goal: string; source: Source; ticket: string } |
  { kind: "signal"; id: string; note: string }
type Step = () => void

export function validTicket(input: string) {
  const id = input.trim()
  if (!id || new TextEncoder().encode(id).length > 256) return false
  for (const ch of id) {
    const code = ch.charCodeAt(0)
    if (code < 32 || (code >= 127 && code <= 159)) return false
  }
  return true
}

export function createFollowups(chat: Conversation, currentAccount: () => boolean) {
  const denied = signal(false)
  const enabled = () => currentAccount() && !!chat.base() && !chat.connecting() && chat.owner() &&
    chat.capabilities().includes(feature) && !!supervisor.created() && !denied()
  const opened = () => enabled() && chat.panel() === "followups"
  const view = signal<FollowupView>("watches")
  const status = signal<FollowupStatus | undefined>(undefined)
  const snapshot = signal<FollowupSnapshot | undefined>(undefined)
  const notice = signal<Notice | undefined>(undefined)
  const editing = signal<Edit | undefined>(undefined)
  const settings = signal<BriefSettings | undefined>(undefined)
  const removing = signal<Watch | undefined>(undefined)
  const saving = signal(false), loading = signal(false), discarding = signal(false)
  const busy = () => loading() || saving()
  const blocked = () => !opened() || busy() || discarding() || !!supervisor.interrupted()
  const watches = computed(() => [...(snapshot()?.watches ?? [])].sort((a, b) => watchRank(a) - watchRank(b)))
  const full = () => watches().filter(ongoing).length >= watchLimit
  const unread = computed(() => snapshot()?.reports.filter((r) => !r.read) ?? [])
  const outdated = () => {
    const current = status(), data = snapshot()
    if (!current || !data) return false
    const shown = snapshotStatus(data)
    return current.active !== shown.active || current.unread !== shown.unread ||
      current.paused !== shown.paused || current.proposed !== shown.proposed
  }
  const locale = () => {
    let timezone = "UTC"
    try { timezone = Intl.DateTimeFormat().resolvedOptions().timeZone || timezone } catch {}
    return { timezone, language: chat.preferences.prefs().locale }
  }
  const original = () => snapshot()?.settings ?? briefDefaults(locale())
  const dirty = () => {
    const edit = editing()
    if (edit?.kind === "new") return !!(edit.goal || edit.ticket || edit.source !== "agenda")
    if (edit?.kind === "signal") return !!edit.note
    return view() === "briefs" && !!settings() && JSON.stringify(settings()) !== JSON.stringify(original())
  }
  const supervisor = followupOwner(chat, currentAccount, dirty)
  let afterDiscard: Step | undefined
  // Identity verification can delay the read after a rejected action.
  // Keep only its reason until this panel accepts a fresh snapshot or closes.
  let rejection: Rejection | undefined
  let api: ReturnType<typeof followupService> | undefined
  let lifetime = 0
  let poll: AbortController | undefined, request: AbortController | undefined

  function resetEditor() {
    afterDiscard = undefined
    discarding.set(false)
    editing.set(undefined)
    settings.set(undefined)
    removing.set(undefined)
  }
  function cancelPoll() {
    poll?.abort()
    poll = undefined
  }
  function close() {
    request?.abort()
    request = undefined
    rejection = undefined
    batch(() => {
      if (chat.panel() === "followups") chat.panel.set(null)
      loading.set(false)
      saving.set(false)
      snapshot.set(undefined)
      notice.set(undefined)
      resetEditor()
    })
  }
  function revoke() {
    cancelPoll()
    close()
    status.set(undefined)
    denied.set(true)
  }
  function guard(next: Step) {
    if (saving() || discarding() || !opened()) return
    if (!dirty()) return next()
    afterDiscard = next
    discarding.set(true)
  }
  function acceptDiscard() {
    const next = afterDiscard
    resetEditor()
    if (snapshot()) settings.set(original())
    if (opened() && !saving()) next?.()
  }
  function startEdit() {
    editing.set({ kind: "new", goal: "", source: "agenda", ticket: "" })
  }
  function accept(next: FollowupSnapshot) {
    batch(() => {
      resetEditor()
      snapshot.set(next)
      status.set(snapshotStatus(next))
      settings.set(original())
      if (view() === "watches" && !next.watches.length) startEdit()
    })
  }
  async function summary() {
    if (!api || !enabled() || supervisor.interrupted() || poll || busy()) return
    const controller = poll = new AbortController()
    const timer = setTimeout(() => controller.abort(), 12000)
    try {
      const next = await api.status(controller.signal)
      if (poll === controller && enabled()) status.set(next)
    } catch (error) {
      if (poll === controller && error instanceof AccessLost) revoke()
    } finally {
      clearTimeout(timer)
      if (poll === controller) poll = undefined
    }
  }
  async function load() {
    if (blocked() || !api) return
    cancelPoll()
    resetEditor()
    notice.set(undefined)
    loading.set(true)
    snapshot.set(undefined)
    const controller = request = new AbortController()
    const timer = setTimeout(() => controller.abort(), 18000)
    try {
      const next = await api.load(controller.signal)
      if (request !== controller || !opened()) return
      accept(next)
      notice.set(rejection)
      rejection = undefined
    } catch (error) {
      if (request !== controller || !opened()) return
      if (error instanceof AccessLost) revoke()
      else notice.set("followups_unavailable")
    } finally {
      clearTimeout(timer)
      if (request === controller) {
        request = undefined
        loading.set(false)
      }
    }
  }

  effect(() => {
    const base = chat.base(), caps = chat.capabilities(), account = supervisor.created()
    const active = currentAccount() && !!base && account && chat.owner() && !chat.connecting() && caps.includes(feature)
    const session = ++lifetime
    untracked(() => {
      cancelPoll()
      close()
      status.set(undefined)
      denied.set(false)
      api = undefined
    })
    if (!active) return
    const current = () => session === lifetime && enabled() && account === supervisor.created() &&
      base === chat.base() && caps === chat.capabilities()
    api = followupService(base, current, supervisor.verified)
    untracked(() => void summary())
    const interval = setInterval(() => { if (current()) void summary() }, 25000)
    cleanup(() => {
      ++lifetime
      cancelPoll()
      request?.abort()
      clearInterval(interval)
    })
  })

  async function apply(action: FollowupAction, source: FollowupSnapshot) {
    if (!api || blocked() || snapshot() !== source) return
    cancelPoll()
    const controller = request = new AbortController()
    const timer = setTimeout(() => controller.abort(), 20000)
    saving.set(true)
    notice.set(undefined)
    removing.set(undefined)
    const initial = !source.settings && (action.action === "start" || action.action === "resume")
    rejection = undefined
    try {
      const next = await api.apply(initial ? { ...action, ...locale() } : action, source, controller.signal)
      if (request !== controller || !opened()) return
      accept(next)
      notice.set("followups_updated")
    } catch (error) {
      if (request !== controller || !opened()) return
      if (error instanceof AccessLost) return revoke()
      if (error instanceof OwnerCheckUnavailable) {
        notice.set("ownerCheckUnavailable")
        return
      }
      const code = error instanceof ActionRejected ? error.status : 0
      if (code === 400) {
        notice.set("followups_invalid")
        return
      }
      resetEditor()
      snapshot.set(undefined)
      status.set(undefined)
      // A forbidden source may still permit cancellation. Check read access
      // once, without retrying the write. A lost receipt needs a manual read.
      if (code === 403) rejection = "followups_action_denied"
      else if (code === 409 || code === 412) rejection = "followups_conflict"
      else notice.set("followups_uncertain")
    } finally {
      clearTimeout(timer)
      if (request === controller) {
        request = undefined
        saving.set(false)
        if (rejection) void load()
      }
    }
  }
  function open() {
    if (!enabled() || chat.busy() || opened()) return
    rejection = undefined
    const state = status()
    view.set(state?.unread && !state.paused && !state.proposed ? "reports" : "watches")
    chat.panel.set("followups")
    void load()
  }
  function change(tab: FollowupView) {
    if (blocked() || tab === view()) return
    guard(() => {
      resetEditor()
      notice.set(undefined)
      view.set(tab)
      settings.set(original())
      if (tab === "watches" && !watches().length) startEdit()
    })
  }
  function submit() {
    const edit = editing(), data = snapshot()
    if (blocked() || !data) return
    if (edit?.kind === "new") {
      if (full() || !fits(edit.goal, 500)) return
      const ticket = edit.ticket.trim()
      if (edit.source === "ticket" && !validTicket(ticket)) return
      const source: FollowupSource = edit.source === "ticket" ? { kind: "ticket", ticket_id: ticket } : { kind: edit.source }
      void apply({ action: "start", goal: edit.goal.trim(), source }, data)
    } else if (edit?.kind === "signal" && fits(edit.note, 2000)) {
      void apply({ action: "signal", id: edit.id, event_id: crypto.randomUUID(), text: edit.note.trim() }, data)
    } else if (view() === "briefs" && settings() && !settingsError(settings()!)) {
      void apply({ action: "configure", settings: settings()! }, data)
    }
  }
  function command(action: FollowupAction) {
    const data = snapshot()
    if (data && !blocked()) guard(() => void apply(action, data))
  }
  return {
    enabled, opened, view, open, change, status, loading, saving, busy, blocked, snapshot, outdated,
    notice, watches, unread, full, editing, settings, removing, command, submit, locale,
    interrupted: supervisor.interrupted,
    refresh: () => {
      if (busy() || discarding() || !opened()) return
      if (supervisor.interrupted()) supervisor.retry()
      else guard(() => void load())
    },
    leave: () => guard(close),
    add: () => guard(startEdit),
    signal: (id: string) => guard(() => editing.set({ kind: "signal", id, note: "" })),
    cancel: () => guard(() => editing.set(undefined)),
    discarding, acceptDiscard,
    cancelDiscard: () => { afterDiscard = undefined; discarding.set(false) },
  }
}
export type Followups = ReturnType<typeof createFollowups>
