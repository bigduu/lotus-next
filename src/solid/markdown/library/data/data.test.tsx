import { render } from "@solidjs/web"
import { createSignal, flush } from "solid-js"
import { afterEach, expect, it, vi } from "vitest"
import { englishMarkdownText } from "../../text"
import { readDataBlock, DataView } from "./index"

const base = { source: "answer.data", title: "Sample" }
const chart = { ...base, type: "chart", kind: "line", points: [["Mon", 2], ["Tue", 6]] }
const table = { ...base, type: "table", columns: ["Plan", "Price"], rows: [["A", 9], ["B", 3]], filter: "Plan" }
const form = { ...base, type: "form", fields: [
  { type: "text", label: "Name", required: true },
  { type: "number", label: "Price", min: 0, max: 10 },
  { type: "select", label: "Plan", options: ["A", "B"], required: true },
  { type: "toggle", label: "Logs" },
] }

const mounted: (() => void)[] = []
afterEach(() => {
  for (const dispose of mounted.splice(0)) dispose()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

function mount(input: Record<string, unknown>) {
  const [block, replace] = createSignal(readDataBlock(input)!)
  const root = document.createElement("div")
  document.body.appendChild(root)
  const draft = vi.fn()
  const dispose = render(() => <DataView block={block()} text={englishMarkdownText} onDraft={draft} />, root)
  mounted.push(() => { dispose(); root.remove() })
  flush()
  const node = (selector: string) => root.querySelector<HTMLInputElement>(selector)!
  const click = (selector: string) => { node(selector).click(); flush() }
  const inputValue = (selector: string, value: string) => {
    const field = node(selector)
    field.value = value
    field.dispatchEvent(new Event(field.tagName === "SELECT" ? "change" : "input", { bubbles: true }))
    flush()
  }
  return { root, replace, draft, node, click, inputValue }
}

it("rejects untrusted attributes, mismatched sources and invalid bounds", () => {
  for (const block of [chart, table, form, { ...table, type: "comparison" }]) {
    expect(readDataBlock(block)).toBeTruthy()
    expect(readDataBlock({ ...block, source: "session.tasks" })).toBeNull()
    expect(readDataBlock({ ...block, action: "execute" })).toBeNull()
  }
  for (const block of [
    { ...table, rows: [["A"]] }, { ...table, rows: [["A", {}]] },
    { ...chart, points: [["A", Infinity]] }, { ...chart, points: [["A", 2], ["A", 1]] },
    { ...chart, kind: "pie", points: [["A", 0]] }, { ...chart, kind: "pie", points: [["A", -1]] },
    { ...form, fields: Array(13).fill(form.fields[0]) },
    { ...form, fields: [{ ...form.fields[0], onInput: "go" }] },
    { ...form, fields: [{ ...form.fields[1], max: -1 }] },
    { ...form, fields: [{ ...form.fields[2], options: ["A", "A"] }] },
    { ...form, fields: [{ ...form.fields[0], type: "password" }] },
  ]) expect(readDataBlock(block)).toBeNull()
})

it.each(["line", "bar", "pie"])("renders interactive %s points with finite coordinates", kind => {
  const { node, click } = mount({ ...chart, kind, points: [["A", kind === "pie" ? 1 : -1e308], ["B", 1e308]] })
  expect(node("svg").outerHTML).not.toMatch(/Infinity|NaN/)
  const plot = node(kind === "pie" ? "circle" : kind === "bar" ? "rect[rx]" : "polyline")
  expect(plot.namespaceURI).toBe("http://www.w3.org/2000/svg")
  if (kind === "pie") expect(plot.getAttribute("pathLength")).toBe("100")
  click(".answer-legend button:nth-child(2)")
  expect(node("[role=status]").textContent).toContain("B")
})

it("sorts numerically, intersects search and filter, and exports only the visible rows", async () => {
  const create = vi.fn((_blob: Blob) => "blob:export")
  vi.stubGlobal("URL", class extends URL {
    static createObjectURL = create
    static revokeObjectURL = vi.fn()
  })
  vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => undefined)
  const { click, inputValue, node } = mount(table)
  click("th:nth-child(2) button")
  expect(node("tbody td").textContent).toBe("B")
  inputValue("select", "0")
  expect(node("tbody td").textContent).toBe("A")
  inputValue("input", "B")
  expect(node("tbody td")).toBeNull()
  inputValue("select", "-1")
  click("button:not(th button)")
  expect(create).toHaveBeenCalledTimes(1)
  const blob = create.mock.calls[0][0]
  const value = await new Promise<string>(resolve => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result))
    reader.readAsText(blob)
  })
  expect(JSON.parse(value)).toEqual({ columns: table.columns, rows: [["B", 3]] })
})

it("only hands off the explicitly selected row and clears the selection on filtering", () => {
  const { click, draft, node, inputValue } = mount({ ...table, type: "comparison" })
  click("tbody button")
  expect(draft).not.toHaveBeenCalled()
  click("pre + div button:last-child")
  expect(JSON.parse(draft.mock.calls[0][0]).choice).toEqual({ Plan: "A", Price: 9 })
  inputValue("input", "B")
  expect(node("pre")).toBeNull()
})

it("shows model content as text and copies only the reviewed choice", () => {
  const writeText = vi.fn(async (_value: string) => {})
  vi.stubGlobal("navigator", { clipboard: { writeText } })
  const unsafe = "<img src=x onerror=alert(1)>"
  const { click, node, draft } = mount({ ...table, type: "comparison", rows: [[unsafe, 1], ["Other", 2]] })
  click("tbody button")
  expect(node("img")).toBeNull()
  expect(writeText).not.toHaveBeenCalled()
  click("pre + div button:first-child")
  expect(writeText).toHaveBeenCalledWith(node("pre").textContent)
  expect(JSON.parse(writeText.mock.calls[0][0]).choice).toEqual({ Plan: unsafe, Price: 1 })
  expect(draft).not.toHaveBeenCalled()
})

it("validates answers, invalidates stale reviews and resets state on replacement", () => {
  const { click, draft, node, inputValue, replace } = mount(form)
  click("section > button")
  expect(node("[role=alert]")).toBeTruthy()
  inputValue("input[type=text]", "Taylor")
  inputValue("select", "B")
  inputValue("input[type=number]", "11")
  click("section > button")
  expect(node("pre")).toBeNull()
  inputValue("input[type=number]", "0")
  click("[role=switch]")
  click("section > button")
  expect(draft).not.toHaveBeenCalled()
  click("pre + div button:last-child")
  expect(JSON.parse(draft.mock.calls[0][0]).answers).toEqual({ Name: "Taylor", Price: 0, Plan: "B", Logs: true })
  inputValue("input[type=text]", "New name")
  expect(node("pre")).toBeNull()
  replace(readDataBlock({ ...form, title: "New" })!)
  flush()
  expect(node("input[type=text]").value).toBe("")
})
