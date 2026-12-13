import { render, type JSX } from "@solidjs/web"
import { createSignal, flush } from "solid-js"
import { afterEach, describe, expect, it, vi } from "vitest"

import { applyActorTopologySnapshot, emptyActorTopology, type ActorTopologyRow, type ActorTopologyState } from "@/services/chat/actorTopology"
import { actorSnapshotFixture, actorSnapshotV2Fixture } from "@/test/fixtures/actorSnapshot"
import { actorSnapshotTree, parseActorSnapshot } from "@/services/chat/actorSnapshot"
import { ActorTree, type ActorTreeProps } from "./ActorTree"

vi.mock("@lucide/solid", () => {
  const Icon = (props: Pick<JSX.IntrinsicElements["svg"], "class" | "aria-hidden">) =>
    <svg class={props.class} aria-hidden={props["aria-hidden"]} />
  return { ChevronDown: Icon, ChevronRight: Icon, CircleAlert: Icon, CircleCheck: Icon, CircleDot: Icon,
    CircleMinus: Icon, CircleOff: Icon, CirclePause: Icon, CircleSlash: Icon, CircleX: Icon, Clock3: Icon,
    LoaderCircle: Icon, RefreshCw: Icon }
})

const views: (() => void)[] = []
afterEach(() => { for (const dispose of views.splice(0)) dispose() })

function update(action: () => void) {
  action()
  flush()
}

function row(actorId: string, parentActorId: string | null, overrides: Partial<ActorTopologyRow> = {}): ActorTopologyRow {
  return {
    actorId,
    rootActorId: "root",
    parentActorId,
    title: actorId,
    role: null,
    lifecycle: "running",
    placement: "local",
    health: "healthy",
    queuedCount: 0,
    waitingForCount: 0,
    pendingRequestCount: 0,
    activationAttempt: 1,
    sequence: 1,
    ...overrides,
  }
}

function snapshot(actors: ActorTopologyRow[], revision = 1, previous = emptyActorTopology("root")): ActorTopologyState {
  return applyActorTopologySnapshot(previous, { rootActorId: "root", revision, actors })
}

function renderTree(props: Partial<ActorTreeProps> = {}) {
  const container = document.createElement("div")
  document.body.appendChild(container)
  const initial: ActorTreeProps = {
    topology: snapshot([row("root", null)]),
    selectedActorId: null,
    onSelectActor: vi.fn(),
    ...props,
  }
  const [current, setCurrent] = createSignal(initial)
  const dispose = render(() => <ActorTree {...current()} />, container)
  views.push(() => { dispose(); container.remove() })
  flush()
  const rerender = (next: Partial<ActorTreeProps>) => update(() => setCurrent({ ...initial, ...next }))
  return { container, rerender, props: initial }
}

function treeItem(container: HTMLElement, actorId: string): HTMLElement | null {
  return [...container.querySelectorAll<HTMLElement>('[role="treeitem"]')]
    .find((item) => item.dataset.actorId === actorId) ?? null
}

function key(container: HTMLElement, value: string) {
  const tree = container.querySelector<HTMLElement>('[role="tree"]')!
  update(() => tree.dispatchEvent(new KeyboardEvent("keydown", { key: value, bubbles: true })))
}

