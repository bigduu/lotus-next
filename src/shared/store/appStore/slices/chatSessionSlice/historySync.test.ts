import { afterEach, describe, expect, it, vi } from "vitest";
import { createStore } from "zustand/vanilla";

import {
  agentClient,
  type HistoryResponse,
  type SessionSummary,
} from "@services/chat/AgentService";
import type { AppState } from "../..";
import { createChatSlice, hasTerminalAssistantTail } from "../chatSessionSlice";
import { mapHistoryMessagesToUi, sessionSummaryToChatItem } from "./messageMapping";
import { acquireCompletedAnswerLease, getCompletedAnswerHandoffs, resetCompletedAnswerHandoffsForTest,
  retainCompletedAnswer } from "@/lib/completedAnswerHandoffRegistry";

const summary = (id = "session-1"): SessionSummary => ({
  id,
  kind: "root",
  title: "History sync",
  title_version: 0,
  pinned: false,
  root_session_id: id,
  spawn_depth: 0,
  model: "fixture-model",
  created_at: "2026-09-19T12:00:00Z",
  updated_at: "2026-09-19T12:00:00Z",
  last_activity_at: "2026-09-19T12:00:00Z",
  message_count: 3,
  has_attachments: false,
  is_running: false,
});

const staleToolTail: HistoryResponse = {
  session_id: "session-1",
  messages: [
    {
      id: "user-1",
      role: "user",
      content: "inspect it",
      created_at: "2026-09-19T12:00:00Z",
    },
    {
      id: "assistant-tool",
      role: "assistant",
      content: "",
      tool_calls: [{
        id: "call-1",
        type: "function",
        function: { name: "Bash", arguments: "{}" },
      }],
      created_at: "2026-09-19T12:00:01Z",
    },
    {
      id: "tool-1",
      role: "tool",
      content: "ok",
      tool_call_id: "call-1",
      created_at: "2026-09-19T12:00:02Z",
    },
  ],
};

const committedHistory: HistoryResponse = {
  ...staleToolTail,
  messages: [
    ...staleToolTail.messages,
    {
      id: "assistant-final",
      role: "assistant",
      content: "final answer",
      created_at: "2026-09-19T12:00:03Z",
    },
  ],
};

const harness = (ids = ["session-1"]) => {
  const store = createStore<AppState>()((set, get, api) => ({
    ...createChatSlice(set, get, api),
    executionBySession: {},
  } as AppState));
  store.setState({
    chats: ids.map((id) => sessionSummaryToChatItem(summary(id))),
    currentSessionId: ids[0] ?? null,
  });
  return store;
};

const deferred = <T,>() => {
  let resolve!: (value: T) => void;
  let reject!: (reason: Error) => void;
  const promise = new Promise<T>((done, fail) => { resolve = done; reject = fail; });
  return { promise, resolve, reject };
};

