import { describe, expect, it } from "vitest"
import type { TaskItem } from "@services/chat/AgentService"
import { actorSnapshotFixture, actorSnapshotV2Fixture } from "@/test/fixtures/actorSnapshot"
import { agentProgress, taskProgress } from "./conversationProgress"

const task = (id: string, status: TaskItem["status"]): TaskItem =>
  ({ id, description: id, status, notes: "", depends_on: [] })

describe("conversation progress", () => {
  it("keeps a blocker alongside live work in a parallel plan and bounds the preview", () => {
    const items = Array.from({ length: 100 }, (_, i) => task(String(i), i < 90 ? "completed" : "in_progress"))
    const progress = taskProgress([...items, task("check", "blocked")])
    expect(progress).toMatchObject({ total: 101, completed: 90, rows: [
      { id: "90", status: "in_progress" }, { id: "check", status: "blocked" },
    ] })
    expect(taskProgress(items.slice(0, 90)).rows.map(row => row.id)).toEqual(["88", "89"])
  })

  it("counts only successful steps, including when reading legacy or unfamiliar statuses", () => {
    const saved = ["skipped", "failed", "pending", "completed", "other"]
      .map(status => ({ ...task(status, "pending"), status }) as TaskItem)
    expect(taskProgress(saved)).toMatchObject({ total: 5, completed: 1, rows: [
      { id: "failed", status: "error" }, { id: "skipped", status: "skipped" },
    ] })
    expect(taskProgress([saved[4]]).rows[0].status).toBe("unknown")
    expect(taskProgress([])).toEqual({ total: 0, completed: 0, rows: [] })
  })

  it("uses the current public subtree, including nested children, over count hints", () => {
    const snapshot = actorSnapshotFixture("root", 10)
    Object.assign(snapshot.nodes[2], { logical_state: "cold", activation: { status: "succeeded" } })
    Object.assign(snapshot.nodes[3], { logical_state: "cold", activation: { status: "cancelled" } })
    snapshot.nodes[10].logical_state = "failed"
    expect(agentProgress(snapshot, 1)).toMatchObject({ total: 10, completed: 1,
      rows: [{ id: "actor-0", status: "running" }, { id: "actor-9", status: "error" }] })
    expect(agentProgress(actorSnapshotFixture("root", 0), 10).total).toBe(0)
    expect(agentProgress(null, 10)).toEqual({ total: 10, completed: 0, rows: [] })
  })

  it("does not animate or count cancelled, idle or uncertain activations as done", () => {
    const snapshot = actorSnapshotFixture("root", 2)
    Object.assign(snapshot.nodes[1], { logical_state: "cold", activation: { status: "cancelled" } })
    snapshot.nodes[2].logical_state = "cold"
    expect(agentProgress(snapshot, 2)).toMatchObject({ completed: 0, rows: [{ status: "cancelled" }, { status: "idle" }] })
    for (const state of ["stopped", "stop_unconfirmed"] as const) {
      expect(agentProgress(actorSnapshotV2Fixture(state), 1)).toMatchObject({ completed: 0, rows: [{ status: "unknown" }] })
    }
  })
})
