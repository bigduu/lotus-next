import { beforeEach, describe, expect, it } from "vitest"
import {
  SESSION_ORDER_STORAGE_KEY,
  clearSessionOrder,
  commitSessionOrder,
  compareSidebarSessions,
  parseSessionOrder,
  rankSessionAt,
  recordSessionUserInput,
  sessionOrderSnapshot,
  sessionSortTime,
} from "./sidebarSessionOrderState"

const chat = (id: string, createdAt: number) => ({ id, createdAt })
const ids = (chats: Array<{ id: string }>) => chats.map((entry) => entry.id)
/** Render an ordered list exactly as the sidebar does. */
const ordered = (chats: Array<{ id: string; createdAt: number }>, order = sessionOrderSnapshot()) =>
  ids([...chats].sort((left, right) => compareSidebarSessions(left, right, order)))

beforeEach(() => {
  localStorage.clear()
  clearSessionOrder()
})

it("uses server activity for recurring tasks without moving ordinary sessions", () => {
  const ordinary = { ...chat("old", 1_000), lastActivityAt: new Date(9_000).toISOString() }
  const task = { ...ordinary, createdByScheduleId: "daily" }
  expect(sessionSortTime(ordinary)).toBe(1_000)
  expect(sessionSortTime(task)).toBe(9_000)
  expect(sessionSortTime({ ...task, lastActivityAt: "invalid" })).toBe(1_000)
})

describe("session order storage", () => {
  it("ignores malformed snapshots instead of throwing", () => {
    expect(parseSessionOrder(null)).toEqual({ version: 1, ranks: {}, activity: {} })
    expect(parseSessionOrder("not json")).toEqual({ version: 1, ranks: {}, activity: {} })
    expect(parseSessionOrder(JSON.stringify({ version: 2, ranks: { a: 1 } }))).toEqual({ version: 1, ranks: {}, activity: {} })
    expect(parseSessionOrder(JSON.stringify({ version: 1, ranks: { a: 1, "": 2, b: "x" }, activity: { c: 5 } })))
      .toEqual({ version: 1, ranks: { a: 1 }, activity: { c: 5 } })
  })

  it("round-trips a committed order through storage", () => {
    commitSessionOrder(recordSessionUserInput("a", 1_000))
    const stored = parseSessionOrder(localStorage.getItem(SESSION_ORDER_STORAGE_KEY))
    expect(stored).toEqual(sessionOrderSnapshot())
    expect(stored.activity.a).toBe(1_000)
    expect(stored.ranks).toEqual({})
  })

  it("does not turn old submissions into manual order when another bucket was dragged", () => {
    const legacy = JSON.stringify({
      version: 1,
      ranks: { earlier: 1, dragged: 2.5, anchor: 2, submittedAfter: 3.5 },
      activity: { earlier: 100, dragged: 200, anchor: 300, submittedAfter: 400 },
    })
    const restored = parseSessionOrder(legacy)
    expect(restored.ranks).toEqual({ dragged: 2.5, anchor: 2 })
    expect(ordered([chat("submittedAfter", 1), chat("earlier", 2), chat("new", 500)], restored))
      .toEqual(["new", "submittedAfter", "earlier"])
  })

  it("discards old submission ranks but retains a drag across reload and new input", () => {
    const activity = { a: 100, b: 200 }
    const saved = (ranks: Record<string, number>) => JSON.stringify({ version: 1, activity, ranks })
    const used = parseSessionOrder(saved({ a: 1, b: 2 }))
    expect(used.ranks).toEqual({})
    expect(ordered([chat("a", 1), chat("b", 2), chat("new", 300)], used)).toEqual(["new", "b", "a"])
    commitSessionOrder(parseSessionOrder(saved({ a: 3.5, b: 3 })))
    recordSessionUserInput("b", 400)
    const restored = parseSessionOrder(localStorage.getItem(SESSION_ORDER_STORAGE_KEY))
    expect(ordered([chat("new", 500), chat("b", 2), chat("a", 1)], restored)).toEqual(["a", "b", "new"])
  })
})

