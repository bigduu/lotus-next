import { render, type JSX } from "@solidjs/web"
import { createSignal, flush } from "solid-js"
import { afterEach, expect, it, vi } from "vitest"
import { uiText } from "@shared/i18n/text"
import type { SubAgentCard } from "@services/chat/actorInlineStatus"
import { placeSubAgents } from "@services/chat/subAgentGroups"
import { InlineActorGroup } from "./InlineActorStatus"

vi.mock("@lucide/solid", () => {
  const Icon = (props: Pick<JSX.IntrinsicElements["svg"], "class" | "aria-hidden">) =>
    <svg class={props.class} aria-hidden={props["aria-hidden"]} />
  return { AlertCircle: Icon, ArrowRight: Icon, Bot: Icon, Check: Icon, ChevronRight: Icon, Container: Icon,
    Loader2: Icon, Monitor: Icon, Server: Icon }
})

const dispose: (() => void)[] = []
afterEach(() => { for (const cleanup of dispose.splice(0)) cleanup() })

function mount(agents: Record<string, SubAgentCard>, { originUnconfirmed = false, canOpen = true } = {}) {
  const host = document.body.appendChild(document.createElement("div"))
  const [rows, setRows] = createSignal(agents)
  const onOpen = vi.fn()
  const stop = render(() => (
    <InlineActorGroup agents={rows()} onOpen={canOpen ? onOpen : undefined} originUnconfirmed={originUnconfirmed} />
  ), host)
  dispose.push(() => { stop(); host.remove() })
  flush()
  const card = (id: string) => host.querySelector<HTMLElement>(`[data-subagent-id="${id}"]`)!
  return { host, card, onOpen,
    button: (id: string) => card(id).querySelector<HTMLButtonElement>("button")!,
    update(next: Record<string, SubAgentCard>) { setRows(next); flush() } }
}

const click = (button: HTMLButtonElement) => { button.click(); flush() }

it.each([
  ["completed", "done_c0b3fbff"], ["error", "failed_28384d7a"], ["cancelled", "workflow_run_status_cancelled"],
  ["retired", "exited_899df7e2"], ["unknown", "plugin_connection_unknown"],
] as const)("renders %s without a running indicator", (status, label) => {
  const view = mount({ child: { title: "Reviewer", status } })
  expect(view.host.textContent).toContain(uiText(label))
  expect(view.host.querySelector(".activity-pulse, .animate-spin")).toBeNull()
})

it("opens exactly the selected child from its summary row", () => {
  const view = mount({
    a: { title: "Reviewer", status: "completed", placement: { kind: "ssh", host: "remote" } },
    b: { title: "Reviewer", status: "running" },
  })
  const first = view.button("a")
  expect(first.getAttribute("aria-label")).toBe(uiText("subagent_open_conversation", { title: "Reviewer" }))
  const description = document.getElementById(first.getAttribute("aria-describedby")!)!
  expect(description.textContent).toContain("remote")
  expect(description.textContent).toContain(uiText("done_c0b3fbff"))
  expect(first.hasAttribute("aria-expanded")).toBe(false)
  expect(view.card("a").querySelectorAll("button")).toHaveLength(1)
  expect(view.onOpen).not.toHaveBeenCalled()
  click(view.button("b"))
  click(first)
  expect(view.onOpen.mock.calls).toEqual([["b"], ["a"]])
})

it("keeps the opener bound to its original child after a rename, status change and reorder", () => {
  const view = mount({ a: { title: "Reviewer", status: "running" }, b: { status: "running" } })
  const first = view.button("a")
  expect(view.host.querySelectorAll(".activity-pulse")).toHaveLength(2)
  view.update({ b: { status: "completed" }, a: { title: "Renamed", status: "cancelled", error: "old private error" } })
  expect(view.host.querySelector(".activity-pulse")).toBeNull()
  expect(view.button("a")).toBe(first)
  expect(first.getAttribute("aria-label")).toBe(uiText("subagent_open_conversation", { title: "Renamed" }))
  expect(first.textContent).toContain(uiText("workflow_run_status_cancelled"))
  expect(first.textContent).not.toContain(uiText("failed_28384d7a"))
  expect(view.card("a").querySelector(".text-destructive")).toBeNull()
  expect(view.card("a").textContent).not.toContain("old private error")
  expect(view.onOpen).not.toHaveBeenCalled()
  click(first)
  expect(view.onOpen).toHaveBeenCalledExactlyOnceWith("a")
})

