import { beforeEach, describe, expect, it, vi } from "vitest"
import { createStore } from "zustand/vanilla"

const api = vi.hoisted(() => ({ get: vi.fn() }))
vi.mock("@services/api", () => ({ apiClient: api }))

import { createTaskListSlice, type TaskItemStatus, type TaskList, type TaskListSlice } from "./todoListSlice"

function taskList(sessionId: string, status: TaskItemStatus, version?: number): TaskList {
  return {
    session_id: sessionId,
    title: `Plan for ${sessionId}`,
    items: [{ id: "read", description: "Verify the source", status, depends_on: [], notes: "" }],
    created_at: "2026-11-07T02:39:39Z",
    updated_at: "2026-11-07T02:45:11Z",
    ...(version !== undefined ? { version } : {}),
  }
}

describe("Task snapshots and live progress", () => {
  beforeEach(() => api.get.mockReset())

  it("keeps the reconnect snapshot's version and rejects an older progress event", async () => {
    const store = createStore<TaskListSlice>()(createTaskListSlice)
    const snapshot = taskList("work-child", "completed", 48)
    api.get.mockResolvedValue(snapshot)

    await store.getState().loadTaskList("work-child")
    store.getState().updateTaskListDelta("work-child", {
      session_id: "work-child", item_id: "read", status: "in_progress", tool_calls_count: 2, version: 47,
    })

    expect(store.getState().taskLists["work-child"]).toEqual(snapshot)
    expect(store.getState().getTaskListVersion("work-child")).toBe(48)
  })

  it("recovers missing tasks without reverting newer live progress or duplicating the read", async () => {
    const store = createStore<TaskListSlice>()(createTaskListSlice)
    const sessionId = "root"
    const baseline = taskList(sessionId, "pending", 3)
    const report = { ...baseline.items[0], id: "report", depends_on: ["read"] }
    const committed = { ...taskList(sessionId, "pending", 4), items: [...baseline.items, report] }
    store.getState().setTaskList(sessionId, baseline)
    let respond!: (value: TaskList) => void
    api.get.mockReturnValueOnce(new Promise<TaskList>((resolve) => { respond = resolve }))

    const missingProgress = {
      session_id: sessionId, item_id: report.id, status: "in_progress", tool_calls_count: 2, version: 5,
    } as const
    store.getState().updateTaskListDelta(sessionId, missingProgress)
    expect(store.getState().getTaskListVersion(sessionId)).toBe(3)
    store.getState().updateTaskListDelta(sessionId, {
      session_id: sessionId, item_id: "read", status: "completed", tool_calls_count: 1, version: 6,
    })
    const displayed: TaskItemStatus[] = []
    const stop = store.subscribe((state) => { displayed.push(state.taskLists[sessionId].items[0].status) })
    store.getState().updateTaskListDelta(sessionId, missingProgress)
    expect(api.get).toHaveBeenCalledTimes(1)
    respond(committed)

    await vi.waitFor(() => expect(store.getState().taskLists[sessionId].version).toBe(4))
    stop()
    expect(store.getState().taskLists[sessionId].items).toMatchObject([
      { id: "read", status: "completed" },
      { id: "report", status: "in_progress", depends_on: ["read"], tool_calls_count: 2 },
    ])
    expect(store.getState().getTaskListVersion(sessionId)).toBe(6)
    expect(displayed).toEqual(["completed"])
    expect(api.get).toHaveBeenCalledTimes(1)
  })

  it.each([5, 7])("preserves known progress when a missing task update arrives at v%i", async (version) => {
    const store = createStore<TaskListSlice>()(createTaskListSlice)
    const sessionId = "root"
    const baseline = taskList(sessionId, "pending", 3)
    const report = { ...baseline.items[0], id: "report", depends_on: ["read"] }
    store.getState().setTaskList(sessionId, baseline)
    api.get.mockResolvedValueOnce({ ...baseline, version: 4, items: [...baseline.items, report] })

    store.getState().updateTaskListDelta(sessionId, {
      session_id: sessionId, item_id: "read", status: "completed", tool_calls_count: 2, version: 6,
    })
    store.getState().updateTaskListDelta(sessionId, {
      session_id: sessionId, item_id: "report", status: "in_progress", tool_calls_count: 1, version,
    })

    await vi.waitFor(() => expect(store.getState().taskLists[sessionId].version).toBe(4))
    expect(store.getState().taskLists[sessionId].items).toMatchObject([
      { id: "read", status: "completed" },
      { id: "report", status: "in_progress" },
    ])
    expect(store.getState().getTaskListVersion(sessionId)).toBe(Math.max(6, version))
    expect(api.get).toHaveBeenCalledTimes(1)
  })

  it.each([3, 4])("preserves a missing task's progress through an intervening v%i plan", async (version) => {
    const store = createStore<TaskListSlice>()(createTaskListSlice)
    const sessionId = "root"
    const baseline = taskList(sessionId, "pending", 3)
    const report = { ...baseline.items[0], id: "report", depends_on: ["read"] }
    store.getState().setTaskList(sessionId, baseline)
    let respond!: (value: TaskList) => void
    api.get.mockReturnValueOnce(new Promise<TaskList>((resolve) => { respond = resolve }))

    store.getState().updateTaskListDelta(sessionId, {
      session_id: sessionId, item_id: report.id, status: "completed", tool_calls_count: 2, version: 6,
    })
    store.getState().setTaskList(sessionId, { ...baseline, version })
    respond({ ...baseline, version: 5, items: [...baseline.items, report] })

    await vi.waitFor(() => expect(store.getState().taskLists[sessionId].version).toBe(5))
    expect(store.getState().taskLists[sessionId].items[1]).toMatchObject({
      id: "report", status: "completed", tool_calls_count: 2,
    })
    expect(store.getState().getTaskListVersion(sessionId)).toBe(6)
    expect(api.get).toHaveBeenCalledTimes(1)
  })

  it("honors a later committed plan after an earlier push already resolved the missing task", async () => {
    const store = createStore<TaskListSlice>()(createTaskListSlice)
    const sessionId = "root"
    const baseline = taskList(sessionId, "pending", 3)
    const report = { ...baseline.items[0], id: "report", depends_on: ["read"] }
    const recovered = { ...baseline, version: 4, items: [...baseline.items, report] }
    store.getState().setTaskList(sessionId, baseline)
    let respond!: (value: TaskList) => void
    api.get.mockReturnValueOnce(new Promise<TaskList>((resolve) => { respond = resolve }))

    store.getState().updateTaskListDelta(sessionId, {
      session_id: sessionId, item_id: "report", status: "in_progress", tool_calls_count: 1, version: 5,
    })
    store.getState().updateTaskListDelta(sessionId, {
      session_id: sessionId, item_id: "read", status: "completed", tool_calls_count: 2, version: 6,
    })
    store.getState().setTaskList(sessionId, recovered)
    expect(store.getState().getTaskListVersion(sessionId)).toBe(6)
    const committed: TaskList = {
      ...recovered, version: 5,
      items: [{ ...baseline.items[0], status: "blocked" }, { ...report, status: "completed" }],
    }
    store.getState().setTaskList(sessionId, committed)
    respond(recovered)
    await Promise.resolve()

    expect(store.getState().taskLists[sessionId]).toEqual(committed)
    expect(store.getState().getTaskListVersion(sessionId)).toBe(5)
  })

  it("keeps a newer Worker update when an older HTTP response or full event arrives", async () => {
    const store = createStore<TaskListSlice>()(createTaskListSlice)
    const root = taskList("supervisor", "blocked", 1491)
    const child = taskList("work-child", "in_progress", 47)
    store.getState().setTaskList("supervisor", root)
    store.getState().setTaskList("work-child", child)
    let respond!: (value: TaskList) => void
    api.get.mockReturnValueOnce(new Promise<TaskList>((resolve) => { respond = resolve }))
      .mockRejectedValueOnce(new Error("optional refresh unavailable"))

    const reload = store.getState().loadTaskList("work-child")
    store.getState().updateTaskListDelta("work-child", {
      session_id: "work-child", item_id: "read", status: "completed", tool_calls_count: 3, version: 49,
    })
    respond(taskList("work-child", "in_progress", 48))
    await reload
    store.getState().setTaskList("work-child", taskList("work-child", "pending", 47))

    expect(store.getState().taskLists.supervisor).toEqual(root)
    expect(store.getState().taskLists["work-child"].items[0].status).toBe("completed")
    expect(store.getState().getTaskListVersion("work-child")).toBe(49)
  })

  it("keeps live progress when a committed plan resets the version during an HTTP read", async () => {
    const store = createStore<TaskListSlice>()(createTaskListSlice)
    store.getState().setTaskList("work-child", taskList("work-child", "pending", 2))
    store.getState().updateTaskListDelta("work-child", {
      session_id: "work-child", item_id: "read", status: "in_progress", tool_calls_count: 3, version: 5,
    })
    let respond!: (value: TaskList) => void
    api.get.mockReturnValueOnce(new Promise<TaskList>((resolve) => { respond = resolve }))
      .mockResolvedValueOnce({ session_id: "work-child", items: [] })

    const reload = store.getState().loadTaskList("work-child")
    store.getState().setTaskList("work-child", taskList("work-child", "pending", 3))
    store.getState().updateTaskListDelta("work-child", {
      session_id: "work-child", item_id: "read", status: "completed", tool_calls_count: 2, version: 5,
    })
    respond(taskList("work-child", "in_progress", 4))
    await reload

    expect(store.getState().taskLists["work-child"].items[0].status).toBe("completed")
    expect(store.getState().getTaskListVersion("work-child")).toBe(5)
  })

  it("accepts legacy unversioned lists until a versioned update and after an explicit reset", () => {
    const store = createStore<TaskListSlice>()(createTaskListSlice)
    const legacy = taskList("work-child", "pending")
    store.getState().setTaskList("work-child", legacy)
    expect(store.getState().taskLists["work-child"]).toEqual(legacy)

    store.getState().setTaskList("work-child", taskList("work-child", "completed", 1))
    store.getState().setTaskList("work-child", legacy)
    expect(store.getState().taskLists["work-child"].items[0].status).toBe("completed")

    store.getState().clearTaskList("work-child")
    store.getState().setTaskList("work-child", legacy)
    expect(store.getState().taskLists["work-child"]).toEqual(legacy)
  })

  it("replaces provisional tool progress with a newer committed Work plan", () => {
    const store = createStore<TaskListSlice>()(createTaskListSlice)
    store.getState().setTaskList("work-child", taskList("work-child", "in_progress", 2))
    store.getState().updateTaskListDelta("work-child", {
      session_id: "work-child", item_id: "read", status: "blocked", tool_calls_count: 15, version: 17,
    })
    const committed = taskList("work-child", "completed", 3)

    store.getState().setTaskList("work-child", committed)

    expect(store.getState().taskLists["work-child"]).toEqual(committed)
    expect(store.getState().getTaskListVersion("work-child")).toBe(3)
  })

  it("recovers a missed committed Work plan by reading a fresh snapshot", async () => {
    const store = createStore<TaskListSlice>()(createTaskListSlice)
    store.getState().setTaskList("work-child", taskList("work-child", "in_progress", 2))
    store.getState().updateTaskListDelta("work-child", {
      session_id: "work-child", item_id: "read", status: "blocked", tool_calls_count: 15, version: 17,
    })
    const committed = taskList("work-child", "completed", 3)
    api.get.mockResolvedValue(committed)

    await store.getState().loadTaskList("work-child")

    expect(store.getState().taskLists["work-child"]).toEqual(committed)
    expect(store.getState().getTaskListVersion("work-child")).toBe(3)
  })

  it("recovers an already missed Work commit while provisional progress continues", async () => {
    const store = createStore<TaskListSlice>()(createTaskListSlice)
    store.getState().setTaskList("work-child", taskList("work-child", "in_progress", 2))
    store.getState().updateTaskListDelta("work-child", {
      session_id: "work-child", item_id: "read", status: "blocked", tool_calls_count: 15, version: 17,
    })
    let respond!: (value: TaskList) => void
    api.get.mockReturnValue(new Promise<TaskList>((resolve) => { respond = resolve }))

    const reload = store.getState().loadTaskList("work-child")
    store.getState().updateTaskListDelta("work-child", {
      session_id: "work-child", item_id: "read", status: "in_progress", tool_calls_count: 16, version: 18,
    })
    const committed = taskList("work-child", "completed", 3)
    respond(committed)
    await reload

    expect(store.getState().taskLists["work-child"]).toEqual(committed)
    expect(store.getState().getTaskListVersion("work-child")).toBe(3)
  })

  it("recovers a missed plan even when the first live progress arrives during the read", async () => {
    const store = createStore<TaskListSlice>()(createTaskListSlice)
    store.getState().setTaskList("work-child", taskList("work-child", "pending", 2))
    const committed = taskList("work-child", "completed", 3)
    committed.items.push({
      ...committed.items[0], id: "report", description: "Record evidence", status: "pending",
    })
    let respond!: (value: TaskList) => void
    api.get.mockReturnValueOnce(new Promise<TaskList>((resolve) => { respond = resolve }))
      .mockResolvedValueOnce(committed)

    const reload = store.getState().loadTaskList("work-child")
    store.getState().updateTaskListDelta("work-child", {
      session_id: "work-child", item_id: "read", status: "in_progress", tool_calls_count: 2, version: 4,
    })
    respond(committed)
    await reload

    expect(store.getState().taskLists["work-child"]).toEqual(committed)
    expect(store.getState().getTaskListVersion("work-child")).toBe(3)
    expect(api.get).toHaveBeenCalledTimes(2)
  })

  it("keeps live progress when the follow-up read is also overtaken", async () => {
    const store = createStore<TaskListSlice>()(createTaskListSlice)
    store.getState().setTaskList("work-child", taskList("work-child", "pending", 2))
    let respond!: (value: TaskList) => void
    let respondAgain!: (value: TaskList) => void
    let recheckStarted!: () => void
    const recheck = new Promise<void>((resolve) => { recheckStarted = resolve })
    api.get.mockReturnValueOnce(new Promise<TaskList>((resolve) => { respond = resolve }))
      .mockImplementationOnce(() => {
        recheckStarted()
        return new Promise<TaskList>((resolve) => { respondAgain = resolve })
      })
    const progress = (version: number, status: TaskItemStatus) => {
      store.getState().updateTaskListDelta("work-child", {
        session_id: "work-child", item_id: "read", status, tool_calls_count: version, version,
      })
    }

    const reload = store.getState().loadTaskList("work-child")
    progress(4, "in_progress")
    respond(taskList("work-child", "pending", 3))
    await recheck
    expect(store.getState().taskLists["work-child"].items[0].status).toBe("in_progress")
    progress(6, "completed")
    respondAgain(taskList("work-child", "pending", 5))
    await reload

    expect(store.getState().taskLists["work-child"].items[0].status).toBe("completed")
    expect(store.getState().getTaskListVersion("work-child")).toBe(6)
    expect(api.get).toHaveBeenCalledTimes(2)
  })
})

