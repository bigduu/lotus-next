import type { BriefSettings, FollowupStatus } from "@services/personalFollowups"
import { briefDefaults } from "../../lib/followups/model"

export { fits, ongoing, settingsError, snapshotStatus, watchLimit, watchRank, type FollowupView } from "../../lib/followups/model"

export type FollowupLauncher = {
  readonly status?: FollowupStatus
  open: (opener: HTMLElement) => void
}

export function browserLocale() {
  return {
    language: navigator.language || "en",
    timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC",
  }
}

export function defaultBriefs(): BriefSettings {
  return briefDefaults(browserLocale())
}
