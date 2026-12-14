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
