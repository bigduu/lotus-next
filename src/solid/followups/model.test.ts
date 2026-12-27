import { expect, it } from "vitest"
import { defaultBriefs, fits, settingsError, snapshotStatus } from "./model"
import type { Watch } from "@services/personalFollowups"

it("defaults to the browser preferences and validates wall times, including overnight quiet hours", () => {
  const settings = defaultBriefs()
  expect(settings.language).toBe(navigator.language)
  expect(settings.timezone).toBe(Intl.DateTimeFormat().resolvedOptions().timeZone)
  expect(settingsError(settings)).toBeUndefined()
  expect(settingsError({ ...settings, timezone: "UTC", language: "auto" })).toBeUndefined()
  expect(settingsError({ ...settings, timezone: "Some/Unknown" })).toBe("followups_locale_error")
  expect(settingsError({ ...settings, morning: "24:00" })).toBe("followups_time_error")
  expect(settingsError({ ...settings, evening: settings.morning })).toBe("followups_time_error")
  const quiet = { ...settings, morning: "07:00", quiet_from: "22:00", quiet_until: "07:00" }
  expect(settingsError(quiet)).toBeUndefined()
  expect(settingsError({ ...quiet, morning: "06:59" })).toBe("followups_quiet_error")
  expect(settingsError({ ...quiet, evening: "22:00" })).toBe("followups_quiet_error")
  expect(settingsError({ ...quiet, quiet_from: "07:00" })).toBe("followups_quiet_error")
  expect(settingsError({ ...quiet, quiet_until: null })).toBe("followups_quiet_error")
  expect(settingsError({ ...quiet, quiet_from: "06:00", quiet_until: "08:00" })).toBe("followups_quiet_error")
  expect(settingsError({ ...quiet, morning: null })).toBeUndefined()
})

it("counts code points and never puts goal, report or ticket content in the notice", () => {
  expect(fits("   ", 500)).toBe(false)
  expect(fits("🌿".repeat(500), 500)).toBe(true)
  expect(fits("🌿".repeat(501), 500)).toBe(false)
  const watch: Watch = { id: "one", source: { kind: "ticket", ticket_id: "private" }, goal: "private",
    status: "active", reason: null, next_check_at: null, last_check_at: null, expires_at: null }
  expect(snapshotStatus({
    revision: "1", paused: true, settings: null, next_brief_at: null,
    watches: [watch, { ...watch, id: "two", status: "proposed" }, { ...watch, id: "three", status: "paused" }],
    reports: [{ id: "report", watch_id: "one", created_at: "2026-01-01T00:00:00Z", kind: "update", text: "private", read: false }],
  })).toEqual({ active: 1, paused: true, proposed: 1, unread: 1 })
})
