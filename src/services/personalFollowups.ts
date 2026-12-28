import { apiClient } from "./api"

export type FollowupSource = { kind: "agenda" } | { kind: "ticket"; ticket_id: string } | { kind: "inbox" }
export type BriefSettings = {
  timezone: string
  language: string
  morning: string | null
  evening: string | null
  quiet_from: string | null
  quiet_until: string | null
}
export type Watch = {
  id: string
  goal: string
  source: FollowupSource
  status: "proposed" | "active" | "paused" | "completed" | "expired" | "failed"
  next_check_at: string | null
  last_check_at: string | null
  expires_at: string | null
  reason: "source" | "model" | "budget" | "quiet" | "waiting" | "owner" | "busy" | null
}
export type Report = {
  id: string
  watch_id: string | null
  kind: "morning" | "evening" | "update" | "completed" | "blocked"
  text: string
  created_at: string
  read: boolean
}
export type FollowupSnapshot = {
  revision: string
  paused: boolean
  settings: BriefSettings | null
  watches: Watch[]
  reports: Report[]
  next_brief_at: string | null
}
export type FollowupStatus = { unread: number; proposed: number; paused: boolean; active: number }
type InitialLocale = Partial<Pick<BriefSettings, "timezone" | "language">>
export type FollowupAction =
  | { action: "configure"; settings: BriefSettings }
  | ({ action: "start"; goal: string; source: FollowupSource } & InitialLocale)
  | ({ action: "resume"; id: string } & InitialLocale)
  | { action: "pause" | "remove"; id: string }
  | { action: "pause_all" | "resume_all" }
  | { action: "ack"; ids: string[] }
  | { action: "signal"; id: string; event_id: string; text: string }

const root = "personal/followups"
// A 307/308 can replay a POST body even when transport retries are disabled.
const options = (signal: AbortSignal): RequestInit => ({ signal, cache: "no-store", redirect: "error" })
const string = (v: unknown) => typeof v === "string"
const timestamp = (v: string | null) => v === null || (string(v) && Number.isFinite(Date.parse(v)))
const unique = (items: { id: string }[]) => Array.isArray(items)
  && items.every(item => string(item?.id) && !!item.id)
  && new Set(items.map(item => item.id)).size === items.length

// Never admit an unknown shape as writable or use a partial revision for a decision.
function checked(snapshot: FollowupSnapshot) {
  const settings = snapshot?.settings
  if (!string(snapshot?.revision) || !snapshot.revision || typeof snapshot.paused !== "boolean"
    || !timestamp(snapshot.next_brief_at)
    || (settings !== null && (!string(settings?.language) || !string(settings?.timezone)
      || ![settings.morning, settings.evening, settings.quiet_from, settings.quiet_until].every(v => v === null || string(v))))
    || !unique(snapshot.watches) || !snapshot.watches.every(item =>
      string(item.goal) && ["proposed", "active", "paused", "completed", "expired", "failed"].includes(item.status)
      && [item.next_check_at, item.last_check_at, item.expires_at].every(timestamp)
      && (item.reason === null || ["source", "model", "budget", "quiet", "waiting", "owner", "busy"].includes(item.reason))
      && (item.source?.kind === "agenda" || item.source?.kind === "inbox"
        || (item.source?.kind === "ticket" && string(item.source.ticket_id))))
    || !unique(snapshot.reports) || !snapshot.reports.every(item =>
      string(item.text) && typeof item.read === "boolean" && !!item.created_at && timestamp(item.created_at)
      && ["morning", "evening", "update", "completed", "blocked"].includes(item.kind))) {
    throw new Error("Invalid follow-up snapshot")
  }
  return snapshot
}

export const followupApi = {
  async status(signal: AbortSignal) {
    const status = await apiClient.getOnce<FollowupStatus>(root + "/status", options(signal))
    if (typeof status?.paused !== "boolean" || ![status.active, status.proposed, status.unread]
      .every(n => Number.isSafeInteger(n) && n >= 0)) throw new Error("Invalid follow-up status")
    // Only these four fields may leave the panel.
    return { unread: status.unread, proposed: status.proposed, active: status.active, paused: status.paused }
  },
  async load(signal: AbortSignal) {
    return checked(await apiClient.getOnce<FollowupSnapshot>(root, options(signal)))
  },
  async apply(action: FollowupAction, revision: string, signal: AbortSignal) {
    return checked(await apiClient.postOnce<FollowupSnapshot>(root + "/actions",
      { ...action, expected_revision: revision }, options(signal)))
  },
}
