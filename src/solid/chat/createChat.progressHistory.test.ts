import { expect, it, vi } from "vitest"
import { agentClient } from "@services/chat/AgentService"
import { mapHistoryMessagesToUi } from "@shared/store/appStore/slices/chatSessionSlice/messageMapping"
import { appStore } from "@shared/store/appStore/state"
import { settleChat } from "./chatInteractionTestHarness"
import { feedMessages, feedSessions, history, queueStream, session, useChatStreamFixture, user, type Chat } from "./chatStreamTestHarness"
import { buildLiveItems, buildRenderItems, messageText, toolCallCount } from "./history/historyProjection"

const mount = useChatStreamFixture()
const at = "2026-11-28T12:00:00Z"
const progress = ["Fetch completed.", "The local HEAD is confirmed."]
type HistoryRow = Parameters<typeof mapHistoryMessagesToUi>[1][number]

function savedToolRound(index: number, body: string, reasoning: string): HistoryRow[] {
  const callId = `call-${index}`
  return [{
    id: `assistant-${index}`, role: "assistant", phase: "commentary", content: body, reasoning,
    tool_calls: [{ id: callId, type: "function", function: { name: "Read", arguments: "{}" } }],
    created_at: at,
  }, {
    id: `result-${index}`, role: "tool", tool_call_id: callId, content: "Read complete", created_at: at,
  }]
}

function visibleProgress(chat: Chat) {
  const rows = [
    ...buildRenderItems(chat.messages),
    ...buildLiveItems(chat.transcriptLiveSegments, chat.streaming, chat.streamingReasoning,
      chat.streamPhase === "streaming", chat.streamStatus, (key) => key),
  ]
  return {
    bodies: rows.flatMap((row) => row.kind === "msg" && row.m.role === "assistant" ? [messageText(row.m)] : []),
    tools: rows.reduce((count, row) => count + toolCallCount([row]), 0),
  }
}

it("uses saved progress once while later text and tool output keep streaming", async () => {
  vi.useFakeTimers()
  const id = "progress-history"
  const input = user("current-user", "Inspect the fixture", at)
  const stream = queueStream(id, input.id)
  feedSessions([session(id)])
  const { chat } = await mount(id)
  await settleChat(async () => {
    await expect(chat.send(input.content)).resolves.toMatchObject({ kind: "accepted" })
  })

  const saved: HistoryRow[] = [{ id: input.id, role: "user", content: input.content, created_at: at }]
  await settleChat(async () => {
    for (const [index, body] of progress.entries()) {
      const callId = `call-${index}`
      const reasoning = `Inspect round ${index}`
      stream.handlers.onReasoningToken(reasoning)
      stream.handlers.onToken(body)
      stream.handlers.onToolStart(callId, "Read", {})
      stream.handlers.onToolComplete(callId, { success: true, result: "Read complete" })
      saved.push(...savedToolRound(index, body, reasoning))
    }
    // A new round may legitimately say the same thing before its own tool call.
    stream.handlers.onReasoningToken("Inspect round 0")
    stream.handlers.onToken(progress[0])
    stream.handlers.onToolStart("later-call", "Read", {})
    stream.handlers.onToolToken("later-call", "Still reading")
    await vi.advanceTimersByTimeAsync(32)
  })
  expect(visibleProgress(chat)).toEqual({ bodies: [...progress, progress[0]], tools: 3 })

  history().mockImplementationOnce(async () => feedMessages(id, mapHistoryMessagesToUi(id, saved, 0)))
  await settleChat(() => stream.handlers.onSessionHistoryCommitted(id))

  expect(visibleProgress(chat)).toEqual({ bodies: [...progress, progress[0]], tools: 3 })
  expect(chat.streamPhase).toBe("streaming")
  expect(chat.transcriptLiveSegments).toEqual([
    { kind: "text", text: progress[0], reasoning: "Inspect round 0" },
    { kind: "tools", calls: [{ toolCallId: "later-call", toolName: "Read", args: {}, output: "Still reading", status: "running" }] },
  ])
  await settleChat(async () => {
    stream.handlers.onToolToken("later-call", " the next file")
    await vi.advanceTimersByTimeAsync(32)
  })
  expect(chat.transcriptLiveSegments.at(-1)).toMatchObject({ calls: [{ output: "Still reading the next file" }] })
  await settleChat(async () => {
    stream.handlers.onToolComplete("later-call", { success: true, result: "Read complete" })
    stream.handlers.onReasoningToken("Check the new result")
    stream.handlers.onToken("Continuing")
    await vi.advanceTimersByTimeAsync(32)
    stream.handlers.onToken(" with new evidence.")
    await vi.advanceTimersByTimeAsync(200)
  })
  expect(visibleProgress(chat)).toEqual({ bodies: [...progress, progress[0], "Continuing with new evidence."], tools: 3 })
  expect(chat.streamingReasoning).toBe("Check the new result")
  expect(agentClient.execute).toHaveBeenCalledTimes(1)
})

