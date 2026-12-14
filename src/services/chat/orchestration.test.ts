import { expect, it, vi } from "vitest"
import { apiClient } from "@services/api"
import { orchestrationClient } from "./orchestration"

vi.mock("@services/api", () => ({ apiClient: { getOnce: vi.fn() } }))

it("requires all task deliveries to verify and rejects malformed V2 data without a legacy fallback", async () => {
  const receipt = { request: { delivery_task: "ship", conditions: [{ kind: "pr_merged", target: "1" }] },
    satisfied: true, timed_out: false, observations: ["satisfied"] }
  const snapshot = { session_id: "pm", created_at: "2026-12-13T13:00:00Z", ready: [], blocked: [],
    delivery_status: "verified", delivery: receipt, delivery_targets: [receipt] }
  vi.mocked(apiClient.getOnce).mockResolvedValueOnce(snapshot)
    .mockResolvedValueOnce({ ...snapshot, delivery_targets: [receipt, { ...receipt, satisfied: false }] })
    .mockResolvedValueOnce({ ...snapshot, scoped_actions_v2: { project_id: "p", items: [null] } })
  const read = () => orchestrationClient.read("pm", new AbortController().signal)
  expect(await read()).toEqual(snapshot)
  expect(await read()).toBeUndefined()
  expect(await read()).toBeUndefined()
})


it("never verifies an unknown delivery source or an unbound change", async () => {
  const spec = { id: "api", revision: 1, source: { provider: "gitlab", instance: "git.example", project_id: 62 } }
  const sample = (provider: string, target: string) => {
    const request = { delivery_task: "ship", delivery: true, repository: "group/mobile/client",
      delivery_v3: { ...spec, source: { ...spec.source, provider } }, conditions: [{ kind: "change_merged", target }] }
    const row = { request, satisfied: true, timed_out: false, observations: ["satisfied"] }
    return { session_id: "pm", created_at: "2026-12-13T13:00:00Z", ready: [], blocked: [],
      delivery_status: "verified", delivery: row, delivery_targets: [row] }
  }
  vi.mocked(apiClient.getOnce).mockResolvedValueOnce(sample("gitlab", "38"))
    .mockResolvedValueOnce(sample("unknown", "38")).mockResolvedValueOnce(sample("gitlab", "unbound"))
  const read = () => orchestrationClient.read("pm", new AbortController().signal)
  expect(await read()).toBeDefined()
  expect(await read()).toBeUndefined()
  expect(await read()).toBeUndefined()
})
