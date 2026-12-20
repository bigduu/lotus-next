import { render } from "@solidjs/web"
import { createEffect, createSignal, flush } from "solid-js"
import { afterEach, expect, it, vi } from "vitest"
import { actorSnapshotFixture } from "@/test/fixtures/actorSnapshot"
import { actorSnapshotTree } from "@services/chat/actorSnapshot"
import type { ChildActivity } from "@services/chat/childActivity"
import { subscribeChildActivity } from "@services/chat/v2Stream"
import { ChildActivityStrip } from "./ChildActivity"
import { createChildActivity } from "./createChildActivity"

vi.mock("@services/chat/v2Stream", () => ({
  subscribeChildActivity: vi.fn(() => ({ close: vi.fn() })),
  onReconnected: vi.fn(() => vi.fn()),
}))

let dispose: (() => void) | undefined
afterEach(() => {
  dispose?.()
  document.body.replaceChildren()
  vi.useRealTimers()
  vi.clearAllMocks()
})

const activity = (index: number): ChildActivity => ({
  calls: [{ id: String(index), label: "Read", status: "running", duration_ms: null }], truncated: false,
})
const events = vi.mocked(subscribeChildActivity)

it("publishes at most every 250 ms and drops queued changes across gaps and activation switches", () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] })
  const source = actorSnapshotFixture("root", 1).nodes[1]
  const [node, setNode] = createSignal(source)
  const rendered: string[] = []
  function Probe() {
    const projection = createChildActivity(node)
    createEffect(projection.value, value => { if (value) rendered.push(value.calls[0].id) })
    return null
  }
  dispose = render(() => <Probe />, document.body)
  flush()
  const emit = events.mock.calls[0][2]
  for (let i = 0; i < 1000; i++) {
    emit(activity(i))
    flush()
    vi.advanceTimersByTime(1)
    flush()
  }
  expect(rendered).toEqual(["0", "249", "499", "749", "999"])
  emit(activity(999))
  vi.advanceTimersByTime(250)
  flush()
  expect(rendered).toHaveLength(5)
  emit(activity(1000))
  flush()
  emit(activity(1001))
  emit(null)
  flush()
  vi.advanceTimersByTime(500)
  flush()
  expect(rendered.at(-1)).toBe("1000")
  emit(activity(1002))
  flush()
  emit(activity(1003))
  setNode({ ...source, activation: { ...source.activation!, attempt: 2 } })
  flush()
  expect(events.mock.results[0].value.close).toHaveBeenCalledOnce()
  emit(activity(1004))
  events.mock.calls[1][2](activity(2000))
  flush()
  vi.advanceTimersByTime(500)
  flush()
  expect(rendered.slice(5)).toEqual(["1000", "1002", "2000"])
})

it("mounts no tool rows while collapsed and immediately stops showing live status on terminal snapshots", () => {
  vi.useFakeTimers()
  const snapshot = actorSnapshotFixture("root", 1)
  const node = snapshot.nodes[1]
  const original = actorSnapshotTree(snapshot).byId[node.actor_id]
  const [child, update] = createSignal(original)
  dispose = render(() => <ChildActivityStrip node={node} child={child()} streaming={false}
    expandedChildren={new Set()} unconfirmed={false} />, document.body)
  flush()
  const emit = events.mock.calls[0][2]
  const heading = document.querySelector("[data-child-summary]")!
  const rows = () => document.querySelectorAll("[data-child-tool]")
  const toggle = document.querySelector("button")!
  for (let i = 0; i < 100; i++) {
    emit(activity(i))
    flush()
    expect(rows()).toHaveLength(0)
  }
  toggle.click()
  flush()
  expect(rows()).toHaveLength(1)
  const active = heading.textContent
  update({ ...original, lifecycle: "cancelled" })
  flush()
  expect(heading.textContent).not.toEqual(active)
  expect(rows()[0].getAttribute("data-child-tool")).toBe("unconfirmed")
  expect(toggle.getAttribute("aria-expanded")).toBe("true")
  toggle.click()
  flush()
  expect(rows()).toHaveLength(0)
})
