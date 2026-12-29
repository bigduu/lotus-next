import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError, RequestTimeoutError } from "@services/api/errors";
import { createStore } from "zustand/vanilla";
import { DEFAULT_SUPERVISOR_SESSION_ID } from "@/lib/supervisor";
import {
  agentClient,
  type ListSessionsQuery,
  type ListSessionsResponse,
  type SessionSummary,
} from "@services/chat/AgentService";
import type { AppState } from "../../";
import { createChatSlice } from "../chatSessionSlice";
import { sessionSummaryToChatItem } from "./messageMapping";
import {
  applySessionsList,
  executeForcedRefreshChats,
  executeLoadSubagentSessions,
  executeRefreshChats,
  listAllSessionPages,
} from "./refreshChats";

const summary = (
  id: string,
  options: {
    kind?: "root" | "child";
    rootSessionId?: string;
    parentSessionId?: string | null;
    subagentCount?: number;
    title?: string;
  } = {},
): SessionSummary => {
  const kind = options.kind ?? "root";
  const rootSessionId = options.rootSessionId ?? id;
  return {
    id,
    kind,
    title: options.title ?? `Session ${id}`,
    title_version: 0,
    pinned: false,
    parent_session_id: options.parentSessionId ?? (kind === "child" ? rootSessionId : null),
    root_session_id: rootSessionId,
    spawn_depth: kind === "child" ? 1 : 0,
    model: "fixture-model",
    created_at: "2026-09-16T00:00:00Z",
    updated_at: "2026-09-16T00:00:00Z",
    last_activity_at: "2026-09-16T00:00:00Z",
    message_count: 0,
    has_attachments: false,
    is_running: false,
    subagent_count: options.subagentCount ?? 0,
  };
};

const page = (
  sessions: SessionSummary[],
  offset: number,
  nextOffset?: number,
  total = sessions.length + (nextOffset ?? offset),
): ListSessionsResponse => ({
  sessions,
  total,
  limit: 2,
  offset,
  ...(nextOffset === undefined ? {} : { next_offset: nextOffset }),
});

const minimalStore = (sessions: SessionSummary[]) =>
  createStore<AppState>(() => ({
    chats: sessions.map(sessionSummaryToChatItem),
    currentSessionId: sessions[0]?.id ?? null,
    latestActiveSessionId: sessions[0]?.id ?? null,
    sessionIndexRevision: 0,
    executionBySession: {},
    reconcileSessionPermissionModes: vi.fn(),
  }) as unknown as AppState);

const chatStore = () =>
  createStore<AppState>()((set, get, api) => ({
    ...createChatSlice(set, get, api),
    executionBySession: {},
    resetSessionPermissionModes: vi.fn(),
    reconcileSessionPermissionModes: vi.fn(),
  }) as unknown as AppState);

const deferred = <T,>() => {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
};

afterEach(() => {
  vi.restoreAllMocks();
});

describe("session restoration during provider startup", () => {
  it("restores from current membership after a feed refresh races provider startup", async () => {
    const store = chatStore();
    const defaults = deferred<void>();
    const current = summary("current");
    const list = vi.spyOn(agentClient, "listSessions")
      .mockResolvedValueOnce(page([summary("removed")], 0))
      .mockResolvedValueOnce(page([current], 0));
    vi.spyOn(agentClient, "getRunningSessions").mockResolvedValue({ sessions: [] });
    const loadHistory = vi.fn(async () => {});
    store.setState({ loadChatHistory: loadHistory });

    const restore = store.getState().loadChats("current", defaults.promise);
    await vi.waitFor(() => expect(list).toHaveBeenCalledTimes(1));
    applySessionsList([current], store.setState, { kind: "roots" });
    defaults.resolve();
    await restore;

    expect(list).toHaveBeenCalledTimes(2);
    expect(store.getState().chats.map(chat => chat.id)).toEqual(["current"]);
    expect(store.getState().currentSessionId).toBe("current");
    expect(loadHistory).toHaveBeenCalledWith("current");
  });

  it("waits for provider defaults before exposing a failed foreground read", async () => {
    const defaults = deferred<void>();
    const error = new Error("Startup index unavailable");
    vi.spyOn(agentClient, "listSessions").mockRejectedValueOnce(error);
    const failed = vi.fn();
    const restore = chatStore().getState().loadChats(null, defaults.promise).catch(failed);

    await new Promise(resolve => setTimeout(resolve, 0));
    expect(failed).not.toHaveBeenCalled();
    defaults.resolve();
    await restore;
    expect(failed).toHaveBeenCalledWith(error);
  });
});

