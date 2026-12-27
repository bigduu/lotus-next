import type { BriefSettings, FollowupSnapshot, FollowupStatus, Watch } from "@services/personalFollowups"

export type FollowupView = "watches" | "briefs" | "reports"

export type FollowupLauncher = {
  readonly status?: FollowupStatus
  open: (opener: HTMLElement) => void
}

export const watchLimit = 8
export const ongoing = (item: Watch) => ["active", "paused", "failed"].includes(item.status)
export const fits = (text: string, max: number) => !!text.trim() && [...text.trim()].length <= max

export function snapshotStatus(snapshot: FollowupSnapshot): FollowupStatus {
  return {
    active: snapshot.watches.filter(w => w.status === "active").length,
    proposed: snapshot.watches.filter(w => w.status === "proposed").length,
    unread: snapshot.reports.filter(r => !r.read).length,
    paused: snapshot.paused,
  }
}

export function browserLocale() {
  return {
    language: navigator.language || "en",
    timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC",
  }
}

export function defaultBriefs(): BriefSettings {
  return {
    ...browserLocale(),
    morning: "08:30", evening: null,
    quiet_from: null, quiet_until: null,
  }
}

export function settingsError(settings: BriefSettings): "followups_locale_error" | "followups_time_error" | "followups_quiet_error" | undefined {
  const { morning, evening, quiet_from: from, quiet_until: until, timezone, language } = settings
  if (!timezone.trim() || !/^[a-z0-9-]{1,35}$/i.test(language)) return "followups_locale_error"
  try {
    new Intl.DateTimeFormat(language === "auto" ? undefined : language, { timeZone: timezone })
  } catch {
    return "followups_locale_error"
  }
  if ([morning, evening, from, until].some(v => v !== null && !/^([01]\d|2[0-3]):[0-5]\d$/.test(v))
    || (morning !== null && morning === evening)) return "followups_time_error"
  if (from === null && until === null) return
  if (!from || !until || from === until || [morning, evening].some(v =>
    v !== null && (from < until ? v >= from && v < until : v >= from || v < until))) return "followups_quiet_error"
}
