import { describe, expect, it } from "vitest"
import { isSessionUnread, mergeReadMarkers, parseReadState } from "./sessionReadMarkers"

describe("session read markers", () => {
  it("marks opened content read and detects later activity", () => {
    const chat = { id: "a", messageCount: 2, lastActivityAt: "2026-09-07T00:00:00Z" }
    expect(isSessionUnread(chat, {})).toBe(true)
    const state = mergeReadMarkers({}, [chat], 1)
    expect(isSessionUnread(chat, state)).toBe(false)
    expect(isSessionUnread({ ...chat, messageCount: 3 }, state)).toBe(true)
    expect(isSessionUnread({ ...chat, lastActivityAt: "2026-09-07T00:01:00Z" }, state)).toBe(true)
    expect(mergeReadMarkers(state, [{ ...chat, messageCount: 1 }])).toBe(state)
  })
  it("retains the furthest activity and message count in a single batch", () => {
    const first = { id: "a", messageCount: 3 }
    const later = { id: "a", messageCount: 2, lastActivityAt: "2026-09-07T00:01:00Z" }
    const chats = [first, later, { id: "b", messageCount: 1 }]
    const state = mergeReadMarkers({}, chats, 42)
    expect(state.a).toEqual({ at: Date.parse(later.lastActivityAt), count: 3, readAt: 42 })
    expect(state.b).toEqual({ at: 0, count: 1, readAt: 42 })
    expect(mergeReadMarkers(state, chats)).toBe(state)
  })
  it("does not mark empty sessions or title-only updates unread", () => {
    const chat = { id: "a", messageCount: 2 }
    const state = mergeReadMarkers({}, [chat])
    expect(isSessionUnread({ ...chat, updatedAt: "2026-09-08T00:00:00Z" }, state)).toBe(false)
    expect(isSessionUnread({ id: "empty", messageCount: 0 }, {})).toBe(false)
  })
  it("ignores corrupt storage and bounds retained markers", () => {
    expect(parseReadState("not-json")).toEqual({})
    expect(parseReadState('{"a":{"at":"bad"}}')).toEqual({})
    const state = Object.fromEntries(Array.from({ length: 2_100 }, (_, i) => [String(i), { at: i, count: 1, readAt: i }]))
    const parsed = parseReadState(JSON.stringify(state))
    expect(Object.keys(parsed)).toHaveLength(2_000)
    expect(parsed["0"]).toBeUndefined()
  })
})