it("keeps saved progress handed off while an interjection is waiting for history", async () => {
  vi.useFakeTimers()
  const id = "progress-history-interjection"
  const input = user("current-user", "Inspect the fixture", at)
  const guidance = user("guidance", "Also check the next file", at)
  const stream = queueStream(id, input.id)
  feedSessions([session(id)])
  const { chat } = await mount(id)
  await settleChat(async () => {
    await expect(chat.send(input.content)).resolves.toMatchObject({ kind: "accepted" })
  })
  await settleChat(async () => {
    stream.handlers.onReasoningToken("Inspect round 0")
    stream.handlers.onToken(progress[0])
    stream.handlers.onToolStart("call-0", "Read", {})
    stream.handlers.onToolComplete("call-0", { success: true, result: "Read complete" })
    await vi.advanceTimersByTimeAsync(32)
  })
  const saved = [input, ...mapHistoryMessagesToUi(id, savedToolRound(0, progress[0], "Inspect round 0"))]
  await settleChat(() => feedMessages(id, saved))
  expect(chat.transcriptLiveSegments).toEqual([])

  await settleChat(() => stream.handlers.onMessageAppended(id, guidance.id, true, guidance))
  expect(visibleProgress(chat)).toEqual({ bodies: [progress[0]], tools: 1 })
  expect(chat.transcriptLiveSegments).toEqual([{ kind: "interjection", messageId: guidance.id, message: guidance }])
  await settleChat(async () => {
    stream.handlers.onToken("Checking the next file.")
    await vi.advanceTimersByTimeAsync(32)
  })
  await settleChat(() => feedMessages(id, [...saved, guidance]))
  expect(chat.transcriptLiveSegments).toEqual([])
  expect(visibleProgress(chat)).toEqual({ bodies: [progress[0], "Checking the next file."], tools: 1 })
})

it.each(["cold", "loaded", "paged"] as const)("keeps the %s observer's progress when later history reuses its tool id", async (initialState) => {
  vi.useFakeTimers()
  const id = `observed-progress-history-${initialState}`
  const earlier = user("earlier-user", "Previous request", at)
  const input = user("observed-user", "Inspect the fixture", at)
  const next = user("next-user", "Inspect another fixture", at)
  const baseline = mapHistoryMessagesToUi(id, savedToolRound(9, "Already saved", "Earlier round"))
  const initialHistory = initialState === "paged" ? baseline : [earlier, input, ...baseline]
  feedSessions([{ ...session(id, initialState === "cold" ? [] : initialHistory), isRunning: true }])
  const stream = queueStream(id)
  appStore.getState().markForceSubscribe(id)
  const { chat } = await mount(id)
  expect(agentClient.execute).not.toHaveBeenCalled()

  if (initialState === "cold") await settleChat(() => feedMessages(id, initialHistory))
  await settleChat(async () => {
    stream.handlers.onReasoningToken("Inspect round 0")
    stream.handlers.onToken(progress[0])
    stream.handlers.onToolStart("call-0", "Read", {})
    stream.handlers.onToolComplete("call-0", { success: true, result: "Observed run evidence" })
    await vi.advanceTimersByTimeAsync(32)
  })
  const observedProgress = chat.transcriptLiveSegments
  expect(observedProgress).toHaveLength(2)

  const nextProgress = mapHistoryMessagesToUi(id, savedToolRound(0, progress[0], "Inspect round 0"))
  await settleChat(() => feedMessages(id, [...initialHistory, next, ...nextProgress]))
  expect(chat.transcriptLiveSegments).toEqual(observedProgress)

  const ownProgress = mapHistoryMessagesToUi(id, savedToolRound(0, progress[0], "Inspect round 0").map((row) => ({
    ...row, id: `observed-${row.id}`, content: row.role === "tool" ? "Observed run evidence" : row.content,
  })))
  await settleChat(() => feedMessages(id, [...initialHistory, ...ownProgress, next, ...nextProgress]))
  expect(chat.transcriptLiveSegments).toEqual([])
})
