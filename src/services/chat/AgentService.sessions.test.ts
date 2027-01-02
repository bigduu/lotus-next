import { beforeEach, describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn(), patch: vi.fn() }));
vi.mock("@services/api", () => ({ apiClient: api }));

import { agentClient, isThinkingMode, type ListSessionsResponse } from "./AgentService";
import { ApiError } from "../api/errors";
import { isSessionExecutionBlocked, observeSessionExecutionConflict, readSessionExecutionDetail } from "./sessionExecutionCompatibility";

const emptyPage = (): ListSessionsResponse => ({
  sessions: [],
  total: 0,
  limit: 200,
  offset: 0,
});

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
}

beforeEach(() => {
  api.get.mockReset().mockResolvedValue(emptyPage());
  api.post.mockReset();
  api.patch.mockReset();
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

  it.each([
    [{ category: "*" }, "category=*"],
    [{ category: "__new__" }, "category=__new__"],
    [{ category: "R&D / 值班" }, "category=R%26D+%2F+%E5%80%BC%E7%8F%AD"],
    [{ uncategorized: true as const }, "uncategorized=true"],
  ] as const)("keeps Project and category scope across Session pages (%j)", async (filter, suffix) => {
    await agentClient.listSessions({ kind: "root", project_id: "project/a", offset: 50, ...filter });
    expect(api.get).toHaveBeenCalledExactlyOnceWith(
      `sessions?offset=50&kind=root&project_id=project%2Fa&${suffix}`,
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
    const first = deferred<typeof reply>();
    api.get.mockReturnValueOnce(first.promise).mockResolvedValue(reply);

    const mode = agentClient.getSession("long/a", options);
    const compatibility = agentClient.getSession("long/a", options);
    expect(api.get).toHaveBeenCalledOnce();
    await agentClient.getSession("long/b", options);
    await agentClient.getSession("long/a");
    expect(api.get).toHaveBeenCalledTimes(3);

    first.resolve(reply);
    await expect(Promise.all([mode, compatibility])).resolves.toEqual([reply, reply]);
    await agentClient.getSession("long/a", options);
    expect(api.get).toHaveBeenCalledTimes(4);
  });

  it("does not share a pre-PATCH detail when revisiting a session after a model switch", async () => {
    const id = "child/revisited";
    const options = { shareObservation: true };
    const first = deferred<{ session: { id: string; model: string } }>();
    const saved = { session: { id, model: "b" } };
    api.get.mockReturnValueOnce(first.promise).mockResolvedValueOnce(saved);
    api.patch.mockResolvedValueOnce(saved);
    const initial = agentClient.getSession(id, options);
    await expect(agentClient.patchSession(id, { model: "b" })).resolves.toEqual(saved);
    const revisit = agentClient.getSession(id, options);
    first.resolve({ session: { id, model: "a" } });
    await initial;
    await expect(revisit).resolves.toEqual(saved);
    expect(api.get).toHaveBeenCalledTimes(2);
  });

  it("replaces an older shared request when a fresh observation starts", async () => {
    const id = "long/revisited";
    const options = { shareObservation: true };
    const stale = { session: { id, updated_at: "old" } };
    const current = { session: { id, updated_at: "current" } };
    const first = deferred<typeof stale>();
    const replacement = deferred<typeof current>();
    api.get.mockReturnValueOnce(first.promise).mockResolvedValueOnce(current).mockReturnValueOnce(replacement.promise);

    const initial = agentClient.getSession(id, options);
    await expect(agentClient.getSession(id)).resolves.toEqual(current);
    const revisit = agentClient.getSession(id, options);
    expect(api.get).toHaveBeenCalledTimes(3);

    first.resolve(stale);
    await expect(initial).resolves.toEqual(stale);
    const sameVisit = agentClient.getSession(id, options);
    expect(api.get).toHaveBeenCalledTimes(3);
    replacement.resolve(current);
    await expect(Promise.all([revisit, sameVisit])).resolves.toEqual([current, current]);
  });

  it("reads a new observation after a typed compatibility refusal", async () => {
    const id = "long/refused";
    const options = { shareObservation: true };
    const conflict = {
      session_version: 2, current_session_version: 1, status: "conflict",
      history_readable: true, execution_allowed: false, conflicts: [],
    };
    const stale = { session: { id, execution_compatibility: { ...conflict, status: "compatible", execution_allowed: true } } };
    const initial = deferred<typeof stale>();
    api.get.mockReturnValueOnce(initial.promise).mockResolvedValueOnce({ session: { id, execution_compatibility: conflict } });

    const earlier = readSessionExecutionDetail(id, options);
    expect(observeSessionExecutionConflict(id, new ApiError("unsupported", 409, "", JSON.stringify({
      session_id: id, error: { code: "session_execution_incompatible" }, compatibility: conflict,
    })))).toBe(true);
    const revisit = readSessionExecutionDetail(id, options);
    initial.resolve(stale);
    await Promise.all([earlier, revisit]);
    expect(api.get).toHaveBeenCalledTimes(2);
    expect(isSessionExecutionBlocked(id)).toBe(true);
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
