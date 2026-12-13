import { expect, it } from "vitest"
import { sessionRunTitle } from "./sessionRunTitle"

it.each(["", ".123", ".316602", ".123456789"])("recognizes the scheduler's UTC suffix with fraction %s", (fraction) => {
  const at = `2026-12-12T07:29:59${fraction}+00:00`
  const title = `Merge (strict) (${at})`
  const result = sessionRunTitle(title, "en-US")!
  expect(result.name).toBe("Merge (strict)")
  expect(result.datetime).toBe(at)
  expect(result.clock).toMatch(/^\d\d:\d\d:59$/)
  expect(result.label).toContain(result.clock)
  expect(result.label).toContain("2026")
  expect(result.label).not.toContain("+00:00")
  expect(sessionRunTitle(title, "ja-JP")?.full).not.toBe(result.full)
})

it.each([
  "Renamed", "Draft (2026-12-12)", "Only a time (2026-12-12T07:29:59)",
  "Wrong day (2026-02-30T07:29:59+00:00)", "Invalid (2026-13-01T07:29:59+00:00)",
  "Not UTC (2026-12-12T07:29:59+08:00)", "Note (2026-12-12T07:29:59+00:00) extra",
  " (2026-12-12T07:29:59+00:00)",
])("keeps a non-scheduler title intact: %s", (title) => {
  expect(sessionRunTitle(title, "en-US")).toBeUndefined()
})
