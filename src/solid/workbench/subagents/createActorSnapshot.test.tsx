import { render, type JSX } from "@solidjs/web"
import { createSignal, flush, Match, Switch } from "solid-js"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { ApiError, NetworkRequestError, RequestTimeoutError } from "@services/api/errors"
import { changeLocale } from "@shared/i18n/runtime"
import { getActorSnapshot, InvalidActorSnapshotError, type ActorSubtreeSnapshot } from "@services/chat/actorSnapshot"
import { subscribeActor, subscribeActorTree } from "@services/chat/v2Stream"
import { ActorSnapshotPanel } from "../inspector/ActorSnapshotPanel"
import { actorSnapshotFixture, actorSnapshotV2Fixture } from "@/test/fixtures/actorSnapshot"
import { createActorSnapshot } from "./createActorSnapshot"

vi.mock("@services/chat/actorSnapshot", async (importOriginal) => ({
  ...await importOriginal<typeof import("@services/chat/actorSnapshot")>(), getActorSnapshot: vi.fn(),
}))
vi.mock("@services/chat/v2Stream", () => ({
  subscribeActor: vi.fn(() => ({ close: vi.fn() })),
  subscribeActorTree: vi.fn(() => ({ close: vi.fn() })),
}))
vi.mock("@lucide/solid", () => {
  const Icon = (props: Pick<JSX.IntrinsicElements["svg"], "class" | "aria-hidden">) =>
    <svg class={props.class} aria-hidden={props["aria-hidden"]} />
  return Object.fromEntries([
    "ChevronDown", "ChevronRight", "CircleAlert", "CircleCheck", "CircleDot", "CircleMinus",
    "CircleOff", "CirclePause", "CircleSlash", "CircleX", "Clock3", "LoaderCircle", "Network", "RefreshCw", "Search",
  ].map((name) => [name, Icon]))
})

type SnapshotInputs = { id: string | null; active: boolean; actorId: string | null; descendantCount: number | null }
type PanelInputs = Parameters<typeof ActorSnapshotPanel>[0]
type Fixture = { kind: "controller"; scope: SnapshotInputs } | { kind: "panel"; panel: PanelInputs } | null
let dispose: () => void
let host: HTMLDivElement
let snapshotView: ReturnType<typeof createActorSnapshot>
let setFixture: (value: Fixture) => void

function Controller(props: { inputs: SnapshotInputs }) {
  snapshotView = createActorSnapshot(() => props.inputs.id, () => props.inputs.active,
    () => props.inputs.actorId, () => props.inputs.descendantCount)
  return null
}

function flushUpdate(update: () => void) {
  update()
  flush()
}

async function settle(update: () => void | Promise<void>) {
  await update()
  for (let turn = 0; turn < 6; turn += 1) {
    await Promise.resolve()
    flush()
  }
}

function deferred() {
  let resolve!: (value: ActorSubtreeSnapshot) => void
  let reject!: (error: unknown) => void
  const promise = new Promise<ActorSubtreeSnapshot>((success, failure) => { resolve = success; reject = failure })
  return { promise, resolve, reject }
}
beforeEach(() => {
  vi.mocked(getActorSnapshot).mockReset().mockResolvedValue(actorSnapshotFixture())
  vi.mocked(subscribeActor).mockClear()
  vi.mocked(subscribeActorTree).mockClear()
  host = document.body.appendChild(document.createElement("div"))
  const [fixture, update] = createSignal<Fixture>(null)
  setFixture = update
  const controllerScope = () => {
    const active = fixture()
    return active?.kind === "controller" ? active.scope : null
  }
  const panelScope = () => {
    const active = fixture()
    return active?.kind === "panel" ? active.panel : null
  }
  dispose = render(() => (
    <Switch>
      <Match when={controllerScope()}>{(scope) => <Controller inputs={scope()} />}</Match>
      <Match when={panelScope()}>{(panel) => <ActorSnapshotPanel {...panel()} />}</Match>
    </Switch>
  ), host)
})
afterEach(() => { dispose(); host.remove(); vi.useRealTimers(); vi.restoreAllMocks() })

const useController = (id: string | null, active = true, actorId: string | null = null, descendantCount: number | null = null) =>
  setFixture({ kind: "controller", scope: { id, active, actorId, descendantCount } })

const mount = (id: string | null, active = true, actorId: string | null = null, descendantCount: number | null = null) =>
  settle(() => useController(id, active, actorId, descendantCount))

const usePanel = (rootId: string | null, selectedActorId: string | null, onSelectActor: PanelInputs["onSelectActor"]) =>
  setFixture({ kind: "panel", panel: { rootId, selectedActorId, onSelectActor, active: true, descendantCountHint: null } })

