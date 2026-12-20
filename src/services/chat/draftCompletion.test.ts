import { beforeEach, expect, it, vi } from "vitest"
import type { ChatItem, Message } from "@shared/types/chat"
import { createDraftCompletions } from "./draftCompletion"

const postOnce = vi.hoisted(() => vi.fn())
vi.mock("@services/api", () => ({ apiClient: { postOnce } }))

beforeEach(() => { postOnce.mockReset() })

const user: Message = { id: "u", createdAt: "1", role: "user", content: "Compare both implementations." }
const answer: Message = { id: "a", createdAt: "2", role: "assistant", type: "text", content: "The second one is faster." }

it("shares a pending result across visits and keeps identical drafts in other sessions independent", async () => {
  const cache = createDraftCompletions()
  const turns = [user, answer]
  const first = cache.forSession("a", "host", turns)
  let finish!: (value: unknown) => void
  postOnce.mockReturnValueOnce(new Promise(resolve => { finish = resolve })).mockResolvedValueOnce({ suffix: " memory" })
  const pending = first.predict("Compare")
  const other = cache.forSession("b", "host", turns)
  expect(await other.predict("Compare")).toBe(" memory")
  const back = cache.forSession("a", "host", turns.map(turn => ({ ...turn })))
  expect(back.predict("Compare")).toBe(pending)
  expect(postOnce.mock.calls[0][2].signal.aborted).toBe(false)
  finish({ suffix: " performance" })
  expect(await back.predict("Compare")).toBe(" performance")
  expect(postOnce).toHaveBeenCalledTimes(2)
  expect(postOnce.mock.calls.map(([, body]) => body)).toEqual([
    { session_id: "a", draft: "Compare" }, { session_id: "b", draft: "Compare" },
  ])
})

it.each(["ready", "pending"])("retires a %s prediction after an earlier turn is deleted", async state => {
  const cache = createDraftCompletions()
  const turns = [{ ...user, id: "old", content: "Earlier constraint" }, user, answer]
  const before = cache.forSession("a", "host", turns)
  let finish!: (value: unknown) => void
  postOnce.mockReturnValueOnce(new Promise(resolve => { finish = resolve }))
  const pending = before.predict("Check")
  if (state === "ready") {
    finish({ suffix: " the earlier constraint" })
    expect(await pending).toBe(" the earlier constraint")
  }
  const after = cache.forSession("a", "host", [user, answer])
  if (state === "pending") finish({ suffix: " the earlier constraint" })
  expect(after.select("Check")).toBeUndefined()
  expect(postOnce.mock.calls[0][2].signal.aborted).toBe(true)
  if (state === "pending") expect(await pending).toBeNull()
})

it("keeps a stable page cursor through pagination and retires compacted or invalidated context", async () => {
  postOnce.mockResolvedValue({ suffix: " the change" })
  const cache = createDraftCompletions()
  const session: ChatItem = {
    id: "a", title: "Chat", createdAt: 1, messages: [user, answer],
    historyWindow: { startIndex: 1, beforeMessageId: "old", messageIds: ["u", "a"] },
    config: {
      systemPromptId: "", baseSystemPrompt: "", lastUsedEnhancedPrompt: null,
      syncCursor: { messageCount: 3, lastMessageId: "a", hasPendingQuestion: false, pendingQuestionToolCallId: null },
    },
  }
  const get = () => cache.forSession("a", "host", session.messages, session)
  const first = get()
  await first.predict("Check")
  session.messages.unshift({ ...user, id: "old" })
  expect(get()).toBe(first)
  session.config.compressionEvents = [{ id: "c", createdAt: "3", messagesCompressed: 1, segmentsRemoved: 1 }]
  const next = get()
  expect(next).not.toBe(first)
  expect(first.select("Check")).toBeUndefined()
  await next.predict("Check")
  cache.discard(session.id)
  expect(next.select("Check")).toBeUndefined()
  expect(get()).not.toBe(next)
})

it("discards results on a changed answer, session lifetime, preference reset or eviction", async () => {
  postOnce.mockResolvedValue({ suffix: "Can we measure the speedup?" })
  const cache = createDraftCompletions()
  const first = cache.forSession("a", "host/1", [user, answer])
  expect(await first.predict("")).toBe("Can we measure the speedup?")
  expect(postOnce.mock.calls[0][1]).toEqual({ draft: "", session_id: "a", expected_assistant_message_id: "a" })
  const edited = [user, { ...answer, content: "The first one is faster." }]
  const revised = cache.forSession("a", "host/1", edited)
  expect(revised).not.toBe(first)
  expect(first.select("")).toBeUndefined()
  const next = cache.forSession("a", "host/2", edited)
  expect(next).not.toBe(revised)
  await next.predict("")
  for (let i = 0; i < 16; i++) cache.forSession(String(i), "host", [])
  expect(next.select("")).toBeUndefined()
  const after = cache.forSession("a", "host/2", edited)
  await after.predict("")
  cache.clear()
  expect(postOnce.mock.calls.at(-1)![2].signal.aborted).toBe(true)
  expect(after.select("")).toBeUndefined()
})

it("admits a referenced link and issue, without treating a numeric prefix as a match", async () => {
  const completion = createDraftCompletions().forSession("session", "host", [
    user, { ...answer, content: "See #1413 on https://example.org/issues." },
  ])
  const known = " #1413 on https://example.org/issues"
  postOnce.mockResolvedValueOnce({ suffix: known }).mockResolvedValueOnce({ suffix: " #14" })
  expect(await completion.predict("Please open")).toBe(known)
  expect(await completion.predict("Please review")).toBeNull()
})

it("does not repeat declined or empty predictions and keeps the original eligibility rules", async () => {
  const cache = createDraftCompletions()
  const completion = cache.forSession(null, "unsaved", [])
  for (const draft of ["", "a", "   ", "/help", "a".repeat(1601)]) {
    expect(await completion.predict(draft)).toBeNull()
  }
  expect(postOnce).not.toHaveBeenCalled()
  postOnce.mockResolvedValueOnce({ suffix: null }).mockResolvedValueOnce({ suffix: " both" })
  expect(await completion.predict("Compare")).toBeNull()
  expect(await completion.predict("Compare")).toBeNull()
  expect(await completion.predict("Compare them")).toBe(" both")
  completion.dismiss("Compare them")
  expect(await completion.predict("Compare them")).toBeNull()
  expect(postOnce).toHaveBeenCalledTimes(2)
})

it.each([
  ["请检查", " the results.", null],
  ["Check the", "天气怎么样？", null],
  ["请检查", "请检查构建结果", null],
  ["", answer.content, null],
  ["", "天气怎么样？", null],
  ["", "/clear", null],
  ["Review", " one\ntwo", null],
  ["Review", "a".repeat(321), null],
  ["Check the", " changes in #1413", null],
  ["Check the", " link https://elsewhere.example/", null],
  ["Check the", " results.  ", " results."],
  ["再帮我", "确认一下第二种方案的风险。", "确认一下第二种方案的风险。"],
  ["请检查", " TypeScript 类型", " TypeScript 类型"],
  ["请检查", " TypeScript", " TypeScript"],
  ["Check the API", " response.", " response."],
])("checks the continuation for %j (case %#)", async (draft, suffix, expected) => {
  postOnce.mockResolvedValue({ suffix })
  const completion = createDraftCompletions().forSession("a", "host", [user, answer])
  expect(await completion.predict(draft)).toBe(expected)
})
