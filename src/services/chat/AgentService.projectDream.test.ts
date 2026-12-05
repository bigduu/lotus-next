import { expect, it, vi } from "vitest"

const mock = vi.hoisted(() => ({ postOnce: vi.fn() }))
vi.mock("@services/api", () => ({ apiClient: mock }))
import { agentClient } from "./AgentService"

it("submits Project Dream once through the Session endpoint with the model maintenance deadline", async () => {
  const result = { success: true, session_id: "fixture/session", project_id: "fixture-project", dream_generated: true }
  mock.postOnce.mockResolvedValue(result)
  await expect(agentClient.runProjectDream(result.session_id)).resolves.toBe(result)
  expect(mock.postOnce).toHaveBeenCalledExactlyOnceWith(
    "sessions/fixture%2Fsession/project-dream/run", undefined, { logicalTimeoutMs: 310_000 },
  )
})