describe("session activity after reconnect", () => {
  it("keeps the cached wait unconfirmed until a read on the new connection succeeds", async () => {
    const session = summary("root");
    const waiting = { ...session, activity: "waiting_bash" as const, last_run_status: "suspended" };
    const store = minimalStore([waiting]);
    store.setState({ agentAvailability: true, pendingSessionActivityRefresh: null });
    const oldRead = deferred<ListSessionsResponse>();
    const newRead = deferred<ListSessionsResponse>();
    const list = vi.spyOn(agentClient, "listSessions")
      .mockReturnValueOnce(oldRead.promise)
      .mockReturnValueOnce(newRead.promise);

    const oldRefresh = executeRefreshChats(store.setState, store.getState);
    const reconnectToken = {};
    store.setState({ agentAvailability: true, pendingSessionActivityRefresh: reconnectToken });
    const reconnect = executeForcedRefreshChats(store.setState, store.getState);

    oldRead.resolve(page([], 0));
    await oldRefresh;
    await vi.waitFor(() => expect(list).toHaveBeenCalledTimes(2));
    expect(store.getState().chats[0].activity).toBe("waiting_bash");
    expect(store.getState().pendingSessionActivityRefresh).toBe(reconnectToken);

    newRead.resolve(page([{ ...session, activity: "terminal", last_run_status: "completed" }], 0));
    await reconnect;
    expect(store.getState().chats[0].activity).toBe("terminal");
    expect(store.getState().pendingSessionActivityRefresh).toBeNull();
  });

  it("refreshes after an overlapping request fails and leaves a failed reconnect read unconfirmed", async () => {
    const session = summary("root");
    const store = minimalStore([session]);
    const oldRead = deferred<ListSessionsResponse>();
    vi.spyOn(agentClient, "listSessions")
      .mockReturnValueOnce(oldRead.promise)
      .mockRejectedValueOnce(new Error("status unavailable"))
      .mockResolvedValueOnce(page([session], 0));
    vi.spyOn(console, "error").mockImplementation(() => {});

    const oldRefresh = executeRefreshChats(store.setState, store.getState);
    const reconnectToken = {};
    store.setState({ agentAvailability: true, pendingSessionActivityRefresh: reconnectToken });
    const reconnect = executeForcedRefreshChats(store.setState, store.getState);
    const oldFailure = expect(oldRefresh).rejects.toThrow("connection lost");
    const reconnectFailure = expect(reconnect).rejects.toThrow("status unavailable");
    oldRead.reject(new Error("connection lost"));
    await Promise.all([oldFailure, reconnectFailure]);

    expect(store.getState().pendingSessionActivityRefresh).toBe(reconnectToken);
    await executeForcedRefreshChats(store.setState, store.getState);
    expect(store.getState().pendingSessionActivityRefresh).toBeNull();
  });
});

it("applies a category only to the active root, retaining its child tree, pin and messages", () => {
  const store = chatStore();
  const root = sessionSummaryToChatItem({ ...summary("root", { subagentCount: 1 }), category: null, pinned: true });
  const child = sessionSummaryToChatItem(summary("child", { kind: "child", rootSessionId: "root" }));
  store.setState({ chats: [root, child], currentSessionId: root.id });
  for (const chat of [root, child]) {
    store.getState().applyServerCategory({ type: "session_category_updated", session_id: chat.id,
      updated_at: "2026-09-16T00:00:00Z", metadata_version: 4, category: "*" });
  }
  const state = store.getState();
  expect(state.currentSessionId).toBe(root.id);
  expect(state.chats[0]).toMatchObject({ category: "*", pinned: true });
  expect(state.chats[0].messages).toBe(root.messages);
  expect(state.chats[1]).toBe(child);
});

it("keeps an explicit category clear through stale event replay and an older index page", () => {
  const store = chatStore();
  const row = { ...summary("current"), project_id: "p", category: "Support" };
  applySessionsList([row], store.setState, { kind: "roots" });
  const clear = { type: "session_category_updated" as const, session_id: row.id, project_id: "p",
    updated_at: "2026-09-16T00:00:00.000123Z", metadata_version: 4, category: null };
  store.getState().applyServerCategory(clear);
  store.getState().applyServerCategory({ ...clear, metadata_version: 3, category: "Old" });
  store.getState().applyServerCategory({ ...clear, metadata_version: 5, project_id: "other", category: "Wrong" });
  applySessionsList([row], store.setState, { kind: "roots" });
  expect(store.getState().chats[0]).toMatchObject({ category: null, categoryRevision: 4 });
  applySessionsList([{ ...row, updated_at: "2026-09-16T00:00:00.000125Z", category: "*" }], store.setState, { kind: "roots" });
  expect(store.getState().chats[0].category).toBe("*");
});

describe("session title authority", () => {
  it("keeps a committed title when an older optimistic rename fails", async () => {
    const store = chatStore();
    const initial = sessionSummaryToChatItem(summary("root"));
    store.setState({ chats: [initial], currentSessionId: "root" });
    const pending = deferred<void>();
    vi.spyOn(agentClient, "patchSession").mockReturnValue(pending.promise);
    vi.spyOn(console, "warn").mockImplementation(() => {});

    const rename = store.getState().persistSessionTitle("root", "Pending rename");
    expect(store.getState().chats[0].title).toBe("Pending rename");
    store.getState().applyServerTitle("root", "Model-generated title", 1, true);
    pending.reject(new Error("write failed"));
    await expect(rename).rejects.toThrow("write failed");
    expect(store.getState().chats[0]).toMatchObject({
      title: "Model-generated title", titleVersion: 1, titleMotionVersion: 1,
    });
  });

  it("rolls concurrent failed optimistic renames back to the server's original title", async () => {
    const store = chatStore();
    const initial = sessionSummaryToChatItem(summary("root"));
    store.setState({ chats: [initial], currentSessionId: "root" });
    const first = deferred<void>();
    const second = deferred<void>();
    vi.spyOn(agentClient, "patchSession").mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
    vi.spyOn(console, "warn").mockImplementation(() => {});

    const firstRename = store.getState().persistSessionTitle("root", "First rename");
    const secondRename = store.getState().persistSessionTitle("root", "Second rename");
    first.reject(new Error("first failed"));
    await expect(firstRename).rejects.toThrow("first failed");
    expect(store.getState().chats[0].title).toBe("Second rename");
    second.reject(new Error("second failed"));
    await expect(secondRename).rejects.toThrow("second failed");
    expect(store.getState().chats[0].title).toBe(initial.title);
  });
});