describe("public Actor interest", () => {
  it("only carries motion across uninterrupted live reads", async () => {
    await mount("root")
    expect(snapshotView.motionReady()).toBe(true)
    const poll = deferred()
    vi.mocked(getActorSnapshot).mockReturnValueOnce(poll.promise)
    flushUpdate(() => { void snapshotView.refresh() })
    expect(snapshotView.motionReady()).toBe(true)
    await settle(() => poll.reject(new NetworkRequestError()))
    expect(snapshotView.state().snapshot).toBeTruthy()
    expect(snapshotView.motionReady()).toBe(false)

    const retry = deferred()
    vi.mocked(getActorSnapshot).mockReturnValueOnce(retry.promise)
    flushUpdate(() => { void snapshotView.refresh() })
    expect(snapshotView.motionReady()).toBe(false)
    await settle(() => retry.resolve(actorSnapshotFixture()))
    expect(snapshotView.motionReady()).toBe(true)

    await mount("root", false)
    expect(snapshotView.motionReady()).toBe(false)
    const reopen = deferred()
    vi.mocked(getActorSnapshot).mockReturnValueOnce(reopen.promise)
    await mount("root")
    expect(snapshotView.state().snapshot).toBeTruthy()
    expect(snapshotView.motionReady()).toBe(false)
    await settle(() => reopen.resolve(actorSnapshotFixture()))
    expect(snapshotView.motionReady()).toBe(true)
  })

  it("authorizes a selected child from the exact Root snapshot and coalesces event refreshes", async () => {
    const pending = deferred()
    vi.mocked(getActorSnapshot).mockReturnValueOnce(pending.promise)
    await mount("root", true, "actor-0")
    expect(subscribeActor).not.toHaveBeenCalled()
    await settle(async () => pending.resolve(actorSnapshotFixture()))
    expect(subscribeActor).toHaveBeenCalledExactlyOnceWith("actor-0", expect.any(Object))
    const handlers = vi.mocked(subscribeActor).mock.calls[0][1]
    const event = { type: "actor_changed" as const, actor_id: "actor-0", root_actor_id: "root",
      parent_actor_id: "root", activation_id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
      attempt: 1, event_id: `ae1-${"a".repeat(64)}`, class: "lifecycle" as const }
    await settle(async () => {
      handlers.onEvent(event, 2)
      handlers.onEvent(event, 3)
      handlers.onControl({ type: "actor_snapshot_required", reason: "initial", cursor: 4 })
      await Promise.resolve()
    })
    expect(getActorSnapshot).toHaveBeenCalledTimes(2)
    expect(snapshotView.state().gapReason).toBeNull()
  })

  it("reads state added after the HTTP snapshot on initial, gap and reconnect controls", async () => {
    await mount("root", true, "actor-0")
    const handlers = vi.mocked(subscribeActor).mock.calls[0][1]
    const afterSubscribe = actorSnapshotFixture()
    afterSubscribe.nodes[1].revision.session_metadata_version = 8
    vi.mocked(getActorSnapshot).mockResolvedValueOnce(afterSubscribe)
    await settle(async () => {
      handlers.onControl({ type: "actor_snapshot_required", reason: "initial", cursor: 5 })
      await Promise.resolve()
    })
    expect(snapshotView.state().snapshot?.nodes[1].revision.session_metadata_version).toBe(8)
    expect(snapshotView.state().gapReason).toBeNull()

    const afterGap = actorSnapshotFixture()
    afterGap.nodes[1].revision.session_metadata_version = 9
    vi.mocked(getActorSnapshot).mockResolvedValueOnce(afterGap)
    await settle(async () => {
      handlers.onControl({ type: "actor_snapshot_required", reason: "gap", cursor: 1 })
      await Promise.resolve()
    })
    expect(getActorSnapshot).toHaveBeenCalledTimes(3)
    expect(snapshotView.state().snapshot?.nodes[1].revision.session_metadata_version).toBe(9)
    expect(snapshotView.state().snapshot?.stream_cursor).toBeNull()
    expect(snapshotView.state().gapReason).toBe("transport_gap")

    const afterReconnect = actorSnapshotFixture()
    afterReconnect.nodes[1].revision.session_metadata_version = 10
    vi.mocked(getActorSnapshot).mockResolvedValueOnce(afterReconnect)
    await settle(async () => { handlers.onGap(); await Promise.resolve() })
    expect(getActorSnapshot).toHaveBeenCalledTimes(4)
    expect(snapshotView.state().snapshot?.nodes[1].revision.session_metadata_version).toBe(10)
    expect(snapshotView.state().gapReason).toBe("transport_gap")
  })

  it("keeps the new Actor's cached initial refresh when the old Actor already queued one", async () => {
    await mount("root", true, "actor-0")
    const oldHandlers = vi.mocked(subscribeActor).mock.calls[0][1]
    vi.mocked(subscribeActor).mockImplementationOnce((actorId, handlers) => {
      expect(actorId).toBe("actor-1")
      handlers.onControl({ type: "actor_snapshot_required", reason: "initial", cursor: 9 })
      return { close: vi.fn() }
    })
    const event = { type: "actor_changed" as const, actor_id: "actor-0", root_actor_id: "root",
      parent_actor_id: "root", activation_id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
      attempt: 1, event_id: `ae1-${"a".repeat(64)}`, class: "lifecycle" as const }
    flushUpdate(() => {
      oldHandlers.onEvent(event, 2)
      useController("root", true, "actor-1")
    })
    expect(subscribeActor).toHaveBeenCalledTimes(2)
    await settle(async () => { await Promise.resolve() })
    expect(getActorSnapshot).toHaveBeenCalledTimes(2)
  })

  it("runs a trailing read when an event arrives during an initial-control refresh", async () => {
    const first = deferred(); const second = deferred(); const third = deferred()
    vi.mocked(getActorSnapshot).mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise).mockReturnValueOnce(third.promise)
    await mount("root", true, "actor-0")
    await settle(async () => first.resolve(actorSnapshotFixture()))
    const handlers = vi.mocked(subscribeActor).mock.calls[0][1]
    await settle(async () => {
      handlers.onControl({ type: "actor_snapshot_required", reason: "initial", cursor: 1 })
      await Promise.resolve()
    })
    expect(getActorSnapshot).toHaveBeenCalledTimes(2)
    handlers.onEvent({ type: "actor_changed", actor_id: "actor-0", root_actor_id: "root",
      parent_actor_id: "root", activation_id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
      attempt: 1, event_id: `ae1-${"b".repeat(64)}`, class: "lifecycle" }, 2)
    await settle(async () => { await Promise.resolve() })
    expect(getActorSnapshot).toHaveBeenCalledTimes(2)
    await settle(async () => second.resolve(actorSnapshotFixture()))
    expect(getActorSnapshot).toHaveBeenCalledTimes(3)
    const current = actorSnapshotFixture()
    current.nodes[1].revision.session_metadata_version = 8
    await settle(async () => third.resolve(current))
    expect(snapshotView.state().snapshot?.nodes[1].revision.session_metadata_version).toBe(8)
  })

  it("retains typed transport and activation gaps after a new snapshot with no replay cursor", async () => {
    await mount("root", true, "actor-0")
    const handlers = vi.mocked(subscribeActor).mock.calls[0][1]
    await settle(async () => { handlers.onGap(); await Promise.resolve() })
    expect(snapshotView.state().gapReason).toBe("transport_gap")
    expect(snapshotView.state().snapshot?.stream_cursor).toBeNull()
    const event = { type: "actor_changed" as const, actor_id: "actor-0", root_actor_id: "root",
      parent_actor_id: "root", activation_id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
      attempt: 2, event_id: `ae1-${"b".repeat(64)}`, class: "lifecycle" as const }
    await settle(async () => { handlers.onEvent(event, 5); await Promise.resolve() })
    expect(snapshotView.state().gapReason).toBe("activation_mismatch")
    expect(snapshotView.state().snapshot?.stream_cursor).toBeNull()
  })

  it("keeps an unresolved gap attributed to its originating Actor across selection and snapshot refresh", async () => {
    await mount("root", true, "actor-0")
    const handlers = vi.mocked(subscribeActor).mock.calls[0][1]
    const pending = deferred()
    vi.mocked(getActorSnapshot).mockReturnValueOnce(pending.promise)
    await settle(async () => { handlers.onGap(); await Promise.resolve() })
    expect(snapshotView.state().gapReason).toBe("transport_gap")
    expect(snapshotView.state().gapActorId).toBe("actor-0")

    await mount("root", true, "actor-1")
    expect(snapshotView.state().loading).toBe(true)
    expect(snapshotView.statusReady()).toBe(false)
    expect(snapshotView.state().gapActorId).toBe("actor-0")
    expect(subscribeActor).toHaveBeenLastCalledWith("actor-1", expect.any(Object))
    const coveredTree = actorSnapshotFixture("root", 128, `at1-${"a".repeat(64)}-8`)
    await settle(async () => pending.resolve(coveredTree))
    expect(snapshotView.statusReady()).toBe(true)
    expect(snapshotView.motionReady()).toBe(false)
    expect(snapshotView.state().loading).toBe(false)
    expect(snapshotView.state().gapReason).toBe("transport_gap")
    expect(snapshotView.state().gapActorId).toBe("actor-0")

    await mount("root", true, "actor-0")
    expect(snapshotView.state().gapActorId).toBe("actor-0")
    vi.mocked(getActorSnapshot).mockResolvedValueOnce(actorSnapshotFixture("other"))
    await mount("other", true, "actor-0")
    expect(snapshotView.state().gapReason).toBeNull()
    expect(snapshotView.state().gapActorId).toBeNull()
  })

  it("fences late Actor callbacks so they cannot replace the new selection's gap observation", async () => {
    await mount("root", true, "actor-0")
    const oldHandlers = vi.mocked(subscribeActor).mock.calls[0][1]
    await settle(async () => { oldHandlers.onGap(); await Promise.resolve() })
    await mount("root", true, "actor-1")
    const handlers = vi.mocked(subscribeActor).mock.calls[1][1]
    const event = { type: "actor_changed" as const, actor_id: "spoofed-actor", root_actor_id: "other",
      parent_actor_id: "root", activation_id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
      attempt: 1, event_id: `ae1-${"a".repeat(64)}`, class: "lifecycle" as const }
    await settle(async () => { handlers.onEvent(event, 2); await Promise.resolve() })
    expect(snapshotView.state().gapReason).toBe("scope_mismatch")
    expect(snapshotView.state().gapActorId).toBe("actor-1")
    const requests = vi.mocked(getActorSnapshot).mock.calls.length
    await settle(async () => {
      oldHandlers.onGap()
      oldHandlers.onControl({ type: "actor_snapshot_required", reason: "gap", cursor: 3 })
      oldHandlers.onEvent({ ...event, actor_id: "actor-0" }, 4)
      await Promise.resolve()
    })
    expect(snapshotView.state().gapReason).toBe("scope_mismatch")
    expect(snapshotView.state().gapActorId).toBe("actor-1")
    expect(getActorSnapshot).toHaveBeenCalledTimes(requests)
  })

  it("restores the Actor origin after a Root snapshot regression warning is resolved", async () => {
    const current = actorSnapshotFixture()
    current.nodes[1].revision.session_metadata_version = 8
    vi.mocked(getActorSnapshot).mockResolvedValue(current)
    await mount("root", true, "actor-0")
    const handlers = vi.mocked(subscribeActor).mock.calls[0][1]
    await settle(async () => { handlers.onGap(); await Promise.resolve() })
    expect(snapshotView.state().gapActorId).toBe("actor-0")
    vi.mocked(getActorSnapshot).mockResolvedValueOnce(actorSnapshotFixture())
    await settle(async () => snapshotView.refresh())
    expect(snapshotView.state().gapReason).toBe("snapshot_regression")
    expect(snapshotView.state().gapActorId).toBeNull()
    await mount("root", true, "actor-1")
    await settle(async () => snapshotView.refresh())
    expect(snapshotView.state().gapReason).toBe("transport_gap")
    expect(snapshotView.state().gapActorId).toBe("actor-0")
  })

  it("ignores an old activation frame after a newer authorized snapshot", async () => {
    const current = actorSnapshotFixture()
    current.nodes[1].activation = {
      activation_id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", attempt: 2, status: "running",
    }
    vi.mocked(getActorSnapshot).mockResolvedValueOnce(current)
    await mount("root", true, "actor-0")
    const handlers = vi.mocked(subscribeActor).mock.calls[0][1]
    await settle(async () => {
      handlers.onEvent({
        type: "actor_changed", actor_id: "actor-0", root_actor_id: "root", parent_actor_id: "root",
        activation_id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", attempt: 1,
        event_id: `ae1-${"a".repeat(64)}`, class: "lifecycle",
      }, 2)
      await Promise.resolve()
    })
    expect(getActorSnapshot).toHaveBeenCalledOnce()
    expect(snapshotView.state().snapshot).toBe(current)
    expect(snapshotView.state().gapReason).toBeNull()
  })

  it("closes a departed interest and fences late callbacks across Root switches", async () => {
    await mount("root", true, "actor-0")
    const oldHandlers = vi.mocked(subscribeActor).mock.calls[0][1]
    const oldLease = vi.mocked(subscribeActor).mock.results[0].value
    vi.mocked(getActorSnapshot).mockResolvedValueOnce(actorSnapshotFixture("other"))
    await mount("other", true, "actor-0")
    expect(oldLease.close).toHaveBeenCalledOnce()
    expect(subscribeActor).toHaveBeenCalledTimes(2)
    const requests = vi.mocked(getActorSnapshot).mock.calls.length
    await settle(async () => { oldHandlers.onGap(); await Promise.resolve() })
    expect(vi.mocked(getActorSnapshot).mock.calls).toHaveLength(requests)
    expect(snapshotView.state().gapReason).toBeNull()
    await mount("other", false, "actor-0")
    expect(vi.mocked(subscribeActor).mock.results[1].value.close).toHaveBeenCalledOnce()
  })

  it("does not subscribe for an Actor absent from the authorized snapshot", async () => {
    await mount("root", true, "unknown-child")
    expect(subscribeActor).not.toHaveBeenCalled()
    expect(snapshotView.state().snapshot?.root_actor_id).toBe("root")
  })

  it("reauthorizes after the view closes before restoring an Actor interest", async () => {
    await mount("root", true, "actor-0")
    await mount("root", false, "actor-0")
    expect(vi.mocked(subscribeActor).mock.results[0].value.close).toHaveBeenCalledOnce()
    const pending = deferred()
    vi.mocked(getActorSnapshot).mockReturnValueOnce(pending.promise)
    await mount("root", true, "actor-0")
    expect(subscribeActor).toHaveBeenCalledTimes(1)
    await settle(async () => pending.resolve(actorSnapshotFixture()))
    expect(subscribeActor).toHaveBeenCalledTimes(2)
  })
})

