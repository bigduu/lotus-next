import { createRoot, createSignal, flush } from "solid-js"
import { beforeEach, afterEach, describe, expect, it, vi } from "vitest"

import { emptyWorkbenchState, readWorkbenchState, workbenchStorageKey } from "@/lib/workbenchState"

import { createWorkbenchState } from "./createWorkbenchState"

const endpoint = "https://one.example/api/v1"
let dispose: (() => void) | undefined
let latest: ReturnType<typeof createWorkbenchState>
let setSession: (id: string | null) => void
let setBackend: (scope: string) => void

function applyChanges(change: () => void) {
  change()
  flush()
}

function selectSession(session: string | null) {
  applyChanges(() => setSession(session))
}

function mount(session: string | null = null) {
  dispose?.()
  createRoot((cleanup) => {
    dispose = cleanup
    const [sessionId, changeSession] = createSignal(session)
    const [backend, changeBackend] = createSignal(endpoint)
    setSession = changeSession
    setBackend = changeBackend
    latest = createWorkbenchState(sessionId, backend)
  })
  flush()
}

beforeEach(() => { localStorage.clear(); mount() })
afterEach(() => { dispose?.(); dispose = undefined; vi.restoreAllMocks() })

describe("session workbench persistence", () => {
  it("restores open tabs, order, active tab and resource descriptors after remount", () => {
    selectSession("a")
    applyChanges(() => {
      latest.capture().setField("open", true)
      latest.capture().setField("tools", ["subagents", "review", "side-chat"])
      latest.capture().setField("tab", "side-chat")
      latest.capture().setField("order", ["browser:page-1", "tool:subagents", "tool:review", "tool:side-chat"])
      latest.capture().setField("subagents", { childId: "child-2", view: "messages" })
      latest.capture().setField("reviewTarget", "src/App.tsx")
      latest.capture().setField("browserActiveId", "page-1")
      latest.capture().setField("browserPresent", true)
    })
    const expected = latest.state()
    mount("a")
    expect(latest.state()).toEqual({ ...expected, tools: ["subagents", "review", "side-chat"] })
    expect(localStorage.getItem(latest.key()!)).not.toMatch(/password|cookie|token|pageContent/)
  })

  it("opens Results on request and restores it only in its own session", () => {
    selectSession("a")
    expect(latest.state().open).toBe(false)
    applyChanges(() => {
      latest.capture().openToolForSession("a", "results")
      latest.capture().setField("order", ["tool:results"])
    })
    mount("a")
    expect(latest.state()).toMatchObject({ open: true, tab: "results", tools: ["results"], order: ["tool:results"] })
    selectSession("b")
    expect(latest.state()).toEqual(emptyWorkbenchState())
  })

  it("isolates sessions/backends and ignores stale asynchronous updates", () => {
    selectSession("same-id")
    applyChanges(() => { latest.capture().setField("tools", ["inspector"]); latest.capture().setField("tab", "inspector") })
    const stale = latest.capture().setField
    selectSession("other")
    expect(latest.state()).toEqual(emptyWorkbenchState())
    applyChanges(() => stale("tab", "review"))
    expect(latest.state().tab).toBeNull()
    applyChanges(() => latest.capture().setField("tools", ["subagents"]))
    selectSession("same-id")
    expect(latest.state().tools).toEqual(["inspector"])
    setBackend("https://two.example/api/v1")
    selectSession("same-id")
    expect(latest.state()).toEqual(emptyWorkbenchState())
    setBackend(endpoint)
    selectSession("other")
    expect(latest.state().tools).toEqual(["subagents"])
  })

  it("keeps in-memory per-session state and rejects a setter from an earlier visit to the same session", () => {
    vi.spyOn(localStorage, "getItem").mockImplementation(() => { throw new Error("blocked") })
    vi.spyOn(localStorage, "setItem").mockImplementation(() => { throw new Error("blocked") })
    selectSession("a")
    applyChanges(() => latest.capture().setField("subagents", {
      childId: "child-a", view: "messages", branchExpansion: { defaultExpanded: true, exceptions: ["branch-a"] },
    }))
    const stale = latest.capture().setField
    selectSession("b")
    applyChanges(() => latest.capture().setField("tools", ["review"]))
    selectSession("a")
    applyChanges(() => stale("subagents", { childId: "stale", view: "messages" }))
    expect(latest.state().subagents).toEqual({
      childId: "child-a", view: "messages", branchExpansion: { defaultExpanded: true, exceptions: ["branch-a"] },
    })
    selectSession("b")
    expect(latest.state().tools).toEqual(["review"])
  })

  it("persists close, reorder and active selection changes", () => {
    selectSession("a")
    applyChanges(() => {
      latest.capture().setField("tools", ["review", "inspector"])
      latest.capture().setField("order", ["tool:review", "tool:inspector"])
      latest.capture().setField("tab", "review")
    })
    applyChanges(() => {
      latest.capture().setField("order", (order) => [...order].reverse())
      latest.capture().setField("tools", (tools) => tools.filter((tool) => tool !== "review"))
      latest.capture().setField("order", (order) => order.filter((id) => id !== "tool:review"))
      latest.capture().setField("tab", "inspector")
      latest.capture().setField("open", false)
    })
    expect(readWorkbenchState(latest.key())).toMatchObject({ tools: ["inspector"], order: ["tool:inspector"], tab: "inspector", open: false })
  })

  it("rejects malformed and future snapshots, and validates descriptors", () => {
    const key = workbenchStorageKey(endpoint, "a")!
    for (const value of ["broken", "null", JSON.stringify({ version: 99, state: { open: true } })]) {
      localStorage.setItem(key, value)
      expect(readWorkbenchState(key)).toEqual(emptyWorkbenchState())
    }
    localStorage.setItem(key, JSON.stringify({ version: 1, state: {
      open: "yes", tools: ["shell", "review", "review"], tab: "shell", order: ["tool:shell", "tool:review", "tool:review", 5], secondSid: {}, browserActiveId: 8,
    } }))
    expect(readWorkbenchState(key)).toMatchObject({ open: false, tools: ["review"], tab: null, order: ["tool:review"], subagents: { childId: null, view: "tree" }, browserActiveId: null })
  })

  it.each(["explicit", "legacy"])("restores over 256 %s branch choices in a v2 tree", mode => {
    const key = workbenchStorageKey(endpoint, "a")!
    const exceptions = Array.from({ length: 257 }, (_, i) => "actor-" + i)
    const subagents = mode === "legacy" ? { expandedActorIds: exceptions }
      : { branchExpansion: { defaultExpanded: true, exceptions } }
    localStorage.setItem(key, JSON.stringify({ version: 2, state: { subagents } }))
    expect(readWorkbenchState(key).subagents.branchExpansion).toEqual({ defaultExpanded: mode !== "legacy", exceptions })
  })

  it("ignores the retired work tab without dropping ordinary tools", () => {
    const key = workbenchStorageKey(endpoint, "a")!
    localStorage.setItem(key, JSON.stringify({ version: 2, state: {
      tab: "work", tools: ["work", "results"], order: ["tool:work", "tool:results"],
    } }))
    expect(readWorkbenchState(key)).toMatchObject({
      tab: null, tools: ["results"], order: ["tool:results"],
    })
  })

  it("preserves a legacy expanded list as a closed default with explicit exceptions", () => {
    const key = workbenchStorageKey(endpoint, "a")!
    localStorage.setItem(key, JSON.stringify({ version: 2, state: {
      subagents: { expandedActorIds: ["a", "branch-a", "a", null, ""] },
    } }))
    expect(readWorkbenchState(key).subagents.branchExpansion).toEqual({
      defaultExpanded: false, exceptions: ["a", "branch-a"],
    })
  })

  it("migrates a legacy side selection to a candidate in the Subagents tab", () => {
    const key = workbenchStorageKey(endpoint, "a")!
    localStorage.setItem(key, JSON.stringify({ version: 1, state: {
      open: true, tools: ["review", "session"], tab: "session",
      order: ["tool:session", "tool:review"], secondSid: "legacy-target",
    } }))
    selectSession("a")
    expect(latest.state()).toMatchObject({
      open: true, tab: "subagents", tools: ["review", "subagents"],
      order: ["tool:subagents", "tool:review"],
      subagents: { childId: "legacy-target", view: "messages" },
    })
    expect(JSON.parse(localStorage.getItem(key)!).version).toBe(2)
  })

  it("tolerates unavailable storage and does not persist a draft session", () => {
    const get = vi.spyOn(localStorage, "getItem").mockImplementation(() => { throw new Error("blocked") })
    const set = vi.spyOn(localStorage, "setItem").mockImplementation(() => { throw new Error("full") })
    selectSession("a")
    applyChanges(() => latest.capture().setField("open", true))
    expect(latest.state().open).toBe(true)
    expect(set).toHaveBeenCalled()
    applyChanges(() => latest.capture().openToolForSession("b", "task-dag"))
    selectSession("b")
    expect(latest.state()).toMatchObject({ open: true, tab: "task-dag" })
    get.mockRestore(); set.mockRestore()
    selectSession(null)
    applyChanges(() => latest.capture().setField("open", true))
    expect(localStorage.length).toBe(0)
  })

  it("applies navigation tool intents to their destination without changing the outgoing session", () => {
    selectSession("a")
    applyChanges(() => { latest.capture().setField("tools", ["review"]); latest.capture().setField("tab", "review") })
    applyChanges(() => latest.capture().openToolForSession("supervisor", "task-dag"))
    expect(latest.state().tools).toEqual(["review"])
    selectSession("supervisor")
    expect(latest.state()).toMatchObject({ open: true, tab: "task-dag", tools: ["task-dag"] })
    applyChanges(() => latest.capture().openToolForSession("a", "inspector"))
    selectSession("a")
    expect(latest.state()).toMatchObject({ open: true, tab: "inspector", tools: ["review", "inspector"] })
    selectSession("supervisor")
    expect(latest.state().tools).toEqual(["task-dag"])
  })

  it("merges same-session navigation with preceding updates in the same event", () => {
    selectSession("a")
    applyChanges(() => latest.capture().setField("subagents", { childId: "b", view: "messages" }))
    applyChanges(() => {
      latest.capture().setField("subagents", { childId: null, view: "tree" })
      latest.capture().openToolForSession("a", "inspector")
    })
    expect(latest.state()).toMatchObject({ subagents: { childId: null, view: "tree" }, open: true, tab: "inspector", tools: ["inspector"] })
  })

  it("rejects current- and destination-session writes from a disposed owner", () => {
    selectSession("a")
    const previous = latest.capture()
    mount("a")
    applyChanges(() => {
      previous.setField("open", true)
      previous.openToolForSession("b", "task-dag")
    })
    expect(latest.state()).toEqual(emptyWorkbenchState())
    expect(readWorkbenchState(workbenchStorageKey(endpoint, "b"))).toEqual(emptyWorkbenchState())
  })

  it("strips credentials and URL query/fragment from backend identity", () => {
    expect(workbenchStorageKey("https://user:secret@example.com/api/v1?token=secret#secret", "a"))
      .toBe(workbenchStorageKey("https://example.com/api/v1", "a"))
  })
})
