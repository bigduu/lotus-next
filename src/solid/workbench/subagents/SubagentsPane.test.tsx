import { render } from "@solidjs/web"
import { createSignal, flush } from "solid-js"
import { afterEach, expect, it, vi } from "vitest"

import type { WorkbenchSubagents } from "@/lib/workbenchState"
import { actorSnapshotFixture } from "@/test/fixtures/actorSnapshot"
import { actorSnapshotTree } from "@services/chat/actorSnapshot"
import { SubagentsPane } from "./SubagentsPane"
import { subagentList } from "./subagentList"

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
vi.mock("./createActorSnapshot", () => ({
  createActorSnapshot: (_root: unknown, _active: unknown, interest: () => string | null) => ({
    state: () => ({ snapshot: fixture, loading: false, error: null }),
    authorizedActor: () => authorized() ? interest() : null,
    showRefresh: () => true, statusReady: () => true, motionReady: () => true,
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
  transcript.mockClear()
})

function mount() {
  document.body.append(host)
  const [selection, select] = createSignal<WorkbenchSubagents>({ view: "tree", childId: null, expandedActorIds: ["root"] })
  dispose = render(() =>
    <SubagentsPane rootId="root" active descendantCount={9} selection={selection()}
      onSelectChild={id => select(s => ({ ...s, view: "messages", childId: id }))}
      onShowTree={() => select(s => ({ ...s, view: "tree" }))}
      onExpandedChange={change => {
        const current = new Set(selection().expandedActorIds)
        const next = change(current)
        if (current !== next) select(s => ({ ...s, expandedActorIds: [...next] }))
      }}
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
  expect(filtered.counts).toEqual({ all: 1, running: 0, attention: 1, completed: 0 })
  expect(filtered.tree.childrenById.root).toEqual(["actor-0"])
  expect(filtered.tree.childrenById["actor-0"]).toEqual(["actor-8"])
  expect(tree.childrenById.root).toHaveLength(8)
  expect(subagentList(tree, "", "attention").matches).toHaveLength(0)
  expect(subagentList(tree, "", "running").matches.map(node => node.actorId)).toEqual(["actor-0", "actor-8"])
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
  expect(selection()).toEqual({ view: "tree", childId: null, expandedActorIds: ["root"] })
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