describe("local actor snapshot lifecycle", () => {
  it.each(["initial", "changed"] as const)("refreshes a %s tree directive without flashing a transport gap", async (reason) => {
    const cursor7 = `at1-${"a".repeat(64)}-7`
    const cursor8 = `at1-${"a".repeat(64)}-8`
    vi.mocked(getActorSnapshot).mockResolvedValueOnce(actorSnapshotFixture("root", 1, cursor7))
    await mount("root")
    const confirmed = snapshotView.state().snapshot
    const pending = deferred()
    vi.mocked(getActorSnapshot).mockReturnValueOnce(pending.promise)
    const handlers = vi.mocked(subscribeActorTree).mock.calls[0][2]
    await settle(async () => { handlers.onControl({ type: "actor_snapshot_required", reason, cursor: cursor8 }) })
    expect(snapshotView.state().loading).toBe(true)
    expect(snapshotView.state().snapshot).toBe(confirmed)
    expect(snapshotView.state().gapReason).toBeNull()
    await settle(async () => pending.resolve(actorSnapshotFixture("root", 1, cursor8)))
    expect(snapshotView.state().loading).toBe(false)
    expect(snapshotView.state().snapshot?.stream_cursor).toBe(cursor8)
    expect(snapshotView.state().gapReason).toBeNull()
  })

  it.each(["gap", "unavailable"] as const)("shows a genuine %s tree warning while recovery is pending", async (reason) => {
    const cursor7 = `at1-${"a".repeat(64)}-7`
    vi.mocked(getActorSnapshot).mockResolvedValueOnce(actorSnapshotFixture("root", 1, cursor7))
    await mount("root")
    const pending = deferred()
    vi.mocked(getActorSnapshot).mockReturnValueOnce(pending.promise)
    const handlers = vi.mocked(subscribeActorTree).mock.calls[0][2]
    await settle(async () => { handlers.onControl({ type: "actor_snapshot_required", reason, cursor: reason === "unavailable" ? null : cursor7 }) })
    expect(snapshotView.state().gapReason).toBe("transport_gap")
    await settle(async () => pending.resolve(actorSnapshotFixture("root", 1, cursor7)))
    expect(snapshotView.state().gapReason).toBe(reason === "unavailable" ? "transport_gap" : null)
  })

  it("keeps a confirmed tree subscribed and retries a temporary transaction read", async () => {
    const cursor7 = `at1-${"a".repeat(64)}-7`
    const cursor8 = `at1-${"a".repeat(64)}-8`
    vi.mocked(getActorSnapshot).mockResolvedValueOnce(actorSnapshotFixture("root", 1, cursor7))
    await mount("root")
    const confirmed = snapshotView.state().snapshot
    const subscription = vi.mocked(subscribeActorTree).mock.results[0].value
    const handlers = vi.mocked(subscribeActorTree).mock.calls[0][2]
    vi.useFakeTimers()
    try {
      vi.mocked(getActorSnapshot).mockRejectedValueOnce(new ApiError("pending", 503, "Unavailable"))
        .mockResolvedValueOnce(actorSnapshotFixture("root", 1, cursor8))
      await settle(async () => {
        handlers.onControl({ type: "actor_snapshot_required", reason: "changed", cursor: cursor8 })
        await Promise.resolve()
      })
      expect(snapshotView.state().snapshot).toBe(confirmed)
      expect(snapshotView.state().gapReason).toBe("transport_gap")
      expect(subscription.close).not.toHaveBeenCalled()
      expect(getActorSnapshot).toHaveBeenCalledTimes(2)

      await settle(async () => { await vi.advanceTimersByTimeAsync(500) })
      expect(getActorSnapshot).toHaveBeenCalledTimes(3)
      expect(snapshotView.state().snapshot?.stream_cursor).toBe(cursor8)
      expect(snapshotView.state().gapReason).toBeNull()
    } finally {
      vi.useRealTimers()
    }
  })

  it("clears a tree gap only after a Root snapshot covers the directive cursor", async () => {
    const cursor7 = `at1-${"a".repeat(64)}-7`
    const cursor8 = `at1-${"a".repeat(64)}-8`
    vi.mocked(getActorSnapshot).mockResolvedValueOnce(actorSnapshotFixture("root", 0, cursor7))
    await mount("root")
    expect(subscribeActorTree).toHaveBeenCalledExactlyOnceWith("root", cursor7, expect.any(Object))
    expect(subscribeActor).not.toHaveBeenCalled()
    const handlers = vi.mocked(subscribeActorTree).mock.calls[0][2]
    vi.mocked(getActorSnapshot).mockResolvedValueOnce(actorSnapshotFixture("root", 1, cursor7))
    await settle(async () => {
      handlers.onControl({ type: "actor_snapshot_required", reason: "changed", cursor: cursor8 })
      await Promise.resolve()
    })
    expect(snapshotView.state().snapshot?.nodes).toHaveLength(2)
    expect(snapshotView.state().gapReason).toBe("transport_gap")

    vi.mocked(getActorSnapshot).mockResolvedValueOnce(actorSnapshotFixture("root", 1, cursor8))
    await settle(async () => snapshotView.refresh())
    expect(snapshotView.state().gapReason).toBeNull()
    expect(snapshotView.state().snapshot?.stream_cursor).toBe(cursor8)
    expect(subscribeActorTree).toHaveBeenLastCalledWith("root", cursor8, expect.any(Object))
  })

  it("keeps Root tree gaps separate from Child selection until a covering snapshot arrives", async () => {
    const cursor7 = `at1-${"a".repeat(64)}-7`
    const cursor8 = `at1-${"a".repeat(64)}-8`
    vi.mocked(getActorSnapshot).mockResolvedValueOnce(actorSnapshotFixture("root", 2, cursor7))
    await mount("root", true, "actor-0")
    const handlers = vi.mocked(subscribeActorTree).mock.calls[0][2]
    const pending = deferred()
    vi.mocked(getActorSnapshot).mockReturnValueOnce(pending.promise)
    await settle(async () => { handlers.onControl({ type: "actor_snapshot_required", reason: "gap", cursor: cursor8 }) })
    await mount("root", true, "actor-1")
    expect(snapshotView.state().gapReason).toBe("transport_gap")
    expect(snapshotView.state().gapActorId).toBeNull()
    await settle(async () => pending.resolve(actorSnapshotFixture("root", 2, cursor7)))
    expect(snapshotView.state().gapReason).toBe("transport_gap")
    expect(snapshotView.state().gapActorId).toBeNull()
    vi.mocked(getActorSnapshot).mockResolvedValueOnce(actorSnapshotFixture("root", 2, cursor8))
    await settle(async () => snapshotView.refresh())
    expect(snapshotView.state().gapReason).toBeNull()
    expect(snapshotView.state().gapActorId).toBeNull()
  })

  it("does not use a tree cursor to erase a separate Actor event gap", async () => {
    const cursor7 = `at1-${"a".repeat(64)}-7`
    const cursor8 = `at1-${"a".repeat(64)}-8`
    vi.mocked(getActorSnapshot).mockResolvedValueOnce(actorSnapshotFixture("root", 1, cursor7))
    await mount("root", true, "actor-0")
    const handlers = vi.mocked(subscribeActor).mock.calls[0][1]
    vi.mocked(getActorSnapshot).mockResolvedValueOnce(actorSnapshotFixture("root", 1, cursor8))
    await settle(async () => { handlers.onGap(); await Promise.resolve() })
    expect(snapshotView.state().snapshot?.stream_cursor).toBe(cursor8)
    expect(snapshotView.state().gapReason).toBe("transport_gap")
  })

  it("retains a legacy Root tree gap when no durable cursor can prove coverage", async () => {
    await mount("root")
    expect(subscribeActorTree).toHaveBeenCalledExactlyOnceWith("root", null, expect.any(Object))
    const handlers = vi.mocked(subscribeActorTree).mock.calls[0][2]
    await settle(async () => {
      handlers.onControl({ type: "actor_snapshot_required", reason: "initial", cursor: null })
      await Promise.resolve()
    })
    expect(snapshotView.state().snapshot?.stream_cursor).toBeNull()
    expect(snapshotView.state().gapReason).toBe("transport_gap")
  })

  it("refreshes an authorized Root tree when the descendant index count changes without subscribing to unseen children", async () => {
    vi.mocked(getActorSnapshot).mockResolvedValueOnce(actorSnapshotFixture("root", 0))
      .mockResolvedValueOnce(actorSnapshotFixture("root", 1))
    await mount("root", true, null, 0)
    expect(snapshotView.state().snapshot?.nodes).toHaveLength(1)
    await mount("root", true, null, 1)
    expect(getActorSnapshot).toHaveBeenCalledTimes(2)
    expect(snapshotView.state().snapshot?.nodes).toHaveLength(2)
    expect(subscribeActor).not.toHaveBeenCalled()
  })

  it("retains the last confirmed Actor revision when a later authorized read is stale", async () => {
    const current: ActorSubtreeSnapshot = actorSnapshotFixture("root", 1)
    current.nodes[1].revision.session_metadata_version = 8
    current.nodes[1].revision.actor_directory_revision = 3
    current.nodes[1].activation = {
      activation_id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", attempt: 2, status: "running",
    }
    vi.mocked(getActorSnapshot).mockResolvedValueOnce(current)
    await mount("root", true, "actor-0")
    expect(subscribeActor).toHaveBeenCalledOnce()
    const stale: ActorSubtreeSnapshot = actorSnapshotFixture("root", 1)
    vi.mocked(getActorSnapshot).mockResolvedValueOnce(stale)
    await settle(async () => snapshotView.refresh())
    expect(snapshotView.state().snapshot).toBe(current)
    expect(snapshotView.state().gapReason).toBe("snapshot_regression")
    expect(subscribeActor).toHaveBeenCalledOnce()

    const later: ActorSubtreeSnapshot = actorSnapshotFixture("root", 1)
    later.nodes[1].revision.session_metadata_version = 9
    later.nodes[1].revision.actor_directory_revision = 4
    later.nodes[1].activation = {
      activation_id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", attempt: 2, status: "running",
    }
    vi.mocked(getActorSnapshot).mockResolvedValueOnce(later)
    await settle(async () => snapshotView.refresh())
    expect(snapshotView.state().snapshot).toBe(later)
    expect(snapshotView.state().gapReason).toBeNull()
  })

  it("waits for an explicit Root scope and active Inspector", async () => {
    await mount(null); await mount("root", false)
    expect(getActorSnapshot).not.toHaveBeenCalled()
    await mount("root")
    expect(getActorSnapshot).toHaveBeenCalledExactlyOnceWith("root", "root", expect.any(AbortSignal))
    expect(snapshotView.state().snapshot?.nodes).toHaveLength(129)
  })

  it("aborts navigation and ignores late responses even if transport ignores abort", async () => {
    const old = deferred(); const next = deferred()
    vi.mocked(getActorSnapshot).mockReturnValueOnce(old.promise).mockReturnValueOnce(next.promise)
    await mount("root")
    const oldSignal = vi.mocked(getActorSnapshot).mock.calls[0][2]!
    await mount("other")
    expect(oldSignal.aborted).toBe(true); expect(snapshotView.state().snapshot).toBeNull()
    await settle(async () => old.resolve(actorSnapshotFixture("root")))
    expect(snapshotView.state().snapshot).toBeNull(); expect(snapshotView.state().loading).toBe(true)
    await settle(async () => next.resolve(actorSnapshotFixture("other", 0)))
    expect(snapshotView.state().snapshot?.root_actor_id).toBe("other")
  })

  it("cancels closing the Inspector without adding a timer or retry", async () => {
    const pending = deferred(); vi.mocked(getActorSnapshot).mockReturnValueOnce(pending.promise)
    await mount("root"); const signal = vi.mocked(getActorSnapshot).mock.calls[0][2]!
    await mount("root", false); expect(signal.aborted).toBe(true)
    await settle(async () => pending.reject(new Error("late")))
    expect(snapshotView.state().error).toBeNull(); expect(getActorSnapshot).toHaveBeenCalledOnce()
  })

  it("manual refresh cancels its predecessor and treats snapshot IDs only as equality identities", async () => {
    await mount("root")
    const abandoned = deferred(); const current = deferred()
    vi.mocked(getActorSnapshot).mockReturnValueOnce(abandoned.promise).mockReturnValueOnce(current.promise)
    let first!: Promise<void>; let second!: Promise<void>
    flushUpdate(() => { first = snapshotView.refresh() })
    expect(snapshotView.state().snapshot?.snapshot_id).toBe(`as1-${"a".repeat(64)}`)
    flushUpdate(() => { second = snapshotView.refresh() })
    expect(vi.mocked(getActorSnapshot).mock.calls[1][2]?.aborted).toBe(true)
    const source = actorSnapshotFixture(); source.snapshot_id = `as1-${"0".repeat(64)}`
    await settle(async () => { current.resolve(source); await second })
    await settle(async () => { abandoned.resolve(actorSnapshotFixture("root", 0)); await first })
    expect(snapshotView.state().snapshot?.snapshot_id).toBe(source.snapshot_id)
    expect(snapshotView.state().snapshot?.nodes).toHaveLength(129)
  })

  it.each([[401, "权限"], [403, "权限"], [404, "暂不提供"], [501, "暂不提供"], [409, "正在变化"], [413, "读取上限"]])(
    "clears stale success on HTTP %s and exposes a readable error", async (status, text) => {
      await mount("root")
      vi.mocked(getActorSnapshot).mockRejectedValueOnce(new ApiError("private payload", status, "Error", "broker-token"))
      await settle(async () => snapshotView.refresh())
      expect(snapshotView.state().snapshot).toBeNull(); expect(snapshotView.state().loading).toBe(false)
      expect(snapshotView.state().error).toContain(text); expect(snapshotView.state().error).not.toContain("broker-token")
    },
  )

  it.each([
    [new NetworkRequestError(), "网络请求未完成"],
    [new RequestTimeoutError(), "读取代理结构超时"],
    [new ApiError("unavailable", 503, "Service Unavailable"), "Bamboo 服务暂时不可用"],
  ])("keeps the last confirmed tree on a transient refresh failure", async (failure, message) => {
    await mount("root")
    const previous = snapshotView.state().snapshot
    expect(previous).not.toBeNull()
    vi.mocked(getActorSnapshot).mockRejectedValueOnce(failure)
    await settle(async () => snapshotView.refresh())
    expect(snapshotView.state().snapshot).toBe(previous)
    expect(snapshotView.state().error).toContain(message)
    expect(snapshotView.state().retryable).toBe(true)
  })
})

