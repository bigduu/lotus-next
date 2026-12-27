import { render, type JSX } from "@solidjs/web"
import { createSignal, flush } from "solid-js"
import { afterEach, expect, it, vi } from "vitest"
import { uiText } from "@shared/i18n/text"
import { RenderHistoryRow } from "./HistoryRow"
import { buildLiveItems, type ProcessItem } from "./historyProjection"

vi.mock("@lucide/solid", () => {
  const Icon = (props: Pick<JSX.IntrinsicElements["svg"], "class" | "aria-hidden">) =>
    <svg class={props.class} aria-hidden={props["aria-hidden"]} />
  return { Brain: Icon, ChevronRight: Icon, Columns2: Icon, FileDiff: Icon, FileText: Icon, LoaderCircle: Icon,
    Rows3: Icon, Terminal: Icon, WrapText: Icon }
})

const dispose = new Set<() => void>()

afterEach(() => {
  for (const cleanup of dispose) cleanup()
  dispose.clear()
})

function mount(item: ProcessItem, open = false) {
  const host = document.body.appendChild(document.createElement("div"))
  const [row, setRow] = createSignal(item)
  const [expanded, setExpanded] = createSignal(open)
  const toggle = vi.fn()
  const cleanup = render(() => <RenderHistoryRow item={row()} live theme="light"
    disclosure={{ isOpen: () => expanded(), toggle }} onOpenLink={() => {}} onPreviewImage={() => {}} />, host)
  dispose.add(() => { cleanup(); host.remove() })
  const find = <T extends HTMLElement = HTMLElement,>(marker: string) => host.querySelector<T>(`[data-process-${marker}]`)
  flush()
  return {
    host, find, toggle,
    update(next: ProcessItem) { setRow(next); flush() },
    expand(value: boolean) { setExpanded(value); flush() },
  }
}

function tool(id: string, status: "running" | "completed") {
  const [process] = buildLiveItems([{ kind: "tools", calls: [{ toolCallId: id, toolName: "Read",
    args: { file_path: `${id}.ts` }, output: status === "completed" ? "Complete output" : "", status }] }],
  null, null, true, null, uiText)
  if (process?.kind !== "process") throw new Error("The tool fixture must produce a process")
  return process
}

it("keeps running and completed steps inside the same history disclosure", () => {
  const view = mount(tool("read", "running"))
  const panel = view.find("content")!
  const trigger = view.find("toggle")!
  expect(view.host.querySelectorAll(".activity-pulse")).toHaveLength(1)
  expect(panel.getAttribute("aria-hidden")).toBe("true")
  expect(panel.textContent).toContain("read.ts")
  expect(trigger.textContent).not.toContain("read.ts")
  expect(view.find("current")).toBeNull()

  view.update(tool("read", "completed"))
  expect(view.find("handoff")).toBeNull()
  expect(view.host.querySelector(".activity-pulse")).toBeNull()
  expect(view.find("shimmer")?.textContent).toBe(uiText("thinking_64088d8c"))
  expect(view.find("toggle")).toBe(trigger)
  expect(trigger.textContent).not.toContain("Complete output")
  view.expand(true)
  expect(view.find("content")).toBe(panel)
  expect(panel.getAttribute("aria-hidden")).toBe("false")
  expect(panel.textContent).toContain("Complete output")
})

it("lets the disclosure owner control expansion while keeping mounted details and restoring only internal focus", () => {
  const thought = "First plan.\n**Now check the complete output.**"
  const view = mount({ kind: "process", key: "thought", parts: [{ kind: "reasoning", text: thought }] })
  const button = view.find<HTMLButtonElement>("toggle")!
  const panel = view.find("content")!
  const detail = panel.querySelector<HTMLButtonElement>("[data-reasoning-toggle]")!
  expect(button.type).toBe("button")
  expect(button.getAttribute("aria-controls")).toBe(panel.id)
  expect(button.getAttribute("aria-expanded")).toBe("false")
  expect(panel.hasAttribute("inert")).toBe(true)
  expect(panel.textContent).toContain(thought)
  expect(view.find("brief")?.textContent).toBe("Now check the complete output.")
  button.click()
  flush()
  expect(view.toggle).toHaveBeenCalledExactlyOnceWith("thought")
  expect(button.getAttribute("aria-expanded")).toBe("false")

  for (const expanded of [true, false, true, false, true]) view.expand(expanded)
  expect(view.find("content")).toBe(panel)
  expect(panel.querySelector("[data-reasoning-toggle]")).toBe(detail)
  expect(panel.getAttribute("data-state")).toBe("open")
  expect(panel.hasAttribute("inert")).toBe(false)
  detail.focus()
  view.expand(false)
  expect(document.activeElement).toBe(button)
  expect(panel.hasAttribute("inert")).toBe(true)

  view.expand(true)
  const outside = view.host.appendChild(document.createElement("button"))
  outside.focus()
  view.expand(false)
  expect(document.activeElement).toBe(outside)
})

it("keeps the accessible process label separate from reasoning, progress and the tool count", () => {
  const thinking: ProcessItem = { kind: "process", key: "model-progress", active: true, thinking: true,
    parts: [{ kind: "reasoning", text: "Earlier. Checking the newest state." }] }
  const view = mount(thinking)
  const button = view.find("toggle")!
  const brief = view.find("brief")!
  expect(button.getAttribute("aria-label")).toBe(uiText("thinking_64088d8c"))
  expect(brief.textContent).toBe("Checking the newest state.")
  expect(view.find("shimmer")).not.toBeNull()

  view.update({ ...thinking, thinking: false, status: "Inspecting tool output" })
  expect(brief.textContent).toBe("Inspecting tool output")
  expect(button.getAttribute("aria-label")).toBe(uiText("process_activity"))
  expect(view.find("shimmer")).toBeNull()

  view.update({ ...thinking, active: false, parts: [{ kind: "reasoning", text: "Earlier. Latest saved conclusion." }] })
  expect(brief.textContent).toBe("Latest saved conclusion.")
  expect(button.getAttribute("aria-label")).toBe(uiText("process_activity"))
  expect(view.find("shimmer")).toBeNull()

  const count = tool("saved", "completed")
  view.update({ ...count, key: thinking.key, active: false, thinking: false })
  expect(brief.textContent).toBe(uiText("process_tool_count", { count: 1 }))
})