describe("session pin persistence", () => {
  const setup = (pinned = false) => {
    const store = chatStore();
    const initial = sessionSummaryToChatItem({ ...summary("root"), pinned });
    store.setState({ chats: [initial], currentSessionId: "root" });
    const first = deferred<{ session: SessionSummary }>();
    const patch = vi.spyOn(agentClient, "patchSession").mockReturnValueOnce(first.promise);
    return { store, initial, first, patch };
  };

  it.each([true, false])("accepts a matching event before a lost response for pinned=%s", async (pinned) => {
    const { store, first, patch } = setup(!pinned);
    const read = vi.spyOn(agentClient, "getSession").mockRejectedValue(new ApiError("denied", 403, "Forbidden"));
    const toggle = pinned ? store.getState().pinSession : store.getState().unpinSession;
    const pending = toggle("root");
    await Promise.resolve();
    store.getState().applyServerPinned("root", pinned, "2099-10-01T00:00:00Z");
    first.reject(new RequestTimeoutError());
    await expect(pending).resolves.toBe(true);
    expect(store.getState().chats[0].pinned).toBe(pinned);
    expect(patch).toHaveBeenCalledTimes(1);
    expect(read).not.toHaveBeenCalled();
  });

  it.each([true, false])("checks the saved pin after a lost response without an event for pinned=%s", async (pinned) => {
    const { store, first, patch } = setup(!pinned);
    const session = { ...summary("root"), pinned, updated_at: "2026-10-01T00:00:00Z" };
    const read = vi.spyOn(agentClient, "getSession").mockResolvedValue({ session });
    const toggle = pinned ? store.getState().pinSession : store.getState().unpinSession;
    const pending = toggle("root");
    first.reject(new RequestTimeoutError());
    await expect(pending).resolves.toBe(true);
    expect(read).toHaveBeenCalledExactlyOnceWith("root");
    expect(patch).toHaveBeenCalledExactlyOnceWith("root", { pinned });
    expect(store.getState().chats[0]).toMatchObject({ pinned, updatedAt: session.updated_at });
  });

  it.each([true, false])("restores pinned=%s and its timestamp on failure", async (pinned) => {
    const { store, initial, first, patch } = setup(pinned);
    const toggle = pinned ? store.getState().unpinSession : store.getState().pinSession;
    const pending = toggle("root");
    expect(store.getState().chats[0].pinned).toBe(!pinned);
    first.reject(new ApiError("denied", 403, "Forbidden"));
    await expect(pending).rejects.toThrow("denied");
    expect(patch.mock.calls).toEqual([["root", { pinned: !pinned }]]);
    expect(store.getState().chats[0]).toEqual(initial);
  });

  it.each([true, false])("serializes clicks and restores the last save when first success is %s", async (saved) => {
    const { store, first, patch } = setup();
    patch.mockRejectedValueOnce(new ApiError("unpin failed", 403, "Forbidden"));
    const pin = store.getState().pinSession("root");
    const unpin = store.getState().unpinSession("root");
    expect(store.getState().chats[0].pinned).toBe(false);
    await Promise.resolve();
    expect(patch.mock.calls).toEqual([["root", { pinned: true }]]);
    if (saved) first.resolve({ session: { ...summary("root"), pinned: true, updated_at: "2099-10-01T00:00:00Z" } });
    else first.reject(new ApiError("pin failed", 403, "Forbidden"));
    await expect(pin).resolves.toBe(false);
    await expect(unpin).rejects.toThrow("unpin failed");
    expect(patch).toHaveBeenLastCalledWith("root", { pinned: false });
    expect(store.getState().chats[0].pinned).toBe(saved);
  });

  it("keeps a newer click visible when the first confirmation arrives", async () => {
    const { store, first, patch } = setup();
    patch.mockResolvedValueOnce({ session: { ...summary("root"), updated_at: "2099-10-02T00:00:00Z" } });
    const pin = store.getState().pinSession("root");
    const unpin = store.getState().unpinSession("root");
    store.getState().applyServerPinned("root", true, "2099-10-01T00:00:00Z");
    expect(store.getState().chats[0].pinned).toBe(false);
    first.resolve({ session: { ...summary("root"), pinned: true, updated_at: "2099-10-01T00:00:00Z" } });
    await expect(pin).resolves.toBe(false);
    await expect(unpin).resolves.toBe(true);
    expect(store.getState().chats[0].pinned).toBe(false);
  });

  it("preserves a newer server confirmation when a save response fails", async () => {
    const { store, first } = setup();
    const pin = store.getState().pinSession("root");
    await Promise.resolve();
    const updatedAt = "2026-11-01T00:00:00.123456Z";
    store.getState().applyServerPinned("root", true, updatedAt);
    first.reject(new Error("offline"));
    await expect(pin).resolves.toBe(true);
    expect(store.getState().chats[0]).toMatchObject({ pinned: true, updatedAt });
  });

  it("checks an inconsistent receipt and keeps a fresher event during the read", async () => {
    const { store, first, patch } = setup();
    const reading = deferred<{ session: SessionSummary }>();
    const read = vi.spyOn(agentClient, "getSession").mockReturnValueOnce(reading.promise);
    const pin = store.getState().pinSession("root");
    first.resolve({ session: summary("root") });
    await vi.waitFor(() => expect(read).toHaveBeenCalledTimes(1));
    const updatedAt = "2026-10-01T00:00:00.000002Z";
    store.getState().applyServerPinned("root", true, updatedAt);
    reading.resolve({ session: { ...summary("root"), updated_at: "2026-10-01T00:00:00.000001Z" } });
    await expect(pin).resolves.toBe(true);
    expect(store.getState().chats[0]).toMatchObject({ pinned: true, updatedAt });
    expect(patch).toHaveBeenCalledTimes(1);
  });

  it.each([
    { id: "other" }, { created_at: "2026-09-16T00:00:00.000001Z", updated_at: "2026-10-01T00:00:00Z" },
    { updated_at: "2026-09-15T00:00:00Z" }, { updated_at: "bad" },
  ])("does not confirm from mismatched evidence %o and can recheck without writing", async (fields) => {
    const { store, initial, first, patch } = setup();
    const read = vi.spyOn(agentClient, "getSession")
      .mockResolvedValueOnce({ session: { ...summary("root"), pinned: true, ...fields } })
      .mockResolvedValueOnce({ session: { ...summary("root"), pinned: true, updated_at: "2026-10-01T00:00:00Z" } });
    const pin = store.getState().pinSession("root");
    first.reject(new RequestTimeoutError());
    await expect(pin).resolves.toBe("unconfirmed");
    expect(store.getState().chats[0]).toEqual(initial);
    await expect(store.getState().refreshSessionPin(initial)).resolves.toBe(true);
    expect(store.getState().chats[0].pinned).toBe(true);
    expect(read).toHaveBeenCalledTimes(2);
    expect(patch).toHaveBeenCalledTimes(1);
  });

  it("keeps newer list evidence even if both the acknowledgement and detail read fail", async () => {
    const { store, first } = setup();
    const read = vi.spyOn(agentClient, "getSession").mockRejectedValue(new Error("offline"));
    const pin = store.getState().pinSession("root");
    await Promise.resolve();
    const updatedAt = "2099-01-01T00:00:00Z";
    applySessionsList([{ ...summary("root"), pinned: true, updated_at: updatedAt }], store.setState);
    first.reject(new RequestTimeoutError());
    await expect(pin).resolves.toBe(true);
    expect(store.getState().chats[0]).toMatchObject({ pinned: true, updatedAt });
    expect(read).not.toHaveBeenCalled();
  });

  it("keeps a local edit without using its clock to reject a successful receipt", async () => {
    const { store, first, initial } = setup();
    const edit = { title: "New title", updatedAt: "2099-10-01T00:00:00Z" };
    store.setState({ chats: [{ ...initial, ...edit }] });
    const read = vi.spyOn(agentClient, "getSession").mockRejectedValue(new Error("offline"));
    const pin = store.getState().pinSession("root");
    first.resolve({ session: { ...summary("root"), pinned: true, updated_at: "2026-11-01T00:00:00Z" } });
    await expect(pin).resolves.toBe(true);
    expect(store.getState().chats[0]).toMatchObject({ ...edit, pinned: true });
    expect(read).not.toHaveBeenCalled();
  });

  it("does not treat a receipt for a different session as confirmation", async () => {
    const { store, first, patch, initial } = setup();
    vi.spyOn(agentClient, "getSession").mockRejectedValueOnce(new Error("offline"));
    const pin = store.getState().pinSession("root");
    first.resolve({ session: { ...summary("other"), pinned: true } });
    await expect(pin).resolves.toBe("unconfirmed");
    expect(store.getState().chats[0]).toEqual(initial);
    store.getState().applyServerPinned("root", true, "2026-10-01T00:00:00Z");
    expect(store.getState().chats[0].pinned).toBe(true);
    expect(patch).toHaveBeenCalledTimes(1);
  });

  it("ignores a slow recheck after a newer click has already finished", async () => {
    const { store, first, initial, patch } = setup();
    const reading = deferred<{ session: SessionSummary }>();
    vi.spyOn(agentClient, "getSession").mockReturnValueOnce(reading.promise);
    const refresh = store.getState().refreshSessionPin(initial);
    const pin = store.getState().pinSession("root");
    first.resolve({ session: { ...summary("root"), pinned: true } });
    await expect(pin).resolves.toBe(true);
    reading.resolve({ session: summary("root") });
    await expect(refresh).resolves.toBe(false);
    expect(store.getState().chats[0].pinned).toBe(true);
    expect(patch).toHaveBeenCalledTimes(1);
  });

  it("keeps the latest click visible across an earlier ambiguous read", async () => {
    const { store, first, patch } = setup();
    const reading = deferred<{ session: SessionSummary }>();
    const read = vi.spyOn(agentClient, "getSession").mockReturnValueOnce(reading.promise);
    patch.mockResolvedValueOnce({ session: { ...summary("root"), updated_at: "2026-10-02T00:00:00Z" } });
    const pin = store.getState().pinSession("root");
    first.reject(new RequestTimeoutError());
    await vi.waitFor(() => expect(read).toHaveBeenCalledTimes(1));
    const unpin = store.getState().unpinSession("root");
    reading.resolve({ session: { ...summary("root"), pinned: true, updated_at: "2026-10-01T00:00:00Z" } });
    await expect(pin).resolves.toBe(false);
    await expect(unpin).resolves.toBe(true);
    expect(store.getState().chats[0].pinned).toBe(false);
    expect(patch).toHaveBeenCalledTimes(2);
  });

  it("preserves unrelated edits during rollback", async () => {
    const { store, first } = setup();
    const pin = store.getState().pinSession("root");
    const edit = { title: "New title", updatedAt: "2099-10-01T00:00:00Z" };
    store.setState({ chats: [{ ...store.getState().chats[0], ...edit }] });
    first.reject(new ApiError("denied", 403, "Forbidden"));
    await expect(pin).rejects.toThrow("denied");
    expect(store.getState().chats[0]).toMatchObject({ ...edit, pinned: false });
  });

  it("ignores a stale failure after session replacement", async () => {
    const { store, first, initial } = setup();
    const pin = store.getState().pinSession("root");
    await Promise.resolve();
    const replacement = { ...initial, pinned: true, createdAtExact: "2099-10-01T00:00:00Z" };
    store.setState({ chats: [replacement] });
    first.reject(new ApiError("denied", 403, "Forbidden"));
    await expect(pin).resolves.toBe(false);
    expect(store.getState().chats[0]).toBe(replacement);
  });
});