it("shows status and the provenance gap when a surface cannot open conversations", () => {
  const view = mount({ child: { status: "unknown" } }, { originUnconfirmed: true, canOpen: false })
  expect(view.host.textContent).toContain(uiText("subagent_origin_unknown"))
  expect(view.button("child").textContent).toContain(uiText("plugin_connection_unknown"))
  expect(view.button("child").disabled).toBe(true)
  click(view.button("child"))
  expect(view.onOpen).not.toHaveBeenCalled()
})

it("pages 147 finished children while preserving active cards and access to older transcripts", () => {
  const cards: Record<string, SubAgentCard> = Object.fromEntries(
    Array.from({ length: 147 }, (_, index) => [
      `finished-${index}`,
      {
        title: `Review ${index}`,
        status: "completed",
        createdAt: new Date(Date.UTC(2026, 9, 15, 10, 0, index)).toISOString(),
      },
    ]),
  )
  cards.running = { title: "Current review", status: "running", createdAt: "2026-10-15T10:01:00Z" }
  cards.waiting = { title: "Pending review", status: "queued", createdAt: "2026-10-15T10:02:00Z" }
  const groups = placeSubAgents([], cards, "2026-10-14T10:00:00Z")
  expect(Object.keys(groups.folded)).toHaveLength(0)
  const view = mount(groups.unplaced, { originUnconfirmed: true })
  const running = view.card("running")
  const waiting = view.card("waiting")
  const count = () => view.host.querySelectorAll('[data-subagent-status="done"]').length
  const previous = () => view.host.querySelector<HTMLButtonElement>("[data-subagent-page-previous]")!
  const next = () => view.host.querySelector<HTMLButtonElement>("[data-subagent-page-next]")!

  expect(count()).toBe(20)
  expect(view.card("finished-146")).toBeTruthy()
  expect(view.card("finished-126")).toBeNull()
  expect(running.dataset.subagentStatus).toBe("running")
  expect(waiting.dataset.subagentStatus).toBe("queued")
  expect(previous().disabled).toBe(true)

  click(next())
  expect(count()).toBe(20)
  expect(view.card("finished-146")).toBeNull()
  expect(view.card("running")).toBe(running)
  expect(view.card("waiting")).toBe(waiting)
  click(previous())
  click(next())
  expect(view.onOpen).not.toHaveBeenCalled()
  click(view.button("finished-126"))
  expect(view.onOpen).toHaveBeenCalledExactlyOnceWith("finished-126")

  for (let page = 1; page < 7; page += 1) click(next())
  expect(count()).toBe(7)
  expect(view.card("finished-0")).toBeTruthy()
  expect(next().disabled).toBe(true)
})

it("preserves keyboard focus when a running child completes on another page", () => {
  const finished: Record<string, SubAgentCard> = Object.fromEntries(
    Array.from({ length: 21 }, (_, index) => [`finished-${index}`, { status: "completed" }]),
  )
  const recent = { title: "Current review", status: "running", createdAt: "2026-10-16T10:00:00Z" }
  const view = mount({ ...finished, recent })
  click(view.host.querySelector<HTMLButtonElement>("[data-subagent-page-next]")!)
  const button = view.button("recent")
  button.focus()

  view.update({ ...finished, recent: { ...recent, status: "completed" } })
  expect(view.card("recent")).toBeTruthy()
  expect(view.button("recent")).toBe(button)
  expect(document.activeElement).toBe(button)
  expect(view.onOpen).not.toHaveBeenCalled()
  expect(view.host.querySelector<HTMLButtonElement>("[data-subagent-page-previous]")!.disabled).toBe(true)
})

it("places malformed finished-card birth dates after valid ones", () => {
  const finished: Record<string, SubAgentCard> = Object.fromEntries(
    Array.from({ length: 20 }, (_, index) => [
      `finished-${index}`,
      { status: "completed", createdAt: new Date(Date.UTC(2026, 9, 15, 10, 0, index)).toISOString() },
    ]),
  )
  const view = mount({ malformed: { status: "completed", createdAt: "unavailable date" }, ...finished })
  expect(view.card("finished-0")).toBeTruthy()
  expect(view.card("malformed")).toBeNull()
  click(view.host.querySelector<HTMLButtonElement>("[data-subagent-page-next]")!)
  expect(view.card("malformed")).toBeTruthy()
})