describe("snapshot-only ActorTree panel", () => {
  it.each([
    [new InvalidActorSnapshotError(), "代理结构响应无效或不受支持", false],
    [new NetworkRequestError(), "网络请求未完成", true],
    [new RequestTimeoutError(), "读取代理结构超时", true],
    [new ApiError("unavailable", 503, "Service Unavailable"), "Bamboo 服务暂时不可用", true],
    [new ApiError("unsupported", 501, "Not Implemented"), "当前 Bamboo 暂不提供此代理结构", false],
    [new ApiError("budget_exceeded", 413, "Content Too Large"), "超过当前读取上限", false],
  ])("distinguishes %s and only offers retry for transient failures", async (failure, text, retryable) => {
    vi.mocked(getActorSnapshot).mockRejectedValueOnce(failure)
    await settle(async () => usePanel("root", "root", vi.fn()))
    const alert = host.querySelector('[role="alert"]')!
    expect(alert.textContent).toContain(text)
    expect(Boolean(alert.querySelector("button"))).toBe(retryable)
    expect(host.querySelector('button[aria-label="刷新代理结构"]')).toBeNull()
    expect(host.textContent).not.toContain("代理结构尚未确认")
  })

  it.each(["__proto__", "constructor"])("does not fabricate prototype rows for valid %s scope", async (id) => {
    const pending = deferred(); vi.mocked(getActorSnapshot).mockReturnValueOnce(pending.promise)
    await settle(async () => usePanel(id, id, vi.fn()))
    expect(host.querySelector('[role="treeitem"]')).toBeNull()
    await settle(async () => pending.reject(new NetworkRequestError()))
    expect(host.querySelector('[role="treeitem"]')).toBeNull()
    vi.mocked(getActorSnapshot).mockResolvedValueOnce(actorSnapshotFixture(id, 0))
    await settle(async () => host.querySelector<HTMLButtonElement>('[role="alert"] button')!.click())
    expect(host.querySelector('[role="treeitem"]')?.getAttribute("data-actor-id")).toBe(id)
  })

  it("renders unknown durable observations and keeps expansion separate from explicit selection", async () => {
    const selected = vi.fn()
    await settle(async () => usePanel("root", "root", selected))
    expect(host.textContent).toContain("已保存的代理状态")
    expect(host.textContent).not.toContain("健康与队列信息尚未提供")
    const child = host.querySelector<HTMLElement>('[data-actor-id="actor-0"]')!
    expect(child.getAttribute("aria-label")).toContain("运行中，远端，健康状态未知")
    flushUpdate(() => child.querySelector<HTMLElement>("[data-actor-toggle]")!.click())
    expect(selected).not.toHaveBeenCalled(); expect(getActorSnapshot).toHaveBeenCalledOnce()
    expect(host.querySelectorAll('[role="treeitem"]').length).toBeLessThan(30)
    flushUpdate(() => host.querySelector<HTMLElement>('[data-actor-id="actor-0"]')!.click())
    expect(selected).toHaveBeenCalledExactlyOnceWith("actor-0")
    flushUpdate(() => host.querySelector<HTMLElement>('[data-actor-id="root"]')!.click())
    expect(selected).toHaveBeenLastCalledWith("root")
    expect(subscribeActor).not.toHaveBeenCalled()
    const handlers = vi.mocked(subscribeActorTree).mock.calls[0][2]
    await settle(async () => { handlers.onGap(); await Promise.resolve() })
    expect(host.querySelector('[data-actor-gap="transport_gap"]')?.textContent).toContain("连续性仍无法确认")
  })

  it("reveals matching descendants temporarily and opens only a unique match on Enter", async () => {
    const selected = vi.fn()
    await settle(async () => usePanel("root", "root", selected))
    const search = host.querySelector<HTMLInputElement>('input[type="search"]')!
    const find = (value: string) => flushUpdate(() => {
      search.value = value
      search.dispatchEvent(new Event("input", { bubbles: true }))
    })
    const press = (key: string) => flushUpdate(() => search.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true })))
    const branch = () => host.querySelector('[data-actor-id="actor-0"]')
    expect(branch()?.getAttribute("aria-expanded")).toBe("false")
    find("actor-12")
    press("Enter")
    expect(selected).not.toHaveBeenCalled()
    find("actor-127")
    expect(Array.from(host.querySelectorAll('[role="treeitem"]'), row => row.getAttribute("data-actor-id")))
      .toEqual(["root", "actor-0", "actor-8", "actor-127"])
    press("Enter")
    expect(selected).toHaveBeenCalledExactlyOnceWith("actor-127")
    press("Escape")
    expect(branch()?.getAttribute("aria-expanded")).toBe("false")
    expect(getActorSnapshot).toHaveBeenCalledOnce()
    expect(subscribeActor).not.toHaveBeenCalled()
  })

  it("names the originating Actor in the warning after selecting another Child", async () => {
    const selected = vi.fn()
    await settle(async () => usePanel("root", "actor-0", selected))
    const handlers = vi.mocked(subscribeActor).mock.calls[0][1]
    await settle(async () => { handlers.onGap(); await Promise.resolve() })
    await settle(async () => usePanel("root", "actor-1", selected))
    const warning = host.querySelector('[data-actor-gap="transport_gap"]')
    expect(warning?.getAttribute("data-actor-gap-origin")).toBe("actor-0")
    expect(warning?.textContent).toContain("actor-0")
    expect(warning?.textContent).not.toContain("actor-1")
    expect(warning?.textContent).toContain("连续性仍无法确认")
    expect(warning?.textContent).toContain("不能证明事件重放已恢复")
    await settle(async () => { await changeLocale("en-US") })
    expect(warning?.textContent).toContain("Actor actor-0 event continuity is still unconfirmed")
    expect(warning?.textContent).toContain("Reloading state does not prove event replay has recovered")
  })

  it("preserves a long Actor gap identity and full warning across repeated refresh", async () => {
    const actorId = `child-${"a".repeat(128)}`
    const snapshot = actorSnapshotFixture("root", 1)
    snapshot.nodes[1].actor_id = actorId
    vi.mocked(getActorSnapshot).mockResolvedValue(snapshot)
    await settle(async () => usePanel("root", actorId, vi.fn()))
    const handlers = vi.mocked(subscribeActor).mock.calls[0][1]
    await settle(async () => { handlers.onGap(); await Promise.resolve() })
    const warning = host.querySelector('[data-actor-gap="transport_gap"]')!
    const text = warning.textContent
    expect(warning.getAttribute("data-actor-gap-origin")).toBe(actorId)
    expect(text).toContain(actorId)
    expect(warning.querySelector('[role="status"]')?.textContent).toBe(text)
    for (let index = 0; index < 2; index += 1) {
      await settle(async () => host.querySelector<HTMLButtonElement>('button[aria-label="刷新代理结构"]')!.click())
      expect(host.querySelector('[data-actor-gap]')?.textContent).toBe(text)
    }
  })

  it("keeps the tree mounted and the saved view refreshable after a transient read error", async () => {
    await settle(async () => usePanel("root", "root", vi.fn()))
    const tree = host.querySelector('[role="tree"]')
    const refresh = host.querySelector<HTMLButtonElement>('button[aria-label="刷新代理结构"]')!
    vi.mocked(getActorSnapshot).mockRejectedValueOnce(new NetworkRequestError())

    await settle(async () => refresh.click())

    expect(host.querySelector('[role="tree"]')).toBe(tree)
    expect(host.querySelector('[role="alert"]')).toBeNull()
    expect(host.querySelector('[role="status"]')?.textContent).toContain("网络请求未完成")
    expect(host.querySelector('button[aria-label="刷新代理结构"]')).toBe(refresh)

    await settle(async () => refresh.click())

    expect(host.querySelector('[role="tree"]')).toBe(tree)
    expect(host.querySelector('[role="status"]')?.textContent).toBe("")
  })

  it("reveals an initially selected depth-three child when the snapshot arrives", async () => {
    const pending = deferred(); vi.mocked(getActorSnapshot).mockReturnValueOnce(pending.promise)
    const selected = vi.fn()
    await settle(async () => usePanel("root", "actor-64", selected))
    expect(host.textContent).toContain("正在载入")
    await settle(async () => pending.resolve(actorSnapshotFixture()))
    expect(host.querySelector('[data-actor-id="actor-64"]')?.getAttribute("aria-selected")).toBe("true")
    expect(host.querySelector('[data-actor-id="actor-0"]')?.getAttribute("aria-expanded")).toBe("true")
    expect(selected).not.toHaveBeenCalled()
  })

  it("shows no-Root and failed reads without inventing an empty success", async () => {
    await settle(async () => usePanel(null, null, vi.fn()))
    expect(host.textContent).toContain("选择 Root 会话"); expect(getActorSnapshot).not.toHaveBeenCalled()
    vi.mocked(getActorSnapshot).mockRejectedValueOnce(new Error("invalid"))
    await settle(async () => usePanel("root", "root", vi.fn()))
    expect(host.querySelector('[role="alert"]')?.textContent).toContain("暂时无法确认")
    expect(host.textContent).not.toContain("代理结构尚未确认")
    expect(host.querySelector('[role="tree"]')).toBeNull()
  })
})