describe("lazy session index loading", () => {
  it.each([
    { project_id: "other", category: "*" },
    { project_id: "alpha", category: null },
    { project_id: "alpha", category: "other" },
  ])("rejects out-of-scope results on a later Project page (%j)", async (foreign) => {
    const query = { kind: "root", project_id: "alpha", category: "*" } as const;
    const listSessions = vi.fn()
      .mockResolvedValueOnce(page([{ ...summary("a"), ...query }], 0, 1, 2))
      .mockResolvedValueOnce(page([{ ...summary("b"), ...foreign }], 1));
    await expect(listAllSessionPages(query, { listSessions })).rejects.toThrow("Session list returned");
    expect(listSessions).toHaveBeenLastCalledWith({ ...query, offset: 1, limit: 1000 });
  });

  it("requires explicit null for an uncategorized root", async () => {
    const listSessions = vi.fn().mockResolvedValue(page([{ ...summary("legacy"), project_id: "alpha" }], 0));
    await expect(listAllSessionPages({ project_id: "alpha", kind: "root", uncategorized: true }, { listSessions }))
      .rejects.toThrow("outside the selected category");
  });

  it("overlaps full-size root windows while checking ordered membership twice", async () => {
    const all = Array.from({ length: 3001 }, (_, index) => summary(`s-${index}`));
    const firstWindow = deferred<void>();
    let waiting = true;
    const listSessions = vi.fn(async ({ offset = 0, limit = 1000 }: ListSessionsQuery = {}) => {
      if (offset === 1000 && waiting) {
        waiting = false;
        await firstWindow.promise;
      }
      const end = Math.min(offset + limit, all.length);
      return { sessions: all.slice(offset, end), total: all.length, offset, limit, next_offset: end < all.length ? end : undefined };
    });
    const reading = listAllSessionPages({ kind: "root" }, { listSessions });
    try {
      await vi.waitFor(() => expect(listSessions.mock.calls.map(([query]) => query?.offset)).toEqual([0, 1000, 2000, 3000]));
    } finally {
      firstWindow.resolve();
    }
    await expect(reading).resolves.toEqual(all);
    expect(listSessions.mock.calls.map(([query]) => query?.offset)).toEqual([0, 1000, 2000, 3000, 0, 1000, 2000, 3000]);
  });

  it("resumes the server cursor after an inconsistent prefetched window", async () => {
    const all = Array.from({ length: 2001 }, (_, index) => summary(`s-${index}`));
    let changed = false;
    const listSessions = vi.fn(async ({ offset = 0, limit = 1000 }: ListSessionsQuery = {}) => {
      const end = Math.min(offset + limit, all.length);
      const total = offset === 2000 && !changed ? all.length + 1 : all.length;
      if (offset === 2000) changed = true;
      return { sessions: all.slice(offset, end), total, offset, limit, next_offset: end < total ? end : undefined };
    });
    await expect(listAllSessionPages({ kind: "root" }, { listSessions })).resolves.toEqual(all);
    expect(listSessions.mock.calls.map(([query]) => query?.offset)).toEqual([0, 1000, 2000, 1000, 2000, 0, 1000, 2000]);
  });

  it.each([
    { count: 1000, serverLimit: 1000, offsets: [0] },
    { count: 1001, serverLimit: 1000, offsets: [0, 1000, 0, 1000] },
    { count: 205, serverLimit: 100, offsets: [0, 100, 200, 0, 100, 200] },
  ])("reads $count sessions with a bounded server page of $serverLimit", async ({ count, serverLimit, offsets }) => {
    const all = Array.from({ length: count }, (_, index) => summary(`s-${index}`));
    const listSessions = vi.fn(async ({ limit = 0, offset = 0 }: ListSessionsQuery = {}) => {
      const served = Math.min(limit, serverLimit);
      const end = offset + served;
      return { sessions: all.slice(offset, end), total: count, offset, limit: served, next_offset: end < count ? end : undefined };
    });
    await expect(listAllSessionPages({ kind: "root" }, { listSessions })).resolves.toEqual(all);
    expect(listSessions.mock.calls.map(([query]) => query)).toEqual(offsets.map((offset) =>
      ({ kind: "root", limit: 1000, offset })));
  });

  it("retries every page when a mutable offset overlaps and omits a row", async () => {
    const listSessions = vi.fn()
      .mockResolvedValueOnce(page([summary("root-3"), summary("root-2")], 0, 2, 3))
      .mockResolvedValueOnce(page([summary("root-2"), summary("root-1")], 2, undefined, 4))
      .mockResolvedValueOnce(page([summary("root-4"), summary("root-3")], 0, 2, 4))
      .mockResolvedValueOnce(page([summary("root-2"), summary("root-1")], 2, undefined, 4))
      .mockResolvedValueOnce(page([summary("root-4"), summary("root-3")], 0, 2, 4))
      .mockResolvedValueOnce(page([summary("root-2"), summary("root-1")], 2, undefined, 4));

    const result = await listAllSessionPages(
      { kind: "root", limit: 2 },
      { listSessions },
    );

    expect(result.map((session) => session.id)).toEqual([
      "root-4",
      "root-3",
      "root-2",
      "root-1",
    ]);
    expect(listSessions.mock.calls).toEqual([
      [{ kind: "root", limit: 2, offset: 0 }],
      [{ kind: "root", limit: 2, offset: 2 }],
      [{ kind: "root", limit: 2, offset: 0 }],
      [{ kind: "root", limit: 2, offset: 2 }],
      [{ kind: "root", limit: 2, offset: 0 }],
      [{ kind: "root", limit: 2, offset: 2 }],
    ]);
  });

  it("confirms multi-page membership across same-cardinality replacement", async () => {
    const listSessions = vi.fn()
      .mockResolvedValueOnce(page([summary("root-4"), summary("root-3")], 0, 2, 4))
      .mockResolvedValueOnce(page([summary("root-2"), summary("root-1")], 2, undefined, 4))
      .mockResolvedValueOnce(page([summary("root-5"), summary("root-4")], 0, 2, 4))
      .mockResolvedValueOnce(page([summary("root-2"), summary("root-1")], 2, undefined, 4))
      .mockResolvedValueOnce(page([summary("root-5"), summary("root-4")], 0, 2, 4))
      .mockResolvedValueOnce(page([summary("root-2"), summary("root-1")], 2, undefined, 4));

    const result = await listAllSessionPages(
      { kind: "root", limit: 2 },
      { listSessions },
    );

    expect(result.map((session) => session.id)).toEqual([
      "root-5",
      "root-4",
      "root-2",
      "root-1",
    ]);
    expect(listSessions).toHaveBeenCalledTimes(6);
  });

  it("reserves confirmation after an inconsistent read follows a candidate", async () => {
    const listSessions = vi.fn()
      .mockResolvedValueOnce(page([summary("root-4"), summary("root-3")], 0, 2, 4))
      .mockResolvedValueOnce(page([summary("root-2"), summary("root-1")], 2, undefined, 4))
      .mockResolvedValueOnce(page([summary("root-5"), summary("root-4")], 0, 2, 4))
      .mockResolvedValueOnce(page([summary("root-4"), summary("root-2")], 2, undefined, 4))
      .mockResolvedValueOnce(page([summary("root-5"), summary("root-4")], 0, 2, 4))
      .mockResolvedValueOnce(page([summary("root-2"), summary("root-1")], 2, undefined, 4))
      .mockResolvedValueOnce(page([summary("root-5"), summary("root-4")], 0, 2, 4))
      .mockResolvedValueOnce(page([summary("root-2"), summary("root-1")], 2, undefined, 4));

    const result = await listAllSessionPages(
      { kind: "root", limit: 2 },
      { listSessions },
    );

    expect(result.map((session) => session.id)).toEqual([
      "root-5",
      "root-4",
      "root-2",
      "root-1",
    ]);
    expect(listSessions).toHaveBeenCalledTimes(8);
  });

  it("fails closed when all bounded snapshot attempts are incomplete", async () => {
    const listSessions = vi.fn()
      .mockResolvedValueOnce(page([summary("root-3"), summary("root-2")], 0, 2, 4))
      .mockResolvedValueOnce(page([summary("root-2"), summary("root-1")], 2, undefined, 4))
      .mockResolvedValueOnce(page([summary("root-3"), summary("root-2")], 0, 2, 4))
      .mockResolvedValueOnce(page([summary("root-2"), summary("root-1")], 2, undefined, 4))
      .mockResolvedValueOnce(page([summary("root-3"), summary("root-2")], 0, 2, 4))
      .mockResolvedValueOnce(page([summary("root-2"), summary("root-1")], 2, undefined, 4));

    await expect(listAllSessionPages(
      { kind: "root", limit: 2 },
      { listSessions },
    )).rejects.toThrow("changed while reading");
  });

  it("fails closed when a filtered response leaks a row from another scope", async () => {
    const listSessions = vi.fn().mockResolvedValueOnce(
      page([summary("child-b", { kind: "child", rootSessionId: "root-b" })], 0),
    );
    await expect(listAllSessionPages(
      { kind: "child", root_session_id: "root-a" },
      { listSessions },
    )).rejects.toThrow("another root tree");
  });

  it("refreshes roots without discarding an already-hydrated child tree", () => {
    const root = summary("root", { subagentCount: 1 });
    const child = summary("child", { kind: "child", rootSessionId: "root" });
    const store = minimalStore([root, child]);
    const childBefore = store.getState().chats[1];

    applySessionsList(
      [{ ...root, title: "Fresh root", title_version: 1 }],
      store.setState,
      { kind: "roots" },
    );

    expect(store.getState().chats.map((chat) => chat.id)).toEqual(["root", "child"]);
    expect(store.getState().chats[0].title).toBe("Fresh root");
    expect(store.getState().chats[1]).toBe(childBefore);
    expect(store.getState().sessionIndexRevision).toBe(1);
  });

  it("drops an orphaned child tree when its root disappears", () => {
    const rootA = summary("root-a", { subagentCount: 1 });
    const rootB = summary("root-b", { subagentCount: 1 });
    const childA = summary("child-a", { kind: "child", rootSessionId: "root-a" });
    const childB = summary("child-b", { kind: "child", rootSessionId: "root-b" });
    const store = minimalStore([rootA, rootB, childA, childB]);

    applySessionsList([rootA], store.setState, { kind: "roots" });

    expect(store.getState().chats.map((chat) => chat.id)).toEqual(["root-a", "child-a"]);
  });

  it("replaces only the requested child tree and removes deleted children", () => {
    const rootA = summary("root-a", { subagentCount: 1 });
    const rootB = summary("root-b", { subagentCount: 1 });
    const oldA = summary("old-a", { kind: "child", rootSessionId: "root-a" });
    const childB = summary("child-b", { kind: "child", rootSessionId: "root-b" });
    const store = minimalStore([rootA, rootB, oldA, childB]);
    const unrelatedBefore = store.getState().chats[3];
    const freshA = summary("fresh-a", { kind: "child", rootSessionId: "root-a" });

    applySessionsList([freshA], store.setState, {
      kind: "children",
      rootSessionId: "root-a",
    });

    expect(store.getState().chats.map((chat) => chat.id)).toEqual([
      "root-a",
      "root-b",
      "child-b",
      "fresh-a",
    ]);
    expect(store.getState().chats.find((chat) => chat.id === "child-b")).toBe(unrelatedBefore);
    expect(store.getState().sessionIndexRevision).toBe(0);
  });

  it("returns selection to the root when its scoped refresh deletes the active child", () => {
    const root = summary("root", { subagentCount: 0 });
    const stale = summary("stale", { kind: "child", rootSessionId: "root" });
    const store = minimalStore([root, stale]);
    store.setState({ currentSessionId: "stale", latestActiveSessionId: "stale" });

    applySessionsList([], store.setState, { kind: "children", rootSessionId: "root" });

    expect(store.getState().chats.map((chat) => chat.id)).toEqual(["root"]);
    expect(store.getState().currentSessionId).toBe("root");
    expect(store.getState().latestActiveSessionId).toBe("root");
  });

  it("removes a stale tree without a request when the root reports no children", async () => {
    const root = summary("root", { subagentCount: 0 });
    const stale = summary("stale", { kind: "child", rootSessionId: "root" });
    const store = minimalStore([root, stale]);
    const list = vi.spyOn(agentClient, "listSessions");

    await executeLoadSubagentSessions("root", store.setState, store.getState);

    expect(list).not.toHaveBeenCalled();
    expect(store.getState().chats.map((chat) => chat.id)).toEqual(["root"]);
  });

  it("coalesces duplicate tree hydration and requests only that root", async () => {
    const root = summary("root/a", { subagentCount: 2 });
    const childA = summary("child/a", { kind: "child", rootSessionId: "root/a" });
    const childB = summary("child/b", { kind: "child", rootSessionId: "root/a" });
    const store = minimalStore([root]);
    const pending = deferred<ListSessionsResponse>();
    const list = vi.spyOn(agentClient, "listSessions")
      .mockReturnValueOnce(pending.promise)
      .mockResolvedValueOnce({ sessions: [childB], total: 2, limit: 200, offset: 1 })
      .mockResolvedValueOnce({
        sessions: [childA],
        total: 2,
        limit: 200,
        offset: 0,
        next_offset: 1,
      })
      .mockResolvedValueOnce({ sessions: [childB], total: 2, limit: 200, offset: 1 });

    const first = executeLoadSubagentSessions("root/a", store.setState, store.getState);
    const second = executeLoadSubagentSessions("root/a", store.setState, store.getState);
    expect(list).toHaveBeenCalledExactlyOnceWith({
      kind: "child",
      root_session_id: "root/a",
      limit: 1000,
      offset: 0,
    });

    pending.resolve({
      sessions: [childA],
      total: 2,
      limit: 200,
      offset: 0,
      next_offset: 1,
    });
    await Promise.all([first, second]);
    expect(list.mock.calls).toEqual([
      [{ kind: "child", root_session_id: "root/a", limit: 1000, offset: 0 }],
      [{ kind: "child", root_session_id: "root/a", limit: 1000, offset: 1 }],
      [{ kind: "child", root_session_id: "root/a", limit: 1000, offset: 0 }],
      [{ kind: "child", root_session_id: "root/a", limit: 1000, offset: 1 }],
    ]);
    expect(store.getState().chats.map((chat) => chat.id)).toEqual([
      "root/a",
      "child/a",
      "child/b",
    ]);
  });

  it("coalesces panes while replaying once when the root index advances mid-request", async () => {
    const root = summary("root", { subagentCount: 1 });
    const child = summary("child", { kind: "child", rootSessionId: "root" });
    const store = minimalStore([root]);
    const firstPage = deferred<ListSessionsResponse>();
    const refreshedPage = deferred<ListSessionsResponse>();
    const list = vi.spyOn(agentClient, "listSessions")
      .mockReturnValueOnce(firstPage.promise)
      .mockReturnValueOnce(refreshedPage.promise);

    const first = executeLoadSubagentSessions(
      "root",
      store.setState,
      store.getState,
      { force: true },
    );
    store.setState({ sessionIndexRevision: 1 });
    const second = executeLoadSubagentSessions(
      "root",
      store.setState,
      store.getState,
      { force: true },
    );
    const third = executeLoadSubagentSessions(
      "root",
      store.setState,
      store.getState,
      { force: true },
    );
    expect(second).toBe(third);
    expect(list).toHaveBeenCalledTimes(1);

    firstPage.resolve({ sessions: [child], total: 1, limit: 200, offset: 0 });
    await vi.waitFor(() => expect(list).toHaveBeenCalledTimes(2));
    refreshedPage.resolve({ sessions: [child], total: 1, limit: 200, offset: 0 });
    await Promise.all([first, second, third]);

    expect(list).toHaveBeenCalledTimes(2);
  });

  it("discards a late child-tree response after its root is removed", async () => {
    const root = summary("root", { subagentCount: 1 });
    const child = summary("child", { kind: "child", rootSessionId: "root" });
    const store = minimalStore([root]);
    const pending = deferred<ListSessionsResponse>();
    vi.spyOn(agentClient, "listSessions").mockReturnValueOnce(pending.promise);

    const hydration = executeLoadSubagentSessions(
      "root",
      store.setState,
      store.getState,
      { force: true },
    );
    applySessionsList([], store.setState, { kind: "roots" });
    pending.resolve({ sessions: [child], total: 1, limit: 200, offset: 0 });
    await hydration;

    expect(store.getState().chats).toEqual([]);
    expect(store.getState().reconcileSessionPermissionModes).not.toHaveBeenCalled();
  });

  it("bootstraps through root-only pages and never calls the legacy unfiltered list", async () => {
    const newest = summary("root-new");
    const older = summary("root-old");
    const store = chatStore();
    const list = vi.spyOn(agentClient, "listSessions")
      .mockResolvedValueOnce({
        sessions: [newest],
        total: 2,
        limit: 200,
        offset: 0,
        next_offset: 1,
      })
      .mockResolvedValueOnce({ sessions: [older], total: 2, limit: 200, offset: 1 })
      .mockResolvedValueOnce({
        sessions: [newest],
        total: 2,
        limit: 200,
        offset: 0,
        next_offset: 1,
      })
      .mockResolvedValueOnce({ sessions: [older], total: 2, limit: 200, offset: 1 });
    vi.spyOn(agentClient, "getRunningSessions").mockResolvedValueOnce({ sessions: [] });
    vi.spyOn(agentClient, "getHistory").mockResolvedValueOnce({
      session_id: "root-new",
      messages: [],
    });

    await store.getState().loadChats();

    expect(list.mock.calls).toEqual([
      [{ kind: "root", limit: 1000, offset: 0 }],
      [{ kind: "root", limit: 1000, offset: 1 }],
      [{ kind: "root", limit: 1000, offset: 0 }],
      [{ kind: "root", limit: 1000, offset: 1 }],
    ]);
    expect(store.getState().chats.map((chat) => chat.id)).toEqual(["root-new", "root-old"]);
  });

  it("keeps an empty install at a draft until the first message", async () => {
    const store = chatStore();
    vi.spyOn(agentClient, "listSessions").mockResolvedValue({ sessions: [], total: 0, limit: 200, offset: 0 });
    vi.spyOn(agentClient, "getRunningSessions").mockResolvedValueOnce({ sessions: [] });
    const create = vi.spyOn(agentClient, "createSession");
    await store.getState().loadChats();
    expect(store.getState().currentSessionId).toBeNull();
    expect(store.getState().chats).toEqual([]);
    expect(create).not.toHaveBeenCalled();
  });

  it("keeps the first chat at a draft when Work has bootstrapped an unused Supervisor", async () => {
    const store = chatStore();
    vi.spyOn(agentClient, "listSessions").mockResolvedValue(page([summary(DEFAULT_SUPERVISOR_SESSION_ID)], 0));
    vi.spyOn(agentClient, "getRunningSessions").mockResolvedValueOnce({ sessions: [] });
    await store.getState().loadChats();
    expect(store.getState().currentSessionId).toBeNull();
    expect(store.getState().chats.map((chat) => chat.id)).toEqual([DEFAULT_SUPERVISOR_SESSION_ID]);
  });

  it("restores an explicitly selected Supervisor before loading any other Root history", async () => {
    const store = chatStore();
    vi.spyOn(agentClient, "listSessions").mockResolvedValue(page([
      summary("ordinary"),
      summary(DEFAULT_SUPERVISOR_SESSION_ID),
    ], 0));
    vi.spyOn(agentClient, "getRunningSessions").mockResolvedValueOnce({ sessions: [] });
    const history = vi.spyOn(agentClient, "getHistory").mockResolvedValue({
      session_id: DEFAULT_SUPERVISOR_SESSION_ID,
      messages: [],
    });

    await store.getState().loadChats(DEFAULT_SUPERVISOR_SESSION_ID);

    expect(store.getState().currentSessionId).toBe(DEFAULT_SUPERVISOR_SESSION_ID);
    expect(history.mock.calls.map(([id]) => id)).toEqual([DEFAULT_SUPERVISOR_SESSION_ID]);
  });

  it("restores a persisted child through detail lookup and its own root tree", async () => {
    const root = summary("root", { subagentCount: 1 });
    const child = summary("child", { kind: "child", rootSessionId: "root" });
    const store = chatStore();
    const detail = vi.spyOn(agentClient, "getSession")
      .mockResolvedValueOnce({ session: child })
      .mockResolvedValueOnce({ session: root });
    vi.spyOn(agentClient, "listSessions").mockResolvedValueOnce({
      sessions: [child],
      total: 1,
      limit: 200,
      offset: 0,
    });

    await expect(store.getState().restoreSession("child")).resolves.toBe(true);
    expect(detail.mock.calls).toEqual([["child"], ["root"]]);
    expect(store.getState().chats.map((chat) => chat.id)).toEqual(["root", "child"]);
  });
});
