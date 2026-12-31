import { render } from "@solidjs/web"
import { createSignal, flush } from "solid-js"
import { afterEach, expect, it, vi } from "vitest"

import type { WorkbenchSubagents } from "@/lib/workbenchState"
import { apiClient } from "@services/api"
import { metricsService } from "@services/metrics"
import { actorSnapshotFixture } from "@/test/fixtures/actorSnapshot"
import { actorSnapshotTree } from "@services/chat/actorSnapshot"
import { SubagentsPane } from "./SubagentsPane"
import { agentDisplayName } from "./actorLabels"
import { subagentList } from "@services/chat/subagentList"

vi.mock("@lucide/solid", () => {
  const Icon = () => <svg aria-hidden="true" />
  return { AudioLines: Icon, Check: Icon, ChevronDown: Icon, ChevronLeft: Icon, ChevronRight: Icon,
    CircleAlert: Icon, CircleCheck: Icon, CircleDot: Icon, CircleMinus: Icon, CircleOff: Icon,
    CirclePause: Icon, CircleSlash: Icon, CircleX: Icon, Clock3: Icon, ListTree: Icon, Monitor: Icon,
    RefreshCw: Icon, Search: Icon, X: Icon, ChartColumn: Icon }
})

const fixture = actorSnapshotFixture("root", 9)
fixture.nodes[1].title = "Search"
fixture.nodes[9].title = "Nested review"
fixture.nodes[9].logical_state = "active"
fixture.nodes[9].activation = { ...fixture.nodes[1].activation!, activation_id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb" }
const transcript = vi.fn()
const [authorized, setAuthorized] = createSignal(true)
const [snapshot, setSnapshot] = createSignal(fixture)
const [ready, setReady] = createSignal(true)
const [motion, setMotion] = createSignal(true)
vi.mock("./createActorSnapshot", () => ({
  createActorSnapshot: (_root: unknown, _active: unknown, interest: () => string | null) => ({
    state: () => ({ snapshot: snapshot(), loading: false, error: null }),
    authorizedActor: () => authorized() ? interest() : null,
    showRefresh: () => true, statusReady: ready, motionReady: () => ready() && motion(),
  }),
}))
vi.mock("./SubagentTranscriptPane", () => ({
  SubagentTranscriptPane: (props: { sessionId: string }) => {
    transcript(props.sessionId)
    return <div data-transcript="">{props.sessionId}</div>
  },
}))

const host = document.createElement("div")
let dispose: (() => void) | undefined
afterEach(() => {
  dispose?.()
  host.remove()
  setAuthorized(true)
  setSnapshot(fixture)
  setReady(true)
  setMotion(true)
  vi.restoreAllMocks()
  transcript.mockClear()
})

function mount(initial: WorkbenchSubagents = { view: "tree", childId: null, branchExpansion: { defaultExpanded: false, exceptions: ["root"] } }) {
  document.body.append(host)
  const [selection, select] = createSignal<WorkbenchSubagents>(initial)
  dispose = render(() =>
    <SubagentsPane rootId="root" active descendantCount={9} selection={selection()}
      onSelectChild={id => select(s => ({ ...s, view: "messages", childId: id }))}
      onShowTree={() => select(s => ({ ...s, view: "tree" }))}
      onExpandedChange={branchExpansion => select(s => ({ ...s, branchExpansion }))}
      onMissingChild={vi.fn()} expandedChildren={new Set()} readingAnchors={new Map()}
      approval={{ childId: "actor-8", render: () => null }} />, host)
  flush()
  return selection
}

function click(selector: string) {
  const element = host.querySelector<HTMLElement>(selector)
  expect(element, selector).toBeTruthy()
  element!.click()
  flush()
}

it("retains authorized ancestors for a match without including them in filtered navigation", () => {
  const tree = actorSnapshotTree(fixture)
  const filtered = subagentList(tree, " NESTED ", "attention", "actor-8")
  expect(filtered.matches.map(node => node.actorId)).toEqual(["actor-8"])
  expect(filtered.counts).toEqual({ all: 1, running: 0, attention: 1, completed: 0, other: 0 })
  expect(filtered.tree.childrenById.root).toEqual(["actor-0"])
  expect(filtered.tree.childrenById["actor-0"]).toEqual(["actor-8"])
  expect(tree.childrenById.root).toHaveLength(8)
  expect(subagentList(tree, "", "attention").matches).toHaveLength(0)
  expect(subagentList(tree, "", "running").matches.map(node => node.actorId)).toEqual(["actor-0", "actor-8"])
})

it("accounts for the whole session without treating queued or cancelled records as missing", () => {
  const source = actorSnapshotFixture("root", 10)
  source.nodes[2].logical_state = "failed"
  source.nodes[3].logical_state = "cold"
  source.nodes[3].activation = { ...source.nodes[1].activation!, status: "cancelled" }
  source.nodes[4].logical_state = "active"
  source.nodes[4].activation = { ...source.nodes[1].activation!, status: "reserved" }
  source.nodes[5].logical_state = "cold"
  source.nodes[5].activation = { ...source.nodes[1].activation!, status: "succeeded" }
  source.nodes[9].revision.actor_directory_revision = 2
  const title = "Count blue sheets. Check the earlier ledger for duplicate entries and report all discrepancies."
  source.nodes[9].title = title
  const tree = actorSnapshotTree(source)
  const other = subagentList(tree, "", "other")
  expect(other.counts).toEqual({ all: 10, running: 1, attention: 1, completed: 1, other: 7 })
  expect(other.unavailable).toBe(5)
  expect(other.matches).toHaveLength(7)
  expect(agentDisplayName(title)).toBe("Count blue sheets")
  expect(agentDisplayName("Report v2.1")).toBe("Report v2.1")
  const result = subagentList(tree, "duplicate entries", "other")
  expect(result.matches.map(node => node.actorId)).toEqual(["actor-8"])
  expect(result.tree.childrenById.root).toEqual(["actor-0"])
  expect(result.tree.childrenById["actor-0"]).toEqual(["actor-8"])
})

const branch = '[data-actor-id="actor-0"]'
const nested = '[data-actor-id="actor-8"]'

it("reveals live branches by default without saving, then keeps an explicit fold across updates", () => {
  setSnapshot(actorSnapshotFixture("root", 2))
  const selection = mount({ view: "tree", childId: null })
  expect(host.querySelector("[data-branch-toggle]")).toBeNull()
  setSnapshot(fixture)
  flush()
  expect(host.querySelector(nested)?.getAttribute("aria-level")).toBe("3")
  expect(selection().branchExpansion).toBeUndefined()
  click(branch + " [data-actor-toggle]")
  expect(selection().branchExpansion).toEqual({ defaultExpanded: true, exceptions: ["actor-0"] })
  expect(host.querySelector(nested)).toBeNull()
  expect(host.querySelector(branch)?.getAttribute("aria-label")).toContain("已折叠 1 名")
  const next = actorSnapshotFixture("root", 10)
  Object.assign(next.nodes[10], { parent_actor_id: "actor-8", depth: 3, logical_state: "active", activation: next.nodes[1].activation })
  setSnapshot(next)
  flush()
  expect(host.querySelector(branch)?.textContent).toContain("待授权 1")
  expect(host.querySelector(branch)?.getAttribute("aria-label")).toContain("待授权 1")
  expect(host.querySelector(branch)?.textContent).toContain("已折叠 2 名")
  expect(host.querySelector(branch)?.textContent).toContain("运行中 1")
  expect(host.querySelector(nested)).toBeNull()
  setReady(false)
  flush()
  expect(host.querySelector(branch)?.textContent).not.toContain("待授权")
  expect(host.querySelector(branch)?.getAttribute("aria-label")).not.toContain("待授权")
  expect(host.querySelector(branch)?.textContent).not.toContain("运行中")
  expect(host.querySelector(branch)?.getAttribute("aria-label")).not.toContain("运行中")
  setReady(true)
  flush()
  click("[data-branch-toggle]")
  expect(host.querySelector('[data-actor-id="actor-9"]')?.getAttribute("aria-level")).toBe("4")
  click("[data-branch-toggle]")
  expect(selection().branchExpansion).toEqual({ defaultExpanded: false, exceptions: ["root"] })
  expect(transcript).not.toHaveBeenCalled()
})

it("keeps each explicit fold through a temporary leaf and resets the default with Expand all", () => {
  const selection = mount({ view: "tree", childId: null })
  click(branch + " [data-actor-toggle]")
  const next = actorSnapshotFixture("root", 10)
  Object.assign(next.nodes[9], { parent_actor_id: "actor-1" })
  Object.assign(next.nodes[10], { parent_actor_id: "actor-1", logical_state: "failed" })
  setSnapshot(next)
  flush()
  const sibling = '[data-actor-id="actor-1"]'
  click(sibling + " [data-actor-toggle]")
  expect(host.querySelector(sibling)?.textContent).toContain("需处理 1")
  expect(host.querySelector(sibling)?.textContent).toContain("待授权 1")
  setSnapshot(fixture)
  flush()
  expect(host.querySelector(nested)).toBeNull()
  expect(host.querySelector(branch)?.textContent).toContain("待授权 1")
  click("[data-branch-toggle]")
  expect(selection().branchExpansion).toEqual({ defaultExpanded: true, exceptions: [] })
  expect(host.querySelector(nested)).not.toBeNull()
  expect(transcript).not.toHaveBeenCalled()
})

it("shows a confirmed hidden approval after a reread even while replay motion is suppressed", () => {
  setMotion(false)
  mount()
  expect(host.querySelector(branch)?.textContent).toContain("待授权 1")
  expect(host.querySelector(branch)?.getAttribute("aria-label")).toContain("待授权 1")
  expect(host.querySelector(nested)).toBeNull()
  expect(transcript).not.toHaveBeenCalled()
})

it("restores a collapsed branch even when its previously selected child is hidden", () => {
  mount({ view: "tree", childId: "actor-8", branchExpansion: { defaultExpanded: false, exceptions: ["root"] } })
  expect(host.querySelector(nested)).toBeNull()
  click("[data-subagents-filter=attention]")
  expect(host.querySelector(nested)).not.toBeNull()
  click("[data-subagents-filter=all]")
  expect(host.querySelector(nested)).toBeNull()
})

it("expands new sibling branches and keeps filtered folds separate", () => {
  const selection = mount({ view: "tree", childId: null })
  click(branch + " [data-actor-toggle]")
  const next = actorSnapshotFixture("root", 11)
  const sibling = '[data-actor-id="actor-1"]'
  Object.assign(next.nodes[10], { parent_actor_id: "actor-1", logical_state: "active", activation: next.nodes[1].activation })
  next.nodes[11].parent_actor_id = "actor-1"
  setSnapshot(next)
  flush()
  expect(host.querySelector(branch)?.textContent).toContain("已折叠 1 名")
  expect(host.querySelector(sibling)?.getAttribute("aria-expanded")).toBe("true")
  expect(host.querySelector('[data-actor-id="actor-9"]')).not.toBeNull()
  click("[data-subagents-filter=running]")
  click(sibling + " [data-actor-toggle]")
  expect(host.querySelector(sibling)?.textContent).toContain("已折叠 1 名 · 运行中 1")
  click("[data-subagents-filter=all]")
  expect(selection().branchExpansion).toEqual({ defaultExpanded: true, exceptions: ["actor-0"] })
  expect(host.querySelector(sibling)?.getAttribute("aria-expanded")).toBe("true")
  expect(host.querySelector('[data-actor-id="actor-10"]')).not.toBeNull()
  click(sibling + " [data-actor-toggle]")
  expect(host.querySelector(sibling)?.textContent).toContain("已折叠 2 名 · 运行中 1")
  expect(host.querySelector(sibling)?.textContent).not.toContain("待授权")
})

it("projects only confirmed board counts onto matching titles while the report is open", async () => {
  const board = vi.spyOn(apiClient, "getOnce").mockResolvedValue({ contributions: [
    { session_id: "actor-8", counts: { finding: 2, evidence: 3 }, content: "private notes" },
    { session_id: "actor-0", counts: { evidence: 9 } },
    { session_id: "actor-0", counts: { evidence: 9 } },
    { session_id: "foreign", counts: { finding: 8 } },
  ] })
  vi.spyOn(metricsService, "getSessions").mockResolvedValue([])
  mount({ view: "tree", childId: null, branchExpansion: { defaultExpanded: false, exceptions: ["root", "actor-0"] } })
  expect(board).not.toHaveBeenCalled()
  expect(host.querySelector(nested)?.textContent).toContain("Nested review")
  expect(host.querySelector(nested)?.textContent).not.toContain("发现")
  click("[data-team-overview] button")
  await vi.waitFor(() => {
    flush()
    expect(host.querySelector(nested)?.textContent).toContain("发现 2 · 验证证据 3")
  })
  expect(host.querySelector(nested)?.getAttribute("aria-label")).toContain("验证证据 3")
  expect(host.textContent).not.toMatch(/private notes|验证证据 9|发现 8/)
  setReady(false)
  flush()
  expect(host.querySelector(nested)?.textContent).not.toContain("发现")
  setReady(true)
  flush()
  await vi.waitFor(() => {
    flush()
    expect(host.querySelector(nested)?.textContent).toContain("发现 2")
  })
  click("[data-team-overview] button")
  expect(host.querySelector(nested)?.textContent).not.toContain("发现")
  expect(host.querySelector(nested)?.getAttribute("aria-label")).not.toContain("验证证据")
  expect(transcript).not.toHaveBeenCalled()
})

it("invalidates visible counts when the same member moves before the new board response", async () => {
  vi.spyOn(apiClient, "getOnce").mockResolvedValueOnce({
    contributions: [{ session_id: "actor-8", counts: { evidence: 3 } }],
  }).mockReturnValueOnce(new Promise(() => {}))
  vi.spyOn(metricsService, "getSessions").mockResolvedValue([])
  mount({ view: "tree", childId: null })
  click("[data-team-overview] button")
  await vi.waitFor(() => {
    flush()
    expect(host.querySelector(nested)?.textContent).toContain("验证证据 3")
  })
  const moved = actorSnapshotFixture("root", 9)
  moved.nodes[9].parent_actor_id = "actor-1"
  setSnapshot(moved)
  flush()
  expect(host.querySelector(nested)?.textContent).toContain("actor-8")
  expect(host.querySelector(nested)?.textContent).not.toContain("验证证据")
})

it("shows genuine approvals and search results without selecting a child or saving search expansion", () => {
  const selection = mount()
  expect(host.querySelector("[data-team-overview]")?.textContent).toContain("10 名成员 · 1 名运行中")
  click("[data-subagents-filter=attention]")
  expect(host.querySelector('[data-actor-id="actor-8"] [data-actor-status=approval]')).toBeTruthy()
  expect(host.querySelector('[data-actor-id="actor-1"]')).toBeNull()
  click("[data-subagents-filter=all]")
  expect(host.querySelector('[data-actor-id="actor-8"]')).toBeNull()
  click("[data-search-toggle]")
  const search = host.querySelector<HTMLInputElement>("[data-subagents-search]")!
  search.value = "nested"
  search.dispatchEvent(new Event("input", { bubbles: true }))
  flush()
  expect(host.querySelector('[data-actor-id="actor-8"]')).toBeTruthy()
  expect(selection()).toEqual({ view: "tree", childId: null, branchExpansion: { defaultExpanded: false, exceptions: ["root"] } })
  expect(transcript).not.toHaveBeenCalled()
  click('[data-actor-id="actor-8"]')
  click("[data-return-to-tree]")
  click("[data-search-toggle]")
  expect(host.querySelector('[data-actor-id="actor-8"]')?.getAttribute("aria-selected")).toBe("true")
})

it("waits for content authority, opens only the chosen child and returns to the same tree", () => {
  setAuthorized(false)
  mount()
  const tree = host.querySelector('[role="tree"]')
  expect(transcript).not.toHaveBeenCalled()
  click("[data-subagents-overview] button")
  expect(transcript).not.toHaveBeenCalled()
  setAuthorized(true)
  flush()
  expect(transcript.mock.calls).toEqual([["actor-8"]])
  click('[data-subagents-detail] [aria-label="上一个子代理"]')
  expect(transcript.mock.calls).toEqual([["actor-8"], ["actor-0"]])
  click("[data-return-to-tree]")
  expect(host.querySelector("[data-transcript]")).toBeNull()
  expect(host.querySelector('[role="tree"]')).toBe(tree)
  expect(host.querySelector('[data-actor-id="actor-0"]')?.getAttribute("aria-selected")).toBe("true")
})
