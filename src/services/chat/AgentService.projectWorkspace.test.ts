import { beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError, NetworkRequestError } from "@services/api/errors";

const api = vi.hoisted(() => ({ post: vi.fn() }));
vi.mock("@services/api", () => ({ apiClient: api }));

import { agentClient, type ChatRequest } from "./AgentService";

const request = (overrides: Partial<ChatRequest> = {}): ChatRequest => ({
  message: "Inspect this workspace",
  model: "gpt-5",
  workspace_path: "/workspace/zenith",
  ...overrides,
});

const workspaceConflict = (overrides: Record<string, unknown> = {}): ApiError =>
  new ApiError(
    "Workspace belongs to another Project",
    409,
    "Conflict",
    JSON.stringify({
      error: { code: "project_workspace_conflict" },
      workspace: "/workspace/zenith",
      owner_project_id: "project-zenith",
      session_project_id: "unassigned",
      ...overrides,
    }),
  );

beforeEach(() => {
  api.post.mockReset();
});

describe("new chat Project admission", () => {
  it.each([
    ["legacy owner", {}, { idempotencyKey: "original-key" }, { "Idempotency-Key": "original-key" }],
    ["shared folder", { owner_project_id: undefined, candidate_project_ids: ["a", "b"] },
      { localMessageId: "local-key" }, { "Bamboo-Chat-Mode": "local-jsonl", "Bamboo-Chat-Message-Id": "local-key" }],
  ] as const)("requires an explicit choice on a %s conflict", async (_label, conflict, transport, headers) => {
    const error = workspaceConflict(conflict);
    api.post.mockRejectedValueOnce(error);
    const input = request();
    await expect(agentClient.sendMessage({ ...input, ...transport })).rejects.toBe(error);
    expect(api.post).toHaveBeenCalledExactlyOnceWith("chat", input, { headers });
  });

  it.each([
    ["an existing session", request({ session_id: "session-1" })],
    ["an explicit Project", request({ project_id: "project-other" })],
    ["no explicit Workspace", request({ workspace_path: undefined })],
  ])("does not adopt an owner for %s", async (_label, initial) => {
    const error = workspaceConflict();
    api.post.mockRejectedValueOnce(error);

    await expect(agentClient.sendMessage(initial)).rejects.toBe(error);
    expect(api.post).toHaveBeenCalledExactlyOnceWith("chat", initial);
  });

  it.each([
    ["malformed JSON", new ApiError("Conflict", 409, "Conflict", "not-json")],
    ["another HTTP error", new ApiError("Denied", 403, "Forbidden")],
    ["an ambiguous network failure", new NetworkRequestError()],
    [
      "another conflict code",
      workspaceConflict({ error: { code: "session_project_reassignment_required" } }),
    ],
    ["an assigned session receipt", workspaceConflict({ session_project_id: "project-other" })],
    ["a missing owner", workspaceConflict({ owner_project_id: null })],
  ])("does not retry %s", async (_label, error) => {
    const initial = request();
    api.post.mockRejectedValueOnce(error);

    await expect(agentClient.sendMessage(initial)).rejects.toBe(error);
    expect(api.post).toHaveBeenCalledExactlyOnceWith("chat", initial);
  });
});
