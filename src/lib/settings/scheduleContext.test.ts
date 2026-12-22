import { expect, it } from "vitest"
import type { ScheduleEntry } from "@services/chat/AgentService"
import { buildRunConfig, DEFAULT_FORM_VALUES, scheduleToFormValues } from "./scheduleModel"

it("defaults to shared context and carries the isolation choice through schedule edits", () => {
  expect(buildRunConfig(DEFAULT_FORM_VALUES).isolated_context).toBe(false)
  const original = { reasoning_effort: "medium" as const, auto_execute: true }
  const legacy = { name: "Daily", trigger: { type: "daily", hour: 9, minute: 0 }, run_config: original } as ScheduleEntry
  expect(scheduleToFormValues(legacy).isolated_context).toBe(false)
  const run_config = { ...original, isolated_context: true }
  const form = scheduleToFormValues({ ...legacy, run_config })
  expect(form.isolated_context).toBe(true)
  expect(buildRunConfig({ ...form, isolated_context: false }, run_config))
    .toMatchObject({ ...original, isolated_context: false })
})