describe("ActorTree", () => {
  const actorOrder = (container: HTMLElement) => [...container.querySelectorAll<HTMLElement>('[role="treeitem"]')]
    .map((item) => item.dataset.actorId)

  it("places running siblings first without changing either group's relative order or the source tree", () => {
    const topology = snapshot([
      row("root", null),
      row("failed", "root", { lifecycle: "failed" }),
      row("running-b", "root"),
      row("completed", "root", { lifecycle: "completed" }),
      row("running-a", "root"),
      row("queued", "root", { lifecycle: "queued" }),
    ])
    const originalOrder = [...topology.childrenById.root]
    const { container } = renderTree({ topology })

    expect(actorOrder(container)).toEqual(["root", "running-b", "running-a", "failed", "completed", "queued"])
    expect(treeItem(container, "running-b")?.getAttribute("aria-posinset")).toBe("1")
    expect(treeItem(container, "failed")?.getAttribute("aria-posinset")).toBe("3")
    expect(treeItem(container, "failed")?.getAttribute("aria-setsize")).toBe("5")
    expect(topology.childrenById.root).toEqual(originalOrder)
  })

  it("preserves running-first display order across refreshes and appends newly running siblings after existing ones", () => {
    const actors = [
      row("root", null),
      row("a", "root", { lifecycle: "completed" }),
      row("b", "root"),
      row("c", "root", { lifecycle: "queued" }),
      row("d", "root"),
    ]
    const onSelectActor = vi.fn()
    const { container, rerender } = renderTree({ topology: snapshot(actors), selectedActorId: "b", onSelectActor })
    const tree = container.querySelector<HTMLElement>('[role="tree"]')!
    expect(actorOrder(container)).toEqual(["root", "b", "d", "a", "c"])

    const started = actors.map((actor) => actor.actorId === "a" ? { ...actor, lifecycle: "running" as const, activationAttempt: 2 } : actor)
    rerender({ topology: snapshot(started, 2), selectedActorId: "b", onSelectActor })
    expect(actorOrder(container)).toEqual(["root", "b", "d", "a", "c"])

    // Snapshot wire order and metadata updates must not reshuffle running rows.
    rerender({ topology: snapshot([...started].reverse().map((actor) => ({ ...actor, title: `${actor.actorId} refreshed` })), 3), selectedActorId: "b", onSelectActor })
    expect(actorOrder(container)).toEqual(["root", "b", "d", "a", "c"])

    rerender({ topology: snapshot(started.map((actor) => actor.actorId === "b" ? { ...actor, lifecycle: "completed" as const } : actor), 4), selectedActorId: "b", onSelectActor })
    expect(actorOrder(container)).toEqual(["root", "d", "a", "b", "c"])
    expect(treeItem(container, "b")?.getAttribute("aria-selected")).toBe("true")
    expect(tree.getAttribute("aria-activedescendant")).toBe(treeItem(container, "b")?.id)
    expect(onSelectActor).not.toHaveBeenCalled()

    key(container, "Home")
    key(container, "ArrowDown")
    key(container, "Enter")
    expect(onSelectActor).toHaveBeenLastCalledWith("d")
  })

  it("prioritizes branches displaying a running descendant while retaining hierarchy and collapsed ordering", () => {
    const topology = snapshot([
      row("root", null, { lifecycle: "cold" }),
      row("done", "root", { lifecycle: "completed" }),
      row("branch", "root", { lifecycle: "cold" }),
      row("nested-done", "branch", { lifecycle: "completed" }),
      row("nested-running", "branch"),
      row("failed", "root", { lifecycle: "failed" }),
      row("running-under-failed", "failed"),
    ])
    const { container } = renderTree({ topology })
    expect(actorOrder(container)).toEqual(["root", "branch", "done", "failed"])

    update(() => treeItem(container, "branch")?.querySelector<HTMLElement>("[data-actor-toggle]")?.click())
    expect(actorOrder(container)).toEqual(["root", "branch", "nested-running", "nested-done", "done", "failed"])
    expect(treeItem(container, "nested-running")?.getAttribute("aria-level")).toBe("3")
    expect(treeItem(container, "nested-running")?.getAttribute("aria-posinset")).toBe("1")

    update(() => treeItem(container, "branch")?.querySelector<HTMLElement>("[data-actor-toggle]")?.click())
    update(() => treeItem(container, "branch")?.querySelector<HTMLElement>("[data-actor-toggle]")?.click())
    expect(actorOrder(container)).toEqual(["root", "branch", "nested-running", "nested-done", "done", "failed"])
  })

  it("leaves sibling order unchanged when none are running", () => {
    const topology = snapshot([
      row("root", null, { lifecycle: "cold" }),
      row("completed", "root", { lifecycle: "completed" }),
      row("failed", "root", { lifecycle: "failed" }),
      row("queued", "root", { lifecycle: "queued" }),
    ])
    const { container } = renderTree({ topology })
    expect(actorOrder(container)).toEqual(["root", "completed", "failed", "queued"])
  })

  it("explains missing execution placement without treating native tasks or session identity as Local", () => {
    const source = actorSnapshotV2Fixture()
    const { container, rerender } = renderTree({ topology: actorSnapshotTree(parseActorSnapshot(source, "root")) })
    const root = treeItem(container, "root")!
    const child = treeItem(container, "actor-0")!
    expect(root.textContent).toContain("运行位置未报告")
    expect(root.getAttribute("aria-description")).toContain("没有执行激活记录")
    expect(child.textContent).toContain("运行位置未报告")
    expect(child.getAttribute("aria-description")).toContain("已观察到原生任务活动")
    expect(child.querySelector("[data-actor-placement]")?.getAttribute("title")).toBe(child.getAttribute("aria-description"))
    expect(child.querySelector("[data-actor-placement]")?.textContent).not.toContain("本地")

    const reported = actorSnapshotFixture("root", 1)
    rerender({ topology: actorSnapshotTree(parseActorSnapshot(reported, "root")) })
    expect(treeItem(container, "actor-0")?.querySelector("[data-actor-placement]")?.textContent).toBe("远端")
    expect(treeItem(container, "actor-0")?.hasAttribute("aria-description")).toBe(false)
  })

  it("expands a depth-four hierarchy with tree keyboard semantics and retains controlled selection after a snapshot", () => {
    const actors = [row("root", null), row("a", "root"), row("b", "a"), row("c", "b")]
    const first = snapshot(actors)
    const onSelectActor = vi.fn()
    const { container, rerender } = renderTree({ topology: first, onSelectActor })
    const tree = container.querySelector<HTMLElement>('[role="tree"]')!
    expect(tree.getAttribute("aria-label")).toBe("代理会话结构")
    expect(treeItem(container, "a")?.getAttribute("aria-level")).toBe("2")
    expect(treeItem(container, "a")?.getAttribute("aria-expanded")).toBe("false")
    expect(treeItem(container, "b")).toBeNull()

    update(() => treeItem(container, "a")?.querySelector<HTMLElement>("[data-actor-toggle]")?.click())
    expect(treeItem(container, "b")?.getAttribute("aria-level")).toBe("3")
    update(() => treeItem(container, "b")?.querySelector<HTMLElement>("[data-actor-toggle]")?.click())
    rerender({ topology: first, selectedActorId: "c" })
    expect(treeItem(container, "c")?.getAttribute("aria-level")).toBe("4")
    expect(treeItem(container, "c")?.getAttribute("aria-selected")).toBe("true")
    expect(onSelectActor).not.toHaveBeenCalled()

    const second = snapshot(actors.map((actor) => ({ ...actor, sequence: 2 })), 2, first)
    rerender({ topology: second, selectedActorId: "c" })
    expect(treeItem(container, "c")?.getAttribute("aria-selected")).toBe("true")
    expect(treeItem(container, "b")?.getAttribute("aria-expanded")).toBe("true")

    key(container, "Home")
    key(container, "ArrowDown")
    key(container, "ArrowRight")
    key(container, "ArrowDown")
    key(container, "ArrowDown")
    key(container, "Enter")
    expect(onSelectActor).toHaveBeenCalledWith("c")
    key(container, "ArrowLeft")
    expect(tree.getAttribute("aria-activedescendant")).toBe(treeItem(container, "b")?.id)
  })

  it("keeps a 129-child tree to a bounded mounted window and preserves sibling metadata", () => {
    const actors = [
      row("root", null),
      ...Array.from({ length: 129 }, (_, index) => row(`child-${index}`, "root")),
    ]
    const topology = snapshot(actors)
    const { container } = renderTree({ topology })
    const virtual = container.querySelector<HTMLElement>("[data-actor-tree-virtual]")!
    const mounted = virtual.querySelectorAll('[role="treeitem"]')
    expect(mounted.length).toBeGreaterThan(0)
    expect(mounted.length).toBeLessThan(30)
    expect(Number.parseFloat(virtual.style.height)).toBe(130 * 54)
    expect(treeItem(container, "child-0")?.getAttribute("aria-posinset")).toBe("1")
    expect(treeItem(container, "child-0")?.getAttribute("aria-setsize")).toBe("129")
    expect(virtual.textContent).not.toContain("child-128")
  })

  it("reveals a newly selected descendant without loading its history", () => {
    const topology = snapshot([row("root", null), row("a", "root"), row("b", "a")])
    const onSelectActor = vi.fn()
    const { container, rerender } = renderTree({ topology, onSelectActor })
    expect(treeItem(container, "b")).toBeNull()

    rerender({ selectedActorId: "b" })
    expect(treeItem(container, "a")?.getAttribute("aria-expanded")).toBe("true")
    expect(treeItem(container, "b")?.getAttribute("aria-selected")).toBe("true")
    expect(onSelectActor).not.toHaveBeenCalled()
  })

  it("shows public lifecycle, placement, health, wait and unread states without transcript bodies", () => {
    const secret = "private transcript and tool body"
    const topology = snapshot([
      row("root", null, { title: "协调代理", role: "orchestrator", lifecycle: "running" }),
      { ...row("remote", "root", {
        title: "远端评审", role: "reviewer", lifecycle: "suspended", placement: "remote",
        health: "blocked_needs_input", queuedCount: 2, waitingForCount: 3, pendingRequestCount: 1,
      }), transcript: secret, toolBody: secret } as ActorTopologyRow,
      row("failed", "root", { lifecycle: "failed", placement: "container", health: "failed" }),
    ])
    const { container } = renderTree({ topology, unreadActorIds: new Set(["remote"]) })
    expect([...container.querySelectorAll<HTMLElement>('[role="treeitem"]')].map((item) => item.getAttribute("aria-label")))
      .toMatchInlineSnapshot(`
        [
          "协调代理，orchestrator，运行中，本机，正常",
          "远端评审，reviewer，已暂停，远端，等待输入，排队 2，等待 3，请求 1，有未读消息",
          "failed，代理，失败，容器，异常",
        ]
      `)
    expect(container.textContent).not.toContain(secret)
    expect(container.innerHTML).not.toContain(secret)
  })

  it("marks idle ancestors as running while a descendant runs, without overriding terminal states", () => {
    const status = (actorId: string): HTMLElement => {
      const found = treeItem(container, actorId)?.querySelector<HTMLElement>("[data-actor-status]")
      expect(found).not.toBeNull()
      return found as HTMLElement
    }
    const topology = snapshot([
      row("root", null, { lifecycle: "cold" }),
      row("child-a", "root", { lifecycle: "running" }),
      row("child-b", "root", { lifecycle: "completed" }),
    ])
    const { container, rerender } = renderTree({ topology })
    expect(status("root").dataset.actorStatus).toBe("cold")
    expect(status("root").dataset.inheritsRunning).toBe("true")
    expect(status("root").getAttribute("title")).toBe("运行中")
    expect(status("child-a").dataset.actorStatus).toBe("running")
    expect(status("child-a").querySelector(".activity-pulse")).not.toBeNull()
    expect(status("child-b").querySelector(".activity-pulse")).toBeNull()
    expect(status("child-a").dataset.inheritsRunning).toBeUndefined()
    expect(status("child-b").dataset.actorStatus).toBe("completed")
    expect(status("child-b").dataset.inheritsRunning).toBeUndefined()

    // A failed ancestor keeps its own terminal icon even with a running leaf.
    rerender({ topology: snapshot([
      row("root", null, { lifecycle: "cold" }),
      row("bad", "root", { lifecycle: "failed" }),
      row("leaf", "bad", { lifecycle: "running" }),
    ]) })
    expect(status("bad").dataset.actorStatus).toBe("failed")
    expect(status("bad").dataset.inheritsRunning).toBeUndefined()
    expect(status("root").dataset.inheritsRunning).toBe("true")

    // No running descendant: nothing is marked as running.
    rerender({ topology: snapshot([
      row("root", null, { lifecycle: "cold" }),
      row("done", "root", { lifecycle: "completed" }),
    ]) })
    expect(status("root").dataset.inheritsRunning).toBeUndefined()
  })

  it("shows empty, stale and retry states without requesting child history", () => {
    const onRetry = vi.fn()
    const onSelectActor = vi.fn()
    const { container, rerender } = renderTree({
      topology: emptyActorTopology("root"), error: "结构加载失败", onRetry, onSelectActor,
    })
    expect(container.textContent).toContain("正在载入代理结构")
    expect(container.querySelector('[role="alert"]')?.textContent).toContain("结构加载失败")
    update(() => container.querySelector<HTMLButtonElement>("button")?.click())
    expect(onRetry).toHaveBeenCalledTimes(1)
    expect(onSelectActor).not.toHaveBeenCalled()

    const ready = snapshot([row("root", null)])
    rerender({ topology: ready, error: null })
    expect(container.querySelector('[role="alert"]')).toBeNull()
    expect(container.querySelector('[role="tree"]')).not.toBeNull()
  })
})
