import { readLibraryLeaf, record, type LibraryLeaf } from "../schema"
import { readDataBlock, type DataBlock } from "../data/model"
import { readExpression, validId, type Expression } from "./expression"

export type Tone = "neutral" | "accent" | "warm"
export type IconName = "coffee" | "clock" | "package" | "info" | "chart" | "trend" | "calendar"
type Input = Record<string, unknown>
type Labeled = { id: string; label: string }
export type Slider = Labeled & { type: "slider"; min: number; max: number; step: number; value: number; unit?: string }
export type Choice = Labeled & { type: "segmented" | "bars"; points: [string, number][]; selected: number; series?: [string, string]; second?: number[] }
export type Output = { type: "value"; label: string; expr: Expression; id?: string; unit?: string; prefix?: string; digits?: number }
export type BoundData = DataBlock & { id: string; field?: string; initial: number }
type Primitive =
  | { type: "heading" | "text"; text: string }
  | { type: "icon"; name: IconName }
  | { type: "badge"; text: string; tone: Tone }
  | { type: "divider" }
  | Slider | Choice | Output
export type ComposedBlock =
  | Primitive | LibraryLeaf | BoundData
  | { type: "row" | "stack" | "box" | "grid"; children: ComposedBlock[]; tone?: Tone; columns?: number }

const only = (n: Input, ...keys: string[]) => Object.keys(n).every(k => k === "type" || keys.includes(k))
const label = (v: unknown, limit = 80): v is string =>
  typeof v === "string" && v.length <= limit && !!v.trim() && !/[\p{Cc}\p{Bidi_Control}]/u.test(v)
const tone = (v: unknown): v is Tone => v === "neutral" || v === "warm" || v === "accent"
const finite = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v)
const smallInteger = (v: unknown, max: number): v is number => finite(v) && Number.isInteger(v) && v >= 0 && v <= max

function choice(n: Input): Choice | null {
  const { type, id, label: name, points, selected = 0, series } = n
  if ((type !== "segmented" && type !== "bars") || !validId(id) || !label(name) ||
    !only(n, "id", "label", "points", "selected", "series") || !Array.isArray(points) ||
    !points.length || points.length > (type === "bars" ? 16 : 8) || !smallInteger(selected, points.length - 1)) return null
  if (series !== undefined && (type !== "bars" || !Array.isArray(series) || series.length !== 2 ||
    !series.every(s => label(s, 32)) || series[0] === series[1])) return null
  const values: [string, number][] = []
  const second: number[] = []
  for (const pair of points) {
    if (!Array.isArray(pair) || pair.length !== (series ? 3 : 2) || !label(pair[0], 48) ||
      values.some(([key]) => key === pair[0]) || !finite(pair[1]) || (type === "bars" && pair[1] < 0)) return null
    if (series) {
      if (!finite(pair[2]) || pair[2] < 0 || !finite(pair[1] + pair[2])) return null
      second.push(pair[2])
    }
    values.push([pair[0], pair[1]])
  }
  return { type, id, label: name, points: values, selected,
    ...(series && { series: [series[0], series[1]] as [string, string], second }) }
}

function primitive(n: Input, ids: Set<string>): Primitive | null {
  const { type, text, id, label: name, unit, prefix, digits, min, max, step = 1, value } = n
  if (type === "heading" || type === "text") {
    return only(n, "text") && label(text, type === "heading" ? 150 : 1400) ? { type, text } : null
  }
  if (type === "divider" && only(n)) return { type }
  if (type === "icon" && only(n, "name") &&
    typeof n.name === "string" && ["coffee", "clock", "package", "info", "chart", "trend", "calendar"].includes(n.name)) return { type, name: n.name as IconName }
  if (type === "badge" && label(text, 48) && only(n, "text", "tone")) {
    const color = n.tone === undefined ? "neutral" : n.tone
    return tone(color) ? { type, text, tone: color } : null
  }
  if (type === "segmented" || type === "bars") return choice(n)
  if (!label(name) || (unit !== undefined && !label(unit, 16))) return null
  if (type === "slider" && only(n, "id", "label", "min", "max", "step", "value", "unit") &&
    validId(id) && finite(min) && finite(max) && finite(step) && step > 0 && min < max &&
    finite(value) && value >= min && value <= max && (max - min) / step <= 10000 &&
    [value, max].every(v => Math.abs((v - min) / step - Math.round((v - min) / step)) < 1e-8) &&
    step <= max - min) return { type, id, label: name, min, max, step, value, unit }
  if (type === "value" && only(n, "id", "label", "expr", "unit", "prefix", "digits") &&
    (id === undefined || validId(id)) && (prefix === undefined || label(prefix, 12)) &&
    (digits === undefined || smallInteger(digits, 6))) {
    const expr = readExpression(n.expr, ids)
    return expr === null ? null : { type, label: name, expr, id, unit, prefix, digits }
  }
  return null
}

/** A binding exposes one numeric selection, never arbitrary form text or host data. */
function boundData(n: Input): BoundData | null {
  const { id, field, value, ...raw } = n
  const data = readDataBlock(raw)
  if (!validId(id) || !data) return null
  if (data.type === "chart") return field === undefined && value === undefined ? { ...data, id, initial: 0 } : null
  if (!label(field)) return null
  if (data.type === "form") {
    const item = data.fields.find(f => f.label === field)
    return item?.type === "number" && finite(value) && (item.min === undefined || value >= item.min) &&
      (item.max === undefined || value <= item.max) ? { ...data, id, field, initial: value } : null
  }
  const i = data.columns.indexOf(field)
  return value === undefined && i >= 0 && data.rows.every(row => finite(row[i])) ? { ...data, id, field, initial: 0 } : null
}

/** Walk in display order so each expression can depend only on already defined values. */
export function readComposedBlocks(input: unknown): ComposedBlock[] | null {
  let remaining = 32
  const ids = new Set<string>()
  const singletons = new Set<string>()
  function visit(nodes: unknown, level: number): ComposedBlock[] | null {
    if (!Array.isArray(nodes) || level > 4 || !nodes.length || nodes.length > remaining) return null
    const result: ComposedBlock[] = []
    for (const n of nodes) {
      if (!record(n) || --remaining < 0 || typeof n.type !== "string") return null
      const { type } = n
      if (type === "row" || type === "stack" || type === "box" || type === "grid") {
        const children = visit(n.children, level + 1)
        if (!children || (type === "row" && children.length > 4)) return null
        if (type === "box") {
          const color = n.tone === undefined ? "neutral" : n.tone
          if (!only(n, "children", "tone") || !tone(color)) return null
          result.push({ type, children, tone: color })
        } else if (type === "grid") {
          const columns = n.columns === undefined ? 2 : n.columns
          if (!only(n, "children", "columns") || !smallInteger(columns, 4) || !columns) return null
          result.push({ type, children, columns })
        } else {
          if (!only(n, "children")) return null
          result.push({ type, children })
        }
        continue
      }
      const leaf = n.source === "answer.data" && n.id !== undefined ? boundData(n)
        : n.source === undefined ? primitive(n, ids) : readLibraryLeaf(n)
      if (!leaf) return null
      if ("id" in leaf && leaf.id) {
        if (ids.has(leaf.id)) return null
        ids.add(leaf.id)
      }
      if (["tasks", "kanban", "dag", "approval"].includes(type)) {
        if (singletons.has(type)) return null
        singletons.add(type)
      }
      result.push(leaf)
    }
    return result
  }
  return visit(input, 1)
}