afterEach(() => {
  resetCompletedAnswerHandoffsForTest();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("terminal history synchronization", () => {
  it("hydrates completed turn stats on the existing reply and preserves them through stale appends", async () => {
    const store = harness();
    const completedAt = "2026-09-19T12:00:04.500Z";
    const reported = {
      ...committedHistory,
      messages: committedHistory.messages.map((message) => message.id === "assistant-final"
        ? { ...message, phase: "final_answer" as const, metadata: { turn_stats: { completed_at: completedAt, total_tokens: 1_234 } } }
        : message),
    };
    const appended: HistoryResponse = {
      ...committedHistory,
      messages: [...committedHistory.messages,
        { id: "next-user", role: "user", content: "Next question", created_at: "2026-09-19T12:01:00Z" }],
    };
    vi.spyOn(agentClient, "getHistory").mockResolvedValueOnce(committedHistory)
      .mockResolvedValueOnce(reported).mockResolvedValueOnce(appended);
    const stats = () => store.getState().chats[0].messages.find((message) => message.id === "assistant-final");

    await store.getState().loadChatHistory("session-1");
    expect(stats()).not.toHaveProperty("turnStats");
    await store.getState().loadChatHistory("session-1", { mode: "monotonic" });
    expect(stats()).toMatchObject({ turnStats: { completedAt, totalTokens: 1_234 } });
    await store.getState().loadChatHistory("session-1", { mode: "monotonic" });
    expect(stats()).toMatchObject({ phase: "final_answer", turnStats: { completedAt, totalTokens: 1_234 } });
    expect(store.getState().chats[0].messages.at(-1)?.id).toBe("next-user");
  });

  it("preserves a newer live Goal while applying history and clears it on a later authoritative read", async () => {
    const store = harness();
    const goal = {
      objective: "Verify the build", status: "active", continuation_count: 0, eval_history: [],
      created_at: "2026-09-19T12:00:03Z", updated_at: "2026-09-19T12:00:03Z",
    };
    const completed = { ...goal, status: "complete", updated_at: "2026-09-19T12:00:03.000000001Z" };
    const history = { ...committedHistory, gold_config: { enabled: true, goal: goal.objective } };
    const pending = deferred<HistoryResponse>();
    vi.spyOn(agentClient, "getHistory")
      .mockResolvedValueOnce({ ...history, goal_state: goal })
      .mockReturnValueOnce(pending.promise)
      .mockResolvedValueOnce(history);
    await store.getState().loadChatHistory("session-1");
    const reading = store.getState().loadChatHistory("session-1", { mode: "monotonic" });
    const session = store.getState().chats[0];
    store.setState({ chats: [{ ...session, config: { ...session.config, goalState: completed } }] });
    pending.resolve({ ...history, goal_state: goal });
    await reading;
    expect(store.getState().chats[0].config.goalState).toEqual(completed);

    await store.getState().loadChatHistory("session-1", { mode: "monotonic" });
    expect(store.getState().chats[0].config.goalState).toBeNull();
    expect(store.getState().chats[0].messages).toBe(session.messages);
  });

  it.each([
    { sessionId: "session-2", strict: false }, { sessionId: "session-2", strict: true },
    { sessionId: undefined, strict: false }, { sessionId: undefined, strict: true },
  ])("rejects history with session_id=$sessionId, strict=$strict without confirming a pending answer", async ({ sessionId, strict }) => {
    const store = harness(["session-1", "session-2"]);
    const chat = store.getState().chats[0];
    store.setState({ chats: [{ ...chat, messages: mapHistoryMessagesToUi("session-1", [staleToolTail.messages[0]]) }, store.getState().chats[1]] });
    const pending = { sessionId: "session-1", operationId: 1, handoffId: "foreign-test", text: "final answer",
      acknowledgedMessageId: "user-1", baselineMessageId: null, baselineMessageIds: new Set<string>(), anchorSeen: true };
    retainCompletedAnswer(acquireCompletedAnswerLease("session-1"), pending);
    vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.spyOn(agentClient, "getHistory").mockResolvedValue({ ...committedHistory, session_id: sessionId } as HistoryResponse);
    const read = store.getState().loadChatHistory("session-1", { throwOnError: strict });
    if (strict) await expect(read).rejects.toThrow("History session mismatch");
    else await expect(read).resolves.toBeUndefined();
    expect(store.getState().chats[0].messages.map((message) => message.id)).toEqual(["user-1"]);
    expect(getCompletedAnswerHandoffs().map((item) => item.handoffId)).toEqual(["foreign-test"]);
  });
  it("keeps a pending answer when an accepted snapshot temporarily omits its observed anchor", async () => {
    const store = harness();
    const chat = store.getState().chats[0];
    store.setState({ chats: [{ ...chat, messages: mapHistoryMessagesToUi("session-1", [staleToolTail.messages[0]]) }] });
    const pending = { sessionId: "session-1", operationId: 1, handoffId: "stale-test", text: "final answer",
      acknowledgedMessageId: "user-1", baselineMessageId: null, baselineMessageIds: new Set<string>(), anchorSeen: true };
    retainCompletedAnswer(acquireCompletedAnswerLease("session-1"), pending);
    vi.spyOn(agentClient, "getHistory").mockResolvedValueOnce({ session_id: "session-1", messages: [] }).mockResolvedValueOnce(committedHistory);
    await store.getState().loadChatHistory("session-1");
    expect(getCompletedAnswerHandoffs().map((item) => item.handoffId)).toEqual(["stale-test"]);
    await store.getState().loadChatHistory("session-1");
    expect(getCompletedAnswerHandoffs()).toHaveLength(0);
    expect(store.getState().chats[0].messages.some((message) => message.id === "assistant-final")).toBe(true);
  });
  it("does not restore a pending answer when an older read returns after canonical confirmation", async () => {
    const store = harness();
    const pending = { sessionId: "session-1", operationId: 1, handoffId: "late-test", text: "final answer",
      acknowledgedMessageId: "user-1", baselineMessageId: null, baselineMessageIds: new Set<string>(), anchorSeen: true };
    retainCompletedAnswer(acquireCompletedAnswerLease("session-1"), pending);
    const held = deferred<HistoryResponse>();
    vi.spyOn(agentClient, "getHistory").mockReturnValueOnce(held.promise).mockResolvedValueOnce(committedHistory);
    const older = store.getState().loadChatHistory("session-1");
    await store.getState().loadChatHistory("session-1");
    expect(getCompletedAnswerHandoffs()).toHaveLength(0);
    held.resolve({ session_id: "session-1", messages: [] }); await older;
    expect(getCompletedAnswerHandoffs()).toHaveLength(0);
    expect(store.getState().chats[0].messages.some((message) => message.id === "assistant-final")).toBe(true);
  });
  it.each([false, true])("hydrates an earlier assistant body with unchanged IDs/count after a follow-up (compressed=%s)", async (compressed) => {
    const store = harness();
    const full: HistoryResponse = { ...committedHistory, messages: [
      ...committedHistory.messages.map((message) => ({ ...message, compressed })),
      { id: "follow-up-user", role: "user", content: "Synthetic follow-up", created_at: "2026-10-27T00:00:00Z" },
    ] };
    const empty: HistoryResponse = { ...full, messages: full.messages.map((message) => message.id === "assistant-final" ? { ...message, content: "" } : message) };
    vi.spyOn(agentClient, "getHistory").mockResolvedValueOnce(empty).mockResolvedValueOnce(full);
    await store.getState().loadChatHistory("session-1", { mode: "monotonic" });
    await store.getState().loadChatHistory("session-1", { mode: "monotonic" });
    expect(store.getState().chats[0].messages.find((message) => message.id === "assistant-final")).toMatchObject({ content: "final answer", isCompressed: compressed });
    expect(store.getState().chats[0].messages.filter((message) => message.id === "assistant-final")).toHaveLength(1);
  });
  it("preserves known canonical body against an older prefix while admitting the appended user", async () => {
    const store = harness();
    const later: HistoryResponse = { ...committedHistory, messages: [
      ...committedHistory.messages.map((message) => message.id === "assistant-final" ? { ...message, content: "final", compressed: true } : message),
      { id: "next-user", role: "user", content: "Synthetic next request", created_at: "2026-10-27T00:00:00Z" },
    ] };
    vi.spyOn(agentClient, "getHistory").mockResolvedValueOnce(committedHistory).mockResolvedValueOnce(later).mockResolvedValueOnce(later);
    await store.getState().loadChatHistory("session-1");
    await store.getState().loadChatHistory("session-1", { mode: "monotonic" });
    expect(store.getState().chats[0].messages.find((message) => message.id === "assistant-final")).toMatchObject({ content: "final answer", isCompressed: true });
    expect(store.getState().chats[0].messages.at(-1)?.id).toBe("next-user");
    // An explicit replacement remains authoritative, so this is not a cache
    // that permanently revives text after an edit/clear/restore.
    await store.getState().loadChatHistory("session-1", { mode: "replace" });
    expect(store.getState().chats[0].messages.find((message) => message.id === "assistant-final")).toMatchObject({ content: "final" });
  });
  it.each([
    { label: "text", part: { type: "text" as const, text: "synthetic part" }, expected: { content: "synthetic part" } },
    { label: "image", part: { type: "image_url" as const, image_url: { url: "bamboo-attachment://session-1/parts.png" } },
      expected: { content: "", images: [{ url: expect.stringContaining("/sessions/session-1/attachments/parts.png") }] } },
  ])("loads a parts-only $label assistant as a visible terminal row without extra history polls", async ({ part, expected }) => {
    const history: HistoryResponse = { session_id: "session-1", messages: [
      { id: "parts-answer", role: "assistant", content: "", content_parts: [part], created_at: "" },
    ] };
    expect(hasTerminalAssistantTail(history.messages)).toBe(true);
    const getHistory = vi.spyOn(agentClient, "getHistory").mockResolvedValue(history);
    const store = harness();
    await store.getState().loadChatHistory("session-1", { waitForAssistant: true, retries: 1, retryDelayMs: 1 });
    expect(getHistory).toHaveBeenCalledTimes(1);
    expect(store.getState().chats[0].messages).toMatchObject([
      { id: "parts-answer", role: "assistant", type: "text", ...expected },
    ]);
  });
  it.each([
    { body: "", expected: "First paragraph.\n\nSecond paragraph." },
    { body: "First paragraph.", expected: "First paragraph." },
  ])("maps ordered text parts with scalar body $body", ({ body, expected }) => {
    const messages = mapHistoryMessagesToUi("session-1", [{
      id: "mixed-answer", role: "assistant", content: body, created_at: "",
      content_parts: [
        { type: "text", text: "First paragraph." },
        { type: "text", text: "Second paragraph." },
      ],
    }]);
    expect(messages).toEqual([
      expect.objectContaining({ id: "mixed-answer", content: expected }),
    ]);
  });
  it("fills an image-only checkpoint at the same message ID and keeps its image through a stale follow-up read", async () => {
    const row: HistoryResponse["messages"][number] = { id: "parts-image", role: "assistant", content: "", created_at: "" };
    const empty: HistoryResponse = { session_id: "session-1", messages: [staleToolTail.messages[0], row] };
    const filled: HistoryResponse = { ...empty, messages: [empty.messages[0], { ...row, content_parts: [
      { type: "image_url", image_url: { url: "bamboo-attachment://session-1/checkpoint.png" } },
    ] }] };
    const followUp: HistoryResponse = { ...empty, messages: [...empty.messages,
      { id: "parts-follow-up", role: "user", content: "Follow-up", created_at: "" },
    ] };
    vi.spyOn(agentClient, "getHistory").mockResolvedValueOnce(empty).mockResolvedValueOnce(filled)
      .mockResolvedValueOnce(followUp).mockResolvedValueOnce(empty);
    const store = harness();
    const answer = () => store.getState().chats[0].messages.find((message) => message.id === row.id);
    const image = { images: [{ url: expect.stringContaining("/sessions/session-1/attachments/checkpoint.png") }] };
    await store.getState().loadChatHistory("session-1");
    expect(answer()).not.toHaveProperty("images");
    await store.getState().loadChatHistory("session-1", { mode: "monotonic" });
    expect(answer()).toMatchObject(image);
    await store.getState().loadChatHistory("session-1", { mode: "monotonic" });
    expect(answer()).toMatchObject(image);
    expect(store.getState().chats[0].messages.at(-1)?.id).toBe("parts-follow-up");
    await store.getState().loadChatHistory("session-1", { mode: "replace" });
    expect(answer()).not.toHaveProperty("images");
  });
  it("does not treat empty parts or a tool-call assistant as a terminal answer", () => {
    const empty: HistoryResponse["messages"][number] = { id: "empty", role: "assistant", content: "", created_at: "",
      content_parts: [{ type: "text", text: "   " }, { type: "image_url", image_url: { url: " " } }] };
    const tool: HistoryResponse["messages"][number] = { ...empty, content_parts: [{ type: "text", text: "synthetic" }],
      tool_calls: [{ id: "call", type: "function", function: { name: "Read", arguments: "{}" } }] };
    expect(hasTerminalAssistantTail([empty])).toBe(false);
    expect(hasTerminalAssistantTail([tool])).toBe(false);
  });
  it("waits past an empty assistant checkpoint instead of treating it as a durable answer", async () => {
    const empty = { ...committedHistory, messages: committedHistory.messages.map((message) => message.id === "assistant-final" ? { ...message, content: "" } : message) };
    expect(hasTerminalAssistantTail(empty.messages)).toBe(false);
    const getHistory = vi.spyOn(agentClient, "getHistory").mockResolvedValueOnce(empty).mockResolvedValueOnce(committedHistory);
    const store = harness();
    await store.getState().loadChatHistory("session-1", { waitForAssistant: true, retries: 1, retryDelayMs: 1 });
    expect(getHistory).toHaveBeenCalledTimes(2);
    expect(store.getState().chats[0].messages.at(-1)).toMatchObject({ content: "final answer" });
  });
  it("keeps compressed transcript bodies when an older incomplete refetch resolves after canonical hydration", async () => {
    const older = deferred<HistoryResponse>(); const store = harness();
    const full = { ...committedHistory, compression_events: [{ id: "synthetic-summary", created_at: "2026-10-27T00:00:00Z", messages_compressed: 3, segments_removed: 1 }],
      messages: committedHistory.messages.map((message) => ({ ...message, compressed: true, compressed_by_event_id: "synthetic-summary" })) };
    vi.spyOn(agentClient, "getHistory").mockReturnValueOnce(older.promise).mockResolvedValueOnce(full);
    const staleRead = store.getState().loadChatHistory("session-1", { mode: "replace" });
    await store.getState().loadChatHistory("session-1", { mode: "monotonic" });
    older.resolve(staleToolTail); await staleRead;
    expect(store.getState().chats[0].messages.at(-1)).toMatchObject({ id: "assistant-final", content: "final answer", isCompressed: true });
    expect(store.getState().chats[0].messages.some((message) => "content" in message && message.content === "synthetic-summary")).toBe(false);
  });
  it("does not treat a tool tail as a committed assistant reply", () => {
    expect(hasTerminalAssistantTail(staleToolTail.messages)).toBe(false);
    expect(hasTerminalAssistantTail(committedHistory.messages)).toBe(true);
  });

  it("retries a tool-tail snapshot and applies the durable assistant tail", async () => {
    const getHistory = vi.spyOn(agentClient, "getHistory")
      .mockResolvedValueOnce(staleToolTail)
      .mockResolvedValueOnce(committedHistory);
    const store = harness();

    await store.getState().loadChatHistory("session-1", {
      waitForAssistant: true,
      retries: 1,
      retryDelayMs: 1,
    });

    expect(getHistory).toHaveBeenCalledTimes(2);
    const messages = store.getState().chats[0].messages;
    expect(messages.at(-1)).toMatchObject({
      id: "assistant-final",
      role: "assistant",
      type: "text",
      content: "final answer",
    });
  });

  it("applies an appended queued user message without waiting for an assistant tail", async () => {
    vi.useFakeTimers();
    const queuedHistory: HistoryResponse = {
      ...staleToolTail,
      messages: [
        ...staleToolTail.messages,
        {
          id: "queued-user",
          role: "user",
          content: "use this correction next",
          created_at: "2026-09-19T12:00:03Z",
        },
      ],
    };
    const getHistory = vi.spyOn(agentClient, "getHistory").mockResolvedValue(queuedHistory);
    vi.spyOn(agentClient, "getPendingQuestion").mockResolvedValue({
      has_pending_question: false,
    });
    const store = harness();

    store.getState().reconcileOpenSession("session-1", "message_appended");
    await vi.advanceTimersByTimeAsync(300);

    expect(getHistory).toHaveBeenCalledTimes(1);
    expect(store.getState().chats[0].messages.at(-1)).toMatchObject({
      id: "queued-user",
      role: "user",
      content: "use this correction next",
    });
  });
});


describe("explicit history read outcomes", () => {
  it("rejects opted-in failures without changing messages, and supports a later read-only retry", async () => {
    const store = harness()
    const before = store.getState().chats[0]
    const failure = new Error("503 unavailable")
    vi.spyOn(console, "warn").mockImplementation(() => {})
    const read = vi.spyOn(agentClient, "getHistory").mockRejectedValueOnce(failure).mockResolvedValueOnce(committedHistory)
    await expect(store.getState().loadChatHistory("session-1", { throwOnError: true })).rejects.toBe(failure)
    expect(store.getState().chats[0]).toBe(before)
    expect(read).toHaveBeenCalledTimes(1)
    await store.getState().loadChatHistory("session-1", { throwOnError: true })
    expect(store.getState().chats[0].messages.at(-1)?.id).toBe("assistant-final")
  })

  it("does not apply an aborted old read over a newer read for the same session", async () => {
    const store = harness()
    let resolve!: (value: HistoryResponse) => void
    vi.spyOn(agentClient, "getHistory").mockImplementationOnce(() => new Promise((done) => { resolve = done }))
      .mockResolvedValueOnce(committedHistory)
    const controller = new AbortController()
    const abandoned = store.getState().loadChatHistory("session-1", { throwOnError: true, signal: controller.signal })
    const cancelled = expect(abandoned).rejects.toMatchObject({ name: "AbortError" })
    controller.abort()
    await store.getState().loadChatHistory("session-1", { throwOnError: true })
    resolve({ session_id: "session-1", messages: [] })
    await cancelled
    expect(store.getState().chats[0].messages.at(-1)?.id).toBe("assistant-final")
  })

  it("keeps legacy best-effort callers compatible and rejects foreign history for explicit reads", async () => {
    const store = harness()
    vi.spyOn(console, "warn").mockImplementation(() => {})
    vi.spyOn(agentClient, "getHistory").mockRejectedValueOnce(new Error("503"))
      .mockResolvedValueOnce({ session_id: "another-session", messages: [] })
    await expect(store.getState().loadChatHistory("session-1")).resolves.toBeUndefined()
    await expect(store.getState().loadChatHistory("session-1", { throwOnError: true })).rejects.toThrow("History session mismatch")
    expect(store.getState().chats[0].messageCount).toBe(3)
  })
})

describe("concurrent history read authority", () => {
  const completedTool: HistoryResponse = {
    ...committedHistory,
    messages: committedHistory.messages.map((message) => message.role === "tool" ? {
      ...message,
      content: '{"exit_code":0,"stdout":"done"}',
      tool_success: true,
      metadata: { status: "completed", exit_code: 0 },
    } : message),
  };
  const incomplete = [
    { name: "missing tool result", history: { ...staleToolTail, messages: staleToolTail.messages.slice(0, 2) } },
    { name: "running tool result", history: { ...staleToolTail, messages: staleToolTail.messages.map((message) => message.role === "tool"
      ? { ...message, content: "running", metadata: { status: "running" } } : message) } },
  ];

  it.each(incomplete)("ignores an older $name after a newer completed/exit-0 history applies, without Abort", async ({ history }) => {
    const old = deferred<HistoryResponse>();
    const fresh = deferred<HistoryResponse>();
    const read = vi.spyOn(agentClient, "getHistory").mockReturnValueOnce(old.promise).mockReturnValueOnce(fresh.promise);
    const store = harness();
    const older = store.getState().loadChatHistory("session-1");
    const newer = store.getState().loadChatHistory("session-1");
    fresh.resolve(completedTool);
    await newer;
    const published = store.getState().chats[0];
    expect(published.messages.find((message) => message.id === "assistant-tool")).toMatchObject({ metadata: { status: "completed", exit_code: 0 } });
    expect(published.messages.find((message) => message.id === "tool-1")).toMatchObject({ type: "tool_result", isError: false, result: { result: '{"exit_code":0,"stdout":"done"}' } });
    old.resolve(history);
    await older;
    expect(store.getState().chats[0]).toBe(published);
    expect(read).toHaveBeenCalledTimes(2);
  });

  it.each([false, true])("confirms a genuine current-store monotonic no-op with strict=%s", async (strict) => {
    const pending = deferred<HistoryResponse>();
    vi.spyOn(agentClient, "getHistory").mockReturnValueOnce(pending.promise);
    const store = harness();
    const reading = store.getState().loadChatHistory("session-1", { mode: "monotonic", throwOnError: strict });
    const messages = mapHistoryMessagesToUi("session-1", completedTool.messages);
    store.getState().updateSession("session-1", { messages, messageCount: 12 });
    pending.resolve(staleToolTail);
    await expect(reading).resolves.toBeUndefined();
    expect(store.getState().chats[0].messages).toBe(messages);
    expect(store.getState().chats[0].messageCount).toBe(12);
  });

  it("keeps reads for different sessions independent", async () => {
    const a = deferred<HistoryResponse>();
    const b = deferred<HistoryResponse>();
    vi.spyOn(agentClient, "getHistory").mockReturnValueOnce(a.promise).mockReturnValueOnce(b.promise);
    const store = harness(["a", "b"]);
    const first = store.getState().loadChatHistory("a");
    const second = store.getState().loadChatHistory("b");
    b.resolve({ ...completedTool, session_id: "b" });
    await second;
    a.resolve({ ...completedTool, session_id: "a" });
    await first;
    for (const chat of store.getState().chats) expect(chat.messages.at(-1)?.id).toBe("assistant-final");
  });

  it.each([false, true])("does not let an older settled read release the newer pending reader with strict=%s", async (strict) => {
    const old = deferred<HistoryResponse>();
    const fresh = deferred<HistoryResponse>();
    vi.spyOn(agentClient, "getHistory").mockReturnValueOnce(old.promise).mockReturnValueOnce(fresh.promise);
    const store = harness();
    const published = store.getState().chats[0];
    const older = store.getState().loadChatHistory("session-1", { throwOnError: strict });
    const outcome = older.then(() => null, (error: unknown) => error);
    const newer = store.getState().loadChatHistory("session-1");
    old.resolve(staleToolTail);
    if (strict) expect(await outcome).toMatchObject({ name: "AbortError" });
    else expect(await outcome).toBeNull();
    expect(store.getState().chats[0]).toBe(published);
    fresh.resolve(completedTool);
    await newer;
    expect(store.getState().chats[0].messages.at(-1)?.id).toBe("assistant-final");
  });

  it("keeps separate stores with the same session id independent", async () => {
    const a = deferred<HistoryResponse>();
    const b = deferred<HistoryResponse>();
    vi.spyOn(agentClient, "getHistory").mockReturnValueOnce(a.promise).mockReturnValueOnce(b.promise);
    const firstStore = harness();
    const secondStore = harness();
    const first = firstStore.getState().loadChatHistory("session-1");
    const second = secondStore.getState().loadChatHistory("session-1");
    b.resolve(completedTool);
    await second;
    a.resolve(completedTool);
    await first;
    expect(firstStore.getState().chats[0].messages.at(-1)?.id).toBe("assistant-final");
    expect(secondStore.getState().chats[0].messages.at(-1)?.id).toBe("assistant-final");
  });

  it("does not revive an old success after the newer read fails, and allows an explicit retry", async () => {
    const old = deferred<HistoryResponse>();
    const fresh = deferred<HistoryResponse>();
    const failure = new Error("newer read unavailable");
    vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.spyOn(agentClient, "getHistory").mockReturnValueOnce(old.promise).mockReturnValueOnce(fresh.promise).mockResolvedValueOnce(completedTool);
    const store = harness();
    const published = store.getState().chats[0];
    const older = store.getState().loadChatHistory("session-1");
    const newer = store.getState().loadChatHistory("session-1", { throwOnError: true });
    const failureOutcome = expect(newer).rejects.toBe(failure);
    fresh.reject(failure);
    await failureOutcome;
    old.resolve(staleToolTail);
    await older;
    expect(store.getState().chats[0]).toBe(published);
    await store.getState().loadChatHistory("session-1", { throwOnError: true });
    expect(store.getState().chats[0].messages.at(-1)?.id).toBe("assistant-final");
  });

  it("does not confirm discarded strict error hydration when a competing feed read fails", async () => {
    const hydration = deferred<HistoryResponse>();
    const feed = deferred<HistoryResponse>();
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const read = vi.spyOn(agentClient, "getHistory").mockReturnValueOnce(hydration.promise).mockReturnValueOnce(feed.promise);
    const store = harness();
    const published = store.getState().chats[0];
    const completedEvidence = mapHistoryMessagesToUi("session-1", completedTool.messages);
    let visibleEvidence = completedEvidence;
    let historyLoaded = false;
    // A strict consumer may retire live evidence only after a confirmed read.
    // loadChatHistory itself is the real store action; only HTTP is deferred.
    const settled = store.getState().loadChatHistory("session-1", { throwOnError: true }).then(() => {
      historyLoaded = true;
      visibleEvidence = [];
      return null;
    }, (error: unknown) => error);
    const reconciling = store.getState().loadChatHistory("session-1", { mode: "monotonic" });
    feed.reject(new Error("feed history unavailable"));
    await reconciling;
    hydration.resolve(completedTool);
    expect(await settled).toMatchObject({ name: "AbortError" });
    expect(historyLoaded).toBe(false);
    expect(visibleEvidence).toBe(completedEvidence);
    expect(visibleEvidence.find((message) => message.id === "tool-1")).toMatchObject({ isError: false, result: { result: '{"exit_code":0,"stdout":"done"}' } });
    expect(store.getState().chats[0]).toBe(published);
    expect(read).toHaveBeenCalledTimes(2);
  });

  it("still rejects an opted-in old failure without issuing stale retries", async () => {
    const old = deferred<HistoryResponse>();
    const failure = new Error("old read unavailable");
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const read = vi.spyOn(agentClient, "getHistory").mockReturnValueOnce(old.promise).mockResolvedValue(completedTool);
    const store = harness();
    const older = store.getState().loadChatHistory("session-1", { throwOnError: true, retries: 1, retryDelayMs: 1 });
    const outcome = older.then(() => ({ error: null }), (error: unknown) => ({ error }));
    await store.getState().loadChatHistory("session-1");
    const published = store.getState().chats[0];
    old.reject(failure);
    expect((await outcome).error).toBe(failure);
    expect(read).toHaveBeenCalledTimes(2);
    expect(store.getState().chats[0]).toBe(published);
  });

  it.each(["superseded", "aborted"])("preserves an opted-in failure when its retry delay is %s", async (reason) => {
    vi.useFakeTimers();
    const failure = new Error("retrying read unavailable");
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const read = vi.spyOn(agentClient, "getHistory").mockRejectedValueOnce(failure).mockResolvedValue(completedTool);
    const store = harness();
    const controller = new AbortController();
    const older = store.getState().loadChatHistory("session-1", { throwOnError: true, retries: 1, retryDelayMs: 10, signal: controller.signal });
    const outcome = older.then(() => ({ error: null }), (error: unknown) => ({ error }));
    await Promise.resolve();
    expect(vi.getTimerCount()).toBe(1);
    if (reason === "superseded") await store.getState().loadChatHistory("session-1");
    else controller.abort();
    await vi.advanceTimersByTimeAsync(10);
    expect((await outcome).error).toBe(failure);
    expect(read).toHaveBeenCalledTimes(reason === "superseded" ? 2 : 1);
  });

  it.each([false, true])("stops a superseded assistant-tail retry without reading again with strict=%s", async (strict) => {
    vi.useFakeTimers();
    const read = vi.spyOn(agentClient, "getHistory").mockResolvedValueOnce(staleToolTail).mockResolvedValue(completedTool);
    const store = harness();
    const older = store.getState().loadChatHistory("session-1", { waitForAssistant: true, retries: 1, retryDelayMs: 10, throwOnError: strict });
    const outcome = older.then(() => null, (error: unknown) => error);
    await Promise.resolve();
    expect(vi.getTimerCount()).toBe(1);
    await store.getState().loadChatHistory("session-1");
    const published = store.getState().chats[0];
    await vi.advanceTimersByTimeAsync(10);
    if (strict) expect(await outcome).toMatchObject({ name: "AbortError" });
    else expect(await outcome).toBeNull();
    expect(read).toHaveBeenCalledTimes(2);
    expect(store.getState().chats[0]).toBe(published);
  });

  it.each([false, true])("does not let a pre-aborted invocation supersede an active read with strict=%s", async (strict) => {
    const pending = deferred<HistoryResponse>();
    const read = vi.spyOn(agentClient, "getHistory").mockReturnValueOnce(pending.promise);
    const store = harness();
    const older = store.getState().loadChatHistory("session-1");
    const controller = new AbortController();
    controller.abort();
    const abandoned = store.getState().loadChatHistory("session-1", { signal: controller.signal, throwOnError: strict });
    if (strict) await expect(abandoned).rejects.toMatchObject({ name: "AbortError" });
    else await expect(abandoned).resolves.toBeUndefined();
    pending.resolve(completedTool);
    await older;
    expect(read).toHaveBeenCalledTimes(1);
    expect(store.getState().chats[0].messages.at(-1)?.id).toBe("assistant-final");
  });

  it.each([false, true])("keeps an aborted failure's strict=%s error contract without releasing a newer reader", async (strict) => {
    const old = deferred<HistoryResponse>();
    const fresh = deferred<HistoryResponse>();
    vi.spyOn(agentClient, "getHistory").mockReturnValueOnce(old.promise).mockReturnValueOnce(fresh.promise);
    const store = harness();
    const controller = new AbortController();
    const older = store.getState().loadChatHistory("session-1", { signal: controller.signal, throwOnError: strict });
    const outcome = older.then(() => null, (error: unknown) => error);
    const newer = store.getState().loadChatHistory("session-1");
    controller.abort();
    const failure = new Error("abandoned failure");
    old.reject(failure);
    expect(await outcome).toBe(strict ? failure : null);
    fresh.resolve(completedTool);
    await newer;
    expect(store.getState().chats[0].messages.at(-1)?.id).toBe("assistant-final");
  });

  it("does not revive old success after the newest read is aborted, and accepts a later retry", async () => {
    const old = deferred<HistoryResponse>();
    const fresh = deferred<HistoryResponse>();
    vi.spyOn(agentClient, "getHistory").mockReturnValueOnce(old.promise).mockReturnValueOnce(fresh.promise).mockResolvedValueOnce(completedTool);
    const store = harness();
    const published = store.getState().chats[0];
    const older = store.getState().loadChatHistory("session-1");
    const controller = new AbortController();
    const newer = store.getState().loadChatHistory("session-1", { signal: controller.signal, throwOnError: true });
    const cancelled = expect(newer).rejects.toMatchObject({ name: "AbortError" });
    controller.abort();
    fresh.resolve(completedTool);
    await cancelled;
    old.resolve(staleToolTail);
    await older;
    expect(store.getState().chats[0]).toBe(published);
    await store.getState().loadChatHistory("session-1", { throwOnError: true });
    expect(store.getState().chats[0].messages.at(-1)?.id).toBe("assistant-final");
  });

  it("preserves the explicit session-mismatch error even for a superseded read", async () => {
    const old = deferred<HistoryResponse>();
    vi.spyOn(agentClient, "getHistory").mockReturnValueOnce(old.promise).mockResolvedValueOnce(completedTool);
    const store = harness();
    const older = store.getState().loadChatHistory("session-1", { throwOnError: true });
    const outcome = expect(older).rejects.toThrow("History session mismatch");
    await store.getState().loadChatHistory("session-1");
    const published = store.getState().chats[0];
    old.resolve({ session_id: "foreign-session", messages: [] });
    await outcome;
    expect(store.getState().chats[0]).toBe(published);
  });

  it.each([false, true])("reports a removed current chat as unconfirmed with strict=%s", async (strict) => {
    const pending = deferred<HistoryResponse>();
    const read = vi.spyOn(agentClient, "getHistory").mockReturnValueOnce(pending.promise);
    const store = harness();
    const reading = store.getState().loadChatHistory("session-1", { throwOnError: strict, retries: 2, retryDelayMs: 1 });
    const outcome = reading.then(() => null, (error: unknown) => error);
    store.setState({ chats: [] });
    pending.resolve(completedTool);
    if (strict) expect(await outcome).toMatchObject({ name: "AbortError" });
    else expect(await outcome).toBeNull();
    expect(read).toHaveBeenCalledTimes(1);
    expect(store.getState().chats).toEqual([]);
  });
});


describe("guarded history application", () => {
  it("does not let a pending old guard overwrite a newer confirmed history read", async () => {
    const pending = deferred<boolean>();
    const guard = vi.fn(() => pending.promise);
    vi.spyOn(agentClient, "getHistory").mockResolvedValueOnce(staleToolTail).mockResolvedValueOnce(committedHistory);
    const store = harness();
    const old = store.getState().loadChatHistory("session-1", { throwOnError: true, beforeApply: guard });
    const outcome = expect(old).rejects.toMatchObject({ name: "AbortError" });
    await vi.waitFor(() => expect(guard).toHaveBeenCalledOnce());
    await store.getState().loadChatHistory("session-1", { throwOnError: true });
    const current = store.getState().chats[0];
    pending.resolve(true);
    await outcome;
    expect(store.getState().chats[0]).toBe(current);
    expect(current.messages.at(-1)?.id).toBe("assistant-final");
  });

  it("does not commit when cancellation occurs while the guard is pending", async () => {
    const pending = deferred<boolean>();
    const guard = vi.fn(() => pending.promise);
    vi.spyOn(agentClient, "getHistory").mockResolvedValueOnce(committedHistory);
    const store = harness();
    const original = store.getState().chats[0];
    const controller = new AbortController();
    const read = store.getState().loadChatHistory("session-1", { signal: controller.signal, throwOnError: true, beforeApply: guard });
    const outcome = expect(read).rejects.toMatchObject({ name: "AbortError" });
    await vi.waitFor(() => expect(guard).toHaveBeenCalledOnce());
    controller.abort();
    pending.resolve(true);
    await outcome;
    expect(store.getState().chats[0]).toBe(original);
  });

  it("rechecks local navigation after the asynchronous check settles and before applying", async () => {
    vi.spyOn(agentClient, "getHistory").mockResolvedValueOnce(committedHistory);
    const store = harness(["session-1", "session-2"]);
    const original = store.getState().chats[0];
    const beforeApply = vi.fn(async () => {
      queueMicrotask(() => store.setState({ currentSessionId: "session-2" }));
      return true;
    });
    const read = store.getState().loadChatHistory("session-1", { throwOnError: true, beforeApply,
      canApply: () => store.getState().currentSessionId === "session-1" });
    await expect(read).rejects.toMatchObject({ name: "AbortError" });
    expect(store.getState().chats[0]).toBe(original);
    expect(store.getState().currentSessionId).toBe("session-2");
  });

  it("preserves newer session configuration while the target check is pending", async () => {
    const pending = deferred<boolean>();
    const guard = vi.fn(() => pending.promise);
    vi.spyOn(agentClient, "getHistory").mockResolvedValueOnce(committedHistory);
    const store = harness();
    const read = store.getState().loadChatHistory("session-1", { throwOnError: true, beforeApply: guard });
    await vi.waitFor(() => expect(guard).toHaveBeenCalledOnce());
    store.setState((state) => ({ chats: state.chats.map((chat) => ({ ...chat, config: { ...chat.config, projectId: "new-project" } })) }));
    pending.resolve(true);
    await read;
    expect(store.getState().chats[0].config.projectId).toBe("new-project");
    expect(store.getState().chats[0].messages.at(-1)?.id).toBe("assistant-final");
  });
});