describe("Task item projections", () => {
  const progress = {
    session_id: "root", item_id: "read", status: "blocked" as const, tool_calls_count: 2, version: 5,
    item: {
      id: "read", description: "Verify the source", status: "blocked" as const, depends_on: [], notes: "Awaiting access",
      evidence: [{ kind: "note", summary: "Called reviewer" }],
      blockers: [{ kind: "user_input", summary: "Need access", waiting_on: "reviewer" }],
    },
  }

  it("applies all details, retains them on legacy deltas and clears absent arrays on a new item", () => {
    const store = createStore<TaskListSlice>()(createTaskListSlice)
    const baseline = taskList("root", "pending", 3)
    const item = () => store.getState().taskLists.root.items[0]
    store.getState().setTaskList("root", baseline)
    store.getState().updateTaskListDelta("root", progress)
    expect(item()).toEqual({ ...progress.item, tool_calls_count: 2 })
    expect(baseline.items[0].status).toBe("pending")
    store.getState().updateTaskListDelta("root", {
      session_id: "root", item_id: "read", status: "blocked", tool_calls_count: 3, version: 6,
    })
    expect(item()).toEqual({ ...progress.item, tool_calls_count: 3 })
    store.getState().updateTaskListDelta("root", {
      ...progress, status: "completed", version: 7, item: { ...baseline.items[0], status: "completed", notes: "Done" },
    })
    expect(item().notes).toBe("Done")
    expect(item().blockers).toBeUndefined()
    expect(item().evidence).toBeUndefined()
  })

  it("replays rich progress after a missing plan and rejects mismatches before buffering", async () => {
    const store = createStore<TaskListSlice>()(createTaskListSlice)
    api.get.mockReset().mockResolvedValueOnce(taskList("root", "pending", 4))
    store.getState().updateTaskListDelta("root", { ...progress, version: 99, item: { ...progress.item, id: "other" } })
    expect(api.get).not.toHaveBeenCalled()
    store.getState().updateTaskListDelta("root", progress)
    await vi.waitFor(() => expect(store.getState().getTaskListVersion("root")).toBe(5))
    expect(store.getState().taskLists.root.items[0]).toEqual({ ...progress.item, tool_calls_count: 2 })
  })
})
