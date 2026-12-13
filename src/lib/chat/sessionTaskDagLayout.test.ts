import { describe, expect, it } from "vitest"
import type { TaskItem } from "@services/chat/AgentService"
import { layoutSessionTaskDag, relatedTasks, taskArrowLength, taskNodeWidth } from "./sessionTaskDagLayout"

function task(id: string, depends_on: string[] = []): TaskItem {
  return { id, description: id, status: "pending", depends_on, notes: "" }
}

describe("session task DAG layout", () => {
  it("uses the same card width for fitting and connecting narrow branches", () => {
    const tasks = [task("root"), task("a", ["root"]), task("b", ["root"]), task("c", ["root"])]
    const graph = layoutSessionTaskDag(tasks, 448)!
    expect(graph.width).toBeLessThanOrEqual(448)
    expect(graph.nodeWidth).toBe(132)
    for (const edge of graph.edges) {
      const endX = Number(edge.path.split(" ").at(-2))
      expect(endX).toBe(graph.positions.get(edge.to)!.x + graph.nodeWidth / 2)
    }
    expect(layoutSessionTaskDag(tasks, 240)!.nodeWidth).toBeGreaterThanOrEqual(124)
  })

  it("follows parent, steps and dependencies in both directions without drawing shortcuts", () => {
    const current = { ...task("current", ["before", "unknown"]), parent_id: "parent" }
    const tasks = [task("parent"), task("start"), task("before", ["start"]), current,
      { ...task("step"), parent_id: "current" }, task("next", ["current"]), task("last", ["next"])]
    const visible = relatedTasks(tasks, current)
    expect(visible.map(item => item.id)).toEqual(["parent", "before", "current", "step", "next"])
    expect(layoutSessionTaskDag(visible)!.edges).toHaveLength(4)
    expect(relatedTasks([current], current)).toEqual([current])
  })

  it("places parallel branches below the prerequisite and above their join", () => {
    const layout = layoutSessionTaskDag([
      task("report", ["bamboo", "lotus"]), task("lotus", ["prepare"]), task("prepare"), task("bamboo", ["prepare"]),
    ])!
    const prepare = layout.positions.get("prepare")!
    const bamboo = layout.positions.get("bamboo")!
    const lotus = layout.positions.get("lotus")!
    const report = layout.positions.get("report")!
    expect(prepare.y).toBeLessThan(bamboo.y)
    expect(bamboo.y).toBe(lotus.y)
    expect(bamboo.x).not.toBe(lotus.x)
    expect(lotus.y).toBeLessThan(report.y)
    expect(layout.edges).toHaveLength(4)
  })

  it("separates ordered fork and join ports even when dependencies arrive out of order", () => {
    const layout = layoutSessionTaskDag([
      task("root"), task("left", ["root"]), task("middle", ["root"]), task("right", ["root"]),
      task("join", ["right", "middle", "left"]),
    ])!
    const branches = ["left", "middle", "right"]
    const ports = (id: "root" | "join") => branches.map((branch) => {
      const edge = layout.edges.find(({ from, to }) => id === "root" ? to === branch : from === branch)!
      const coordinates = edge.path.match(/[\d.]+/g)!.map(Number)
      return id === "root" ? coordinates[0]! : coordinates.at(-2)!
    })
    for (const id of ["root", "join"] as const) {
      const xs = ports(id)
      const left = layout.positions.get(id)!.x
      expect(xs[0]).toBeGreaterThan(left)
      expect(xs[0]).toBeLessThan(xs[1]!)
      expect(xs[1]).toBeLessThan(xs[2]!)
      expect(xs[2]).toBeLessThan(left + taskNodeWidth)
    }
  })

  it("keeps long routes in separate lanes and separate channels between rows", () => {
    const layout = layoutSessionTaskDag([
      task("start"), task("middle", ["start"]), task("a", ["start", "middle"]), task("b", ["middle", "start"]),
    ])!
    const routes = layout.edges.filter(edge => edge.from === "start" && edge.to !== "middle")
      .map(edge => edge.path.match(/[\d.]+/g)!.map(Number))
    expect(routes).toHaveLength(2)
    const [a, b] = routes
    // Source port, departure height and outside lane increase together.
    for (const index of [0, 2, 8]) expect(a![index]).toBeLessThan(b![index]!)
    expect(a![12]).toBeGreaterThan(b![12]!)
    expect(b![8]).toBeLessThan(layout.positions.get("middle")!.x)
  })

  it.each([320, 448, 1280])("joins wide curves and outside routes to the arrow base at %ipx", (width) => {
    const forks = ["a", "b", "c", "d", "e"]
    const graph = layoutSessionTaskDag([
      task("start"), ...forks.map(id => task(id, ["start"])), task("join", ["start", ...forks]),
    ], width)!
    expect(graph.edges).toHaveLength(11)
    for (const edge of graph.edges) {
      const [x, y, baseX, baseY] = edge.path.match(/[\d.]+/g)!.slice(-4).map(Number)
      expect(x).toBe(baseX)
      expect(baseY! - y!).toBeGreaterThanOrEqual(6)
      expect(baseY! + taskArrowLength).toBe(graph.positions.get(edge.to)!.y - 2)
    }
  })

  it("draws one edge per known dependency and keeps a step with a missing predecessor", () => {
    const layout = layoutSessionTaskDag([task("read"), task("report", ["read", "read", "outside"])])!
    expect(layout.edges).toMatchObject([{ from: "read", to: "report" }])
    expect(layout.positions.has("report")).toBe(true)
  })

  it("routes a dependency that skips rows beside the intermediate node", () => {
    const layout = layoutSessionTaskDag([task("start"), task("read", ["start"]), task("report", ["start", "read"])])!
    const direct = layout.edges.find(({ from, to }) => from === "start" && to === "report")!
    const lane = direct.path.match(/ H [\d.]+ Q (\d+) /)
    expect(lane).not.toBeNull()
    expect(Number(lane![1])).toBeLessThan(layout.positions.get("read")!.x)
  })

  it("places parent-only steps below their parent without duplicating prerequisite arrows", () => {
    const layout = layoutSessionTaskDag([
      task("review"), { ...task("check"), parent_id: "review" },
      { ...task("report", ["review"]), parent_id: "review" },
      task("independent"), { ...task("missing-parent"), parent_id: "outside" },
    ])!
    expect(layout.edges).toMatchObject([
      { from: "review", to: "report", kind: "dependency" },
      { from: "review", to: "check", kind: "step" },
    ])
    expect(layout.positions.get("check")!.y).toBeGreaterThan(layout.positions.get("review")!.y)
    expect(layout.positions.get("check")!.y).toBe(layout.positions.get("report")!.y)
  })

  it("keeps drawing prerequisite arrows when parent grouping points back across rows", () => {
    const layout = layoutSessionTaskDag([
      { ...task("draft"), parent_id: "report" },
      task("review", ["draft"]), task("report", ["review"]),
    ])!
    expect(layout.edges).toMatchObject([
      { from: "draft", to: "review", kind: "dependency" },
      { from: "review", to: "report", kind: "dependency" },
      { from: "report", to: "draft", kind: "step" },
    ])
    expect(layout.positions.get("draft")!.y).toBeLessThan(layout.positions.get("report")!.y)
  })

  it("leaves cyclic dependencies for the task-list fallback", () => {
    expect(layoutSessionTaskDag([task("read", ["report"]), task("report", ["read"])])).toBeNull()
  })
})