describe("recency", () => {
  it("uses the later of creation and the user's last submission for grouping", () => {
    const order = recordSessionUserInput("old", 9_000)
    expect(sessionSortTime(chat("old", 1_000), order)).toBe(9_000)
    expect(sessionSortTime(chat("fresh", 5_000), order)).toBe(5_000)
  })

  it("keeps the newest submission when an older one arrives late", () => {
    recordSessionUserInput("a", 2_000)
    const order = recordSessionUserInput("a", 1_500)
    expect(order.activity.a).toBe(2_000)
  })

  it("compares submissions to the creation time of unsent sessions", () => {
    let order = recordSessionUserInput("written", 7_000)
    const chats = [chat("newer", 9_000), chat("written", 1_000)]
    expect(ordered(chats, order)).toEqual(["newer", "written"])
    order = recordSessionUserInput("written", 9_500)
    expect(ordered(chats, order)).toEqual(["written", "newer"])
    order = recordSessionUserInput("newer", 10_000)
    expect(ordered(chats, order)).toEqual(["newer", "written"])
  })

  it("falls back to creation time for sessions this device never ordered", () => {
    const chats = [chat("older", 1_000), chat("newest", 3_000), chat("middle", 2_000)]
    expect(ordered(chats, sessionOrderSnapshot())).toEqual(["newest", "middle", "older"])
    expect(compareSidebarSessions(chat("older", 1_000), chat("newest", 3_000), sessionOrderSnapshot())).toBeGreaterThan(0)
  })

  it("is stable for identical timestamps", () => {
    const chats = [chat("first", 5_000), chat("second", 5_000)]
    expect(ordered(chats.reverse())).toEqual(["first", "second"])
    recordSessionUserInput("first", 8_000)
    recordSessionUserInput("second", 8_000)
    expect(ordered([chat("first", 1_000), chat("second", 2_000)])).toEqual(["second", "first"])
  })
})

describe("drag positions", () => {
  /** Submissions in chronological order: `a` is the most recent one. */
  const written = () => {
    recordSessionUserInput("c", 1_000)
    recordSessionUserInput("b", 2_000)
    return recordSessionUserInput("a", 3_000)
  }
  const three = () => [chat("a", 0), chat("b", 0), chat("c", 0)]

  it("places a session above its target row", () => {
    let order = written()
    expect(ordered(three(), order)).toEqual(["a", "b", "c"])

    order = rankSessionAt(order, ["a", "b", "c"], "c", "a", false)
    expect(ordered(three(), order)).toEqual(["c", "a", "b"])
  })

  it("places a session below its target row and keeps the rest in order", () => {
    let order = written()
    order = rankSessionAt(order, ["a", "b", "c"], "a", "c", true)
    expect(ordered(three(), order)).toEqual(["b", "c", "a"])
  })

  it("lets a never-ordered session be positioned between two ordered ones", () => {
    let order = recordSessionUserInput("a", 2_000)
    order = recordSessionUserInput("b", 1_000)
    const chats = [chat("a", 0), chat("b", 0), chat("untouched", 10_000)]
    expect(ordered(chats, order)).toEqual(["untouched", "a", "b"])
    order = rankSessionAt(order, ordered(chats, order), "untouched", "a", true)
    expect(ordered(chats, order)).toEqual(["a", "untouched", "b"])
  })

  it("preserves explicit drag positions across submissions", () => {
    let order = recordSessionUserInput("a", 1_000)
    order = recordSessionUserInput("b", 2_000)
    order = commitSessionOrder(rankSessionAt(order, ["b", "a"], "b", "a", true))
    expect(ordered([chat("a", 0), chat("b", 0)], order)).toEqual(["a", "b"])
    order = recordSessionUserInput("b", 3_000)
    expect(ordered([chat("a", 0), chat("b", 0)], order)).toEqual(["a", "b"])
  })

  it("ignores drops that cannot be positioned", () => {
    const order = recordSessionUserInput("a", 1_000)
    expect(rankSessionAt(order, ["a"], "a", "a")).toBe(order)
    expect(rankSessionAt(order, ["a"], "a", "missing")).toBe(order)
    expect(rankSessionAt(order, ["a"], "", "a")).toBe(order)
  })
})
