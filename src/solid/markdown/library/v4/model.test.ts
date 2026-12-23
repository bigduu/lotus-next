import { interactiveAnswerGuide } from "@shared/utils/interactiveAnswers"
import { expect, it } from "vitest"
import { parseAnswerLayout } from "../../answerLayout"
import { composition, examples, primitives } from "../prompt"

const slider = composition[2]
function parse(...blocks: unknown[]) {
  return parseAnswerLayout(JSON.stringify({ version: 4, blocks }))
}
const value = (id: string, expr: unknown) => ({ type: "value", label: "Total", id, expr })

it("keeps the default chat guide compact and every advertised example renderable", () => {
  const guide = interactiveAnswerGuide()
  expect(guide.length).toBeLessThan(2000)
  const samples = guide.split("\n").filter(line => line.startsWith("{"))
  expect(samples.length).toBeGreaterThan(1)
  for (const line of samples) {
    const sample = JSON.parse(line)
    const layout = sample.version ? parseAnswerLayout(line) : parse(sample)
    expect(layout, line).toMatchObject({ version: 4 })
  }
})

it("decodes the composer calculator, every primitive and existing catalog item", () => {
  expect(parse(...composition, ...primitives)?.version).toBe(4)
  for (const node of [...primitives, ...examples]) {
    expect(parse(node), node.type).toMatchObject({ version: 4 })
    expect(parse({ ...node, onClick: "send" })).toBeNull()
  }
  expect(parseAnswerLayout(JSON.stringify({ version: 3, blocks: composition }))).toBeNull()
})

it("requires a valid numeric binding, unique earlier IDs and exact field names", () => {
  const [,,, chart, table, form] = primitives
  expect(parse(chart, table, form, value("total", ["*", "cost", "qty"]))).not.toBeNull()
  for (const block of [
    { ...table, field: "Size" }, { ...table, id: "toString" }, { ...table, field: null },
    { ...chart, field: "Title" }, { ...chart, value: 1 }, { ...form, field: "Missing" },
    { ...form, value: "2" }, { ...form, fields: [{ type: "text", label: "Count" }] },
    { ...form, fields: [{ type: "number", label: "Count", max: 0 }] },
    { type: "approval", source: "session.approval", id: "allow" },
    { type: "value", label: "Approve", expr: "session.tasks" },
    value("self", "self"), value("total", ["+", "a", 1]),
  ]) expect(parse(block), JSON.stringify(block)).toBeNull()
  expect(parse(slider, value("extra", 1))).toBeNull()
  expect(parse(slider, value("n", "extra"), value("m", "n"))).not.toBeNull()
})

it("bounds the entire hierarchy and rejects nonconforming fields before rendering", () => {
  const box = (child: unknown) => ({ type: "box", children: [child] })
  const divider = { type: "divider" }
  const approval = { type: "approval", source: "session.approval" }
  expect(parse(...Array(32).fill(divider))).not.toBeNull()
  expect(parse(...Array(31).fill(divider), box(divider))).toBeNull()
  expect(parse(approval, box(approval))).toBeNull()
  expect(parse(box(box(box(box(divider)))))).toBeNull()
  for (const node of [
    { ...slider, value: 6 }, { ...slider, step: 0 }, { ...slider, max: 1e12 },
    { ...slider, step: -1 }, { ...slider, min: 51 }, { ...slider, id: "window.location" },
    { ...composition[1], series: ["A", "A"] }, { ...composition[1], selected: 2 },
    { ...composition[1], points: [["A", 1, -2]] }, { ...composition[1], points: [["A", 1e308, 1e308]] },
    { type: "icon", name: { toString: 1 } }, { type: "heading", text: "a\u202eb" },
    { type: "text", text: "X", style: "fixed" }, { type: "grid", columns: 9, children: [divider] },
    { type: "box", tone: "url(x)", children: [divider] }, { type: "divider", innerHTML: "<script>" },
  ]) expect(parse(node)).toBeNull()
})
