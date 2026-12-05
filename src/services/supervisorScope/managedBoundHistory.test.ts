import { beforeEach, expect, it, vi } from "vitest"
import { apiClient } from "@services/api"
import { decodeManagedSessions, managedSessionsClient } from "./managedSessions"
import { currentUserManagedSessionsFixture } from "./testFixtures"

vi.mock("@services/api", () => ({ apiClient: { get: vi.fn(), postOnce: vi.fn(), putOnce: vi.fn() }, isApiError: vi.fn(() => false) }))
vi.mock("@services/chat/AgentService", () => ({ agentClient: { listSessions: vi.fn() } }))
const directory = () => {
  const value = currentUserManagedSessionsFixture()
  return { ...value, capabilities: { ...value.capabilities, current_user_bound_history_v1: true } }
}
const select = () => {
  const page = directory()
  return { supervisor: page.scope.supervisor, target: page.sessions[0]!.current_user_target! }
}
const bound = () => {
  const { supervisor, target } = select()
  return { session_id: target.session_id, supervisor, current_user_target: target,
    history_snapshot_source: "durable", bound_token_usage: null, messages: [{ id: "m1", role: "assistant", content: "Synthetic answer", created_at: "2026-10-27T00:00:00Z" }] }
}
beforeEach(() => vi.clearAllMocks())
it("retains the producer's supported capability and distinguishes an older producer", () => {
  expect(decodeManagedSessions(directory()).capabilities.current_user_bound_history_v1).toBe(true)
  const older = currentUserManagedSessionsFixture()
  expect(decodeManagedSessions({ ...older, capabilities: { managed_sessions_http_v1: true, supervisor_current_user_scope_v1: true } }).capabilities.current_user_bound_history_v1).toBeUndefined()
})
it("reads the exact target through the bound endpoint and preserves its history", async () => {
  vi.mocked(apiClient.postOnce).mockResolvedValue(bound())
  await expect(managedSessionsClient.readBoundHistory(select())).resolves.toEqual(bound())
  expect(apiClient.postOnce).toHaveBeenCalledExactlyOnceWith("supervisor/default/sessions/root-a/history", select(), { cache: "no-store" })
  expect(apiClient.get).not.toHaveBeenCalled()
})
it("sends a page query inside the bound target request", async () => {
  const page = { limit: 100, before_message_id: "m2" }
  const signal = new AbortController().signal
  vi.mocked(apiClient.postOnce).mockResolvedValue(bound())
  await managedSessionsClient.readBoundHistory(select(), { page, signal })
  expect(apiClient.postOnce).toHaveBeenCalledExactlyOnceWith("supervisor/default/sessions/root-a/history",
    { ...select(), query: page }, { cache: "no-store", signal })
})
it("keeps a forward delta inside the exact bound request", async () => {
  vi.mocked(apiClient.postOnce).mockResolvedValue(bound())
  await managedSessionsClient.readBoundHistory(select(), { sinceMessageId: "previous" })
  expect(apiClient.postOnce).toHaveBeenCalledExactlyOnceWith("supervisor/default/sessions/root-a/history",
    { ...select(), query: { since_message_id: "previous" } }, { cache: "no-store" })
  expect(apiClient.get).not.toHaveBeenCalled()
})
it("keeps a missing required cursor bound to the selected target without fetching a full history", async () => {
  const miss = { ...bound(), cursor_found: false, is_delta: false, truncated: false, messages: [] }
  vi.mocked(apiClient.postOnce).mockResolvedValue(miss)
  const signal = new AbortController().signal
  await expect(managedSessionsClient.readBoundHistory(select(), { sinceMessageId: "queued", requireCursor: true, signal })).resolves.toEqual(miss)
  expect(apiClient.postOnce).toHaveBeenCalledExactlyOnceWith("supervisor/default/sessions/root-a/history",
    { ...select(), query: { since_message_id: "queued", require_cursor: true } }, { cache: "no-store", signal })
  expect(apiClient.get).not.toHaveBeenCalled()
})
it.each([
  { current_user_target: { ...select().target, authority_sha256: "f".repeat(64) } },
  { current_user_target: { ...select().target, ancestry_sha256: "f".repeat(64) } },
  { supervisor: { ...select().supervisor, incarnation_id: "22222222-2222-4222-8222-222222222222" } },
  { session_id: "other" }, { messages: null }, { history_snapshot_source: "unknown" },
  { history_snapshot_source: "matched_cache" }, { bound_token_usage: undefined }, { bound_token_usage: { total_tokens: 1 } },
])("rejects a mismatched or malformed bound response %# without falling back", async (patch) => {
  vi.mocked(apiClient.postOnce).mockResolvedValue({ ...bound(), ...patch })
  await expect(managedSessionsClient.readBoundHistory(select())).rejects.toThrow()
  expect(apiClient.get).not.toHaveBeenCalled()
})
it("retains a refused bound read without falling back to the weaker history endpoint", async () => {
  const failure = new Error("target changed")
  vi.mocked(apiClient.postOnce).mockRejectedValue(failure)
  await expect(managedSessionsClient.readBoundHistory(select())).rejects.toBe(failure)
  expect(apiClient.get).not.toHaveBeenCalled()
})

it("does not treat an older or unsupported producer as an atomic history reader", async () => {
  const page = directory(), selected = select()
  const legacy = { ...page, capabilities: { managed_sessions_http_v1: true as const, supervisor_current_user_scope_v1: true as const } }
  vi.spyOn(managedSessionsClient, "read").mockResolvedValueOnce(legacy).mockResolvedValueOnce({ ...page, capabilities: { ...page.capabilities, current_user_bound_history_v1: false } })
  const { revalidateManagedSelection } = await import("./managedSessions")
  await expect(revalidateManagedSelection(selected, () => true)).resolves.toBe(false)
  await expect(revalidateManagedSelection(selected, () => true)).resolves.toBe(false)
  expect(apiClient.postOnce).not.toHaveBeenCalled()
})


it("requests complete clear evidence only for the explicit bound readback", async () => {
  const response = { ...bound(), messages: [], is_delta: false, truncated: false,
    bound_clear_evidence: { full_message_count: 0, execution_active: false, has_pending_question: false, has_pending_approval: false } }
  vi.mocked(apiClient.postOnce).mockResolvedValue(response)
  await expect(managedSessionsClient.readBoundHistory(select(), { clearReadback: true })).resolves.toEqual(response)
  expect(apiClient.postOnce).toHaveBeenCalledExactlyOnceWith("supervisor/default/sessions/root-a/history",
    { ...select(), clear_readback: true }, { cache: "no-store" })
  expect(apiClient.get).not.toHaveBeenCalled()
})

it.each([
  { bound_clear_evidence: undefined },
  { bound_clear_evidence: { full_message_count: -1, execution_active: false, has_pending_question: false, has_pending_approval: false } },
  { bound_clear_evidence: { full_message_count: 0, execution_active: null, has_pending_question: false, has_pending_approval: false } },
  { is_delta: true }, { truncated: true }, { is_delta: undefined },
  { current_user_target: { ...select().target, authority_sha256: "f".repeat(64) } },
])("fails closed on incomplete or mismatched clear evidence %#", async (patch) => {
  vi.mocked(apiClient.postOnce).mockResolvedValue({ ...bound(), messages: [], is_delta: false, truncated: false,
    bound_clear_evidence: { full_message_count: 0, execution_active: false, has_pending_question: false, has_pending_approval: false }, ...patch })
  await expect(managedSessionsClient.readBoundHistory(select(), { clearReadback: true })).rejects.toThrow()
  expect(apiClient.get).not.toHaveBeenCalled()
})
