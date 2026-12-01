import { beforeEach, describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn() }));
vi.mock("@services/api", () => ({ apiClient: api }));

import { agentClient, isThinkingMode, type ListSessionsResponse } from "./AgentService";

const emptyPage = (): ListSessionsResponse => ({
  sessions: [],
  total: 0,
  limit: 200,
  offset: 0,
});

beforeEach(() => {
  api.get.mockReset().mockResolvedValue(emptyPage());
  api.post.mockReset();
});

describe("session index transport", () => {
  it("opens the canonical Supervisor through the owner bootstrap route without a chat message", async () => {
    api.post.mockResolvedValue({ session_id: "bamboo-default-supervisor", incarnation_id: "550e8400-e29b-41d4-a716-446655440000", created: true });
    await agentClient.ensureDefaultSupervisor();
    expect(api.post).toHaveBeenCalledExactlyOnceWith("supervisor/default", {});
    expect(api.get).not.toHaveBeenCalled();
  });

  it.each([
    { session_id: "ordinary", incarnation_id: "id" },
    { session_id: "bamboo-default-supervisor" },
  ])("rejects a response that does not confirm the Supervisor authority %j", async (receipt) => {
    api.post.mockResolvedValue(receipt);
    await expect(agentClient.ensureDefaultSupervisor()).rejects.toThrow("did not confirm");
  });
  it("encodes the filtered pagination contract without losing opaque root ids", async () => {
    await agentClient.listSessions({
      limit: 25,
      offset: 50,
      kind: "child",
      root_session_id: "root/a ?",
    });

    expect(api.get).toHaveBeenCalledExactlyOnceWith(
      "sessions?limit=25&offset=50&kind=child&root_session_id=root%2Fa+%3F",
    );
  });

  it("keeps the unfiltered route available for explicit compatibility callers", async () => {
    await expect(agentClient.listSessions()).resolves.toEqual(emptyPage());
    expect(api.get).toHaveBeenCalledExactlyOnceWith("sessions");
  });

  it("encodes a persisted session id for detail-based restore", async () => {
    api.get.mockResolvedValueOnce({ session: { id: "child/a" } });
    await agentClient.getSession("child/a");
    expect(api.get).toHaveBeenCalledExactlyOnceWith("sessions/child%2Fa", { cache: "no-store" });
  });

  it("shares only concurrent observations of the same session", async () => {
    const options = { shareObservation: true };
    const reply = { session: { id: "long/a" } };
    let resolveFirst!: (value: typeof reply) => void;
    const first = new Promise<typeof reply>((resolve) => { resolveFirst = resolve; });
    api.get.mockReturnValueOnce(first).mockResolvedValue(reply);

    const mode = agentClient.getSession("long/a", options);
    const compatibility = agentClient.getSession("long/a", options);
    expect(api.get).toHaveBeenCalledOnce();
    await agentClient.getSession("long/b", options);
    await agentClient.getSession("long/a");
    expect(api.get).toHaveBeenCalledTimes(3);

    resolveFirst(reply);
    await expect(Promise.all([mode, compatibility])).resolves.toEqual([reply, reply]);
    await agentClient.getSession("long/a", options);
    expect(api.get).toHaveBeenCalledTimes(4);
  });

  it("uses message-free mode operations and the same recovery identity", async () => {
    const input = { operationId: "2:550e8400-e29b-41d4-a716-446655440000", birthToken: "a".repeat(64), expectedEpoch: 2, enabled: true };
    await agentClient.selectRootMode("root/a", input);
    await agentClient.recoverRootMode("root/a", input);
    const body = { birth_token: input.birthToken, expected_epoch: 2, enabled: true, thinking_mode: "ultra" };
    expect(api.post.mock.calls).toEqual([
      ["sessions/root%2Fa/root-mode-operations/2%3A550e8400-e29b-41d4-a716-446655440000", body],
      ["sessions/root%2Fa/root-mode-operations/2%3A550e8400-e29b-41d4-a716-446655440000/recover", body],
    ]);
  });
});

describe("product thinking mode", () => {
  it("recovers a disabled v2 identity with canonical standard mode", async () => {
    const input = { operationId: "3:550e8400-e29b-41d4-a716-446655440000", birthToken: "b".repeat(64), expectedEpoch: 3, enabled: false };
    await agentClient.recoverRootMode("root", input);
    expect(api.post).toHaveBeenCalledWith(expect.stringContaining(input.operationId.replace(":", "%3A")), {
      birth_token: input.birthToken, expected_epoch: 3, enabled: false, thinking_mode: "standard",
    });
  });
  it.each(["standard", "ultra"])("accepts exact mode %s", (mode) => {
    expect(isThinkingMode(mode)).toBe(true);
  });
  it.each(["max", "Ultra", " ultra", "ultra\n", "", null, undefined, true])("rejects malformed mode %s", (mode) => {
    expect(isThinkingMode(mode)).toBe(false);
  });
});