describe("one bounded native observation expiry", () => {
  const advance = async (ms: number) => { await settle(async () => { await vi.advanceTimersByTimeAsync(ms) }) }

  it("refreshes once for an unchanged observation without extending or repeating its deadline", async () => {
    vi.useFakeTimers()
    vi.mocked(getActorSnapshot).mockResolvedValue(actorSnapshotV2Fixture())
    await mount("root")
    await advance(500)
    await settle(async () => { await snapshotView.refresh() })
    expect(getActorSnapshot).toHaveBeenCalledTimes(2)
    await advance(499)
    expect(getActorSnapshot).toHaveBeenCalledTimes(2)
    await advance(1)
    expect(getActorSnapshot).toHaveBeenCalledTimes(3)
    await advance(60_000)
    expect(getActorSnapshot).toHaveBeenCalledTimes(3)
    expect(snapshotView.state().snapshot?.nodes[1].local_task?.state).toBe("running")
    expect(subscribeActor).not.toHaveBeenCalled()
  })

  it("waits for the full lease hint beyond 30 seconds before its single read", async () => {
    vi.useFakeTimers()
    vi.mocked(getActorSnapshot).mockResolvedValue(actorSnapshotV2Fixture("running", "root", 60_000))
    await mount("root")
    await advance(59_999)
    expect(getActorSnapshot).toHaveBeenCalledOnce()
    await advance(1)
    expect(getActorSnapshot).toHaveBeenCalledTimes(2)
    await advance(120_000)
    expect(getActorSnapshot).toHaveBeenCalledTimes(2)
  })

  it("uses a changed observation to rearm even when a producer reuses snapshot identity", async () => {
    vi.useFakeTimers()
    vi.mocked(getActorSnapshot).mockResolvedValue(actorSnapshotV2Fixture())
    await mount("root")
    await advance(1_000)
    const next = actorSnapshotV2Fixture()
    next.nodes[1].local_task!.lease_expires_at = "2026-10-11T09:00:02Z"
    vi.mocked(getActorSnapshot).mockResolvedValue(next)
    await settle(async () => { await snapshotView.refresh() })
    await advance(1_000)
    expect(getActorSnapshot).toHaveBeenCalledTimes(4)
    await advance(60_000)
    expect(getActorSnapshot).toHaveBeenCalledTimes(4)
  })

  it("schedules the next remaining actor only after the earliest evidence changes", async () => {
    vi.useFakeTimers()
    const initial = actorSnapshotV2Fixture()
    initial.nodes.push({ ...initial.nodes[1], actor_id: "actor-1", local_task: {
      ...initial.nodes[1].local_task!, lease_expires_at: "2026-10-11T09:00:02Z",
    } })
    const firstExpired = structuredClone(initial)
    firstExpired.nodes[1].local_task!.state = "stop_unconfirmed"
    firstExpired.nodes[1].local_task!.reason = "lease_expired_without_stop"
    const bothExpired = structuredClone(firstExpired)
    bothExpired.nodes[2].local_task!.state = "stop_unconfirmed"
    bothExpired.nodes[2].local_task!.reason = "lease_expired_without_stop"
    bothExpired.refresh_after_ms = null
    vi.mocked(getActorSnapshot).mockResolvedValueOnce(initial).mockResolvedValueOnce(firstExpired).mockResolvedValue(bothExpired)
    await mount("root")
    await advance(1_000)
    expect(getActorSnapshot).toHaveBeenCalledTimes(2)
    await advance(1_000)
    expect(getActorSnapshot).toHaveBeenCalledTimes(3)
    await advance(60_000)
    expect(getActorSnapshot).toHaveBeenCalledTimes(3)
  })

  it("coalesces expiry behind an in-flight read instead of aborting or overlapping it", async () => {
    vi.useFakeTimers()
    vi.mocked(getActorSnapshot).mockResolvedValue(actorSnapshotV2Fixture())
    await mount("root")
    const pending = deferred()
    vi.mocked(getActorSnapshot).mockReturnValueOnce(pending.promise)
    let refresh!: Promise<void>
    flushUpdate(() => { refresh = snapshotView.refresh() })
    await advance(1_000)
    expect(getActorSnapshot).toHaveBeenCalledTimes(2)
    expect(vi.mocked(getActorSnapshot).mock.calls[1][2]?.aborted).toBe(false)
    await settle(async () => { pending.resolve(actorSnapshotV2Fixture()); await refresh })
    expect(getActorSnapshot).toHaveBeenCalledTimes(3)
    await advance(60_000)
    expect(getActorSnapshot).toHaveBeenCalledTimes(3)
  })

  it.each(["inactive", "new-root", "unmounted"])("cancels an expiry when %s without granting another root interest", async (transition) => {
    vi.useFakeTimers()
    vi.mocked(getActorSnapshot).mockResolvedValueOnce(actorSnapshotV2Fixture()).mockResolvedValue(actorSnapshotFixture("other"))
    await mount("root")
    if (transition === "unmounted") await settle(async () => setFixture(null))
    else await mount(transition === "new-root" ? "other" : "root", transition !== "inactive")
    const reads = vi.mocked(getActorSnapshot).mock.calls.length
    await advance(60_000)
    expect(getActorSnapshot).toHaveBeenCalledTimes(reads)
    expect(subscribeActor).not.toHaveBeenCalled()
    if (transition === "new-root") expect(snapshotView.state().snapshot?.root_actor_id).toBe("other")
  })

  it("drops an expiry already queued as the consumer unmounts", async () => {
    vi.useFakeTimers()
    vi.mocked(getActorSnapshot).mockResolvedValue(actorSnapshotV2Fixture())
    await mount("root")
    flushUpdate(() => {
      vi.advanceTimersByTime(1_000)
      setFixture(null)
    })
    await settle(async () => { await Promise.resolve() })
    expect(getActorSnapshot).toHaveBeenCalledOnce()
  })

  it("clears revoked snapshots on the bounded read and does not retry a permission failure", async () => {
    vi.useFakeTimers()
    vi.mocked(getActorSnapshot).mockResolvedValueOnce(actorSnapshotV2Fixture()).mockRejectedValue(new ApiError("denied", 403, "Forbidden"))
    await mount("root", true, "actor-0")
    const close = vi.mocked(subscribeActor).mock.results.at(-1)!.value.close
    await advance(1_000)
    expect(snapshotView.state().snapshot).toBeNull()
    expect(close).toHaveBeenCalledOnce()
    await advance(60_000)
    expect(getActorSnapshot).toHaveBeenCalledTimes(2)
  })

  it("does not manufacture expiry or stop evidence for v1 and unavailable observations", async () => {
    vi.useFakeTimers()
    await mount("root")
    await advance(60_000)
    expect(getActorSnapshot).toHaveBeenCalledOnce()
    const next = actorSnapshotV2Fixture()
    next.nodes[1].local_task = null
    vi.mocked(getActorSnapshot).mockResolvedValue(next)
    await settle(async () => { await snapshotView.refresh() })
    await advance(60_000)
    expect(getActorSnapshot).toHaveBeenCalledTimes(2)
  })

  it("shows stop-unconfirmed after reload and removes it for the next activation", async () => {
    const unknown = actorSnapshotV2Fixture("stop_unconfirmed")
    vi.mocked(getActorSnapshot).mockResolvedValue(unknown)
    const selected = vi.fn()
    const panel = () => usePanel("root", "root", selected)
    await settle(async () => panel())
    const child = () => host.querySelector('[data-actor-id="actor-0"]')!
    expect(child().getAttribute("aria-label")).toContain("停止未确认")
    expect(child().getAttribute("aria-label")).not.toContain("运行中")
    expect(host.querySelectorAll("button")).toHaveLength(2)
    const toggle = host.querySelector<HTMLButtonElement>("button[aria-expanded]")!
    expect(host.querySelector('button[aria-label="刷新代理结构"]')).not.toBeNull()
    await settle(async () => toggle.click())
    expect(toggle.getAttribute("aria-expanded")).toBe("false")
    expect(child().closest("[hidden]")).not.toBeNull()
    await settle(async () => toggle.click())
    expect(child().closest("[hidden]")).toBeNull()
    expect(child().getAttribute("aria-label")).toContain("停止未确认")
    await settle(async () => { await changeLocale("en-US") })
    expect(child().getAttribute("aria-label")).toContain("Stop unconfirmed")
    await settle(async () => setFixture(null))
    await settle(async () => panel())
    expect(child().getAttribute("aria-label")).toContain("Stop unconfirmed")
    const next = actorSnapshotV2Fixture()
    next.nodes[1].revision.actor_directory_revision = 3
    next.nodes[1].activation!.attempt = 2
    next.nodes[1].activation!.activation_id = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb"
    vi.mocked(getActorSnapshot).mockResolvedValue(next)
    await settle(async () => host.querySelector<HTMLButtonElement>('button[aria-label="Refresh agent structure"]')!.click())
    expect(child().getAttribute("aria-label")).toContain("Running")
    expect(child().getAttribute("aria-label")).not.toContain("Stop unconfirmed")
    expect(selected).not.toHaveBeenCalled()
  })

  it.each([["succeeded", "已完成"], ["cancelled", "已取消"]] as const)(
    "keeps %s visible alongside the physical stop warning", async (status, label) => {
      const source = actorSnapshotV2Fixture("stop_unconfirmed")
      source.nodes[1].logical_state = "cold"
      source.nodes[1].activation!.status = status
      vi.mocked(getActorSnapshot).mockResolvedValue(source)
      await settle(async () => usePanel("root", "root", vi.fn()))
      const child = host.querySelector('[data-actor-id="actor-0"]')!
      expect(child.getAttribute("aria-label")).toContain(label)
      expect(child.getAttribute("aria-label")).toContain("停止未确认")
      expect(child.textContent).toContain(label)
      expect(child.textContent).toContain("停止未确认")
    },
  )

  it("distinguishes a stopped native task from a completed business outcome", async () => {
    vi.mocked(getActorSnapshot).mockResolvedValue(actorSnapshotV2Fixture("stopped"))
    await settle(async () => usePanel("root", "root", vi.fn()))
    const label = host.querySelector('[data-actor-id="actor-0"]')!.getAttribute("aria-label")
    expect(label).toContain("任务已停止，结果待确认")
    expect(label).not.toContain("已完成")
    expect(label).not.toContain("已取消")
  })
})

it("does not enqueue a second read for the same in-flight tree cursor", async () => {
  const cursor = (revision: number) => `at1-${"a".repeat(64)}-${revision}`
  vi.mocked(getActorSnapshot).mockResolvedValueOnce(actorSnapshotFixture("root", 1, cursor(7)))
  await mount("root")
  const pending = deferred()
  vi.mocked(getActorSnapshot).mockReturnValueOnce(pending.promise)
  const control = { type: "actor_snapshot_required" as const, reason: "changed" as const, cursor: cursor(8) }
  const handlers = vi.mocked(subscribeActorTree).mock.calls.at(-1)![2]
  await settle(async () => { handlers.onControl(control); await Promise.resolve() })
  await settle(async () => { handlers.onControl(control); await Promise.resolve() })
  await settle(async () => pending.resolve(actorSnapshotFixture("root", 1, cursor(8))))
  expect(getActorSnapshot).toHaveBeenCalledTimes(2)
  expect(snapshotView.state().snapshot?.stream_cursor).toBe(cursor(8))
  expect(snapshotView.state().gapReason).toBeNull()
})
