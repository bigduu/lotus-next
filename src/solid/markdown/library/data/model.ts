import { readComparison, type Comparison } from "../../comparison"

type Source = { source: "answer.data"; title: string }
export type Chart = Source & { type: "chart"; kind: "line" | "bar" | "pie"; points: [string, number][] }
export type Grid = Source & Pick<Comparison, "columns" | "rows" | "filter"> & { type: "table" | "comparison" }
export type Field = { label: string; required?: boolean } & (
  | { type: "text" | "toggle" }
  | { type: "number"; min?: number; max?: number }
  | { type: "select"; options: string[] }
)
export type Form = Source & { type: "form"; fields: Field[] }
export type DataBlock = Chart | Grid | Form

function only(input: object, ...keys: string[]) {
  return Object.keys(input).every(key => keys.includes(key))
}

function label(value: unknown, limit = 48): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= limit &&
    value === value.trim() && !/[\p{Cc}\p{Bidi_Control}]/u.test(value)
}

function isField(value: unknown): value is Field {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false
  const { type, label: name, required, options, min, max } = value as Record<string, unknown>
  if (!label(name) || (required !== undefined && typeof required !== "boolean")) return false
  const base = ["type", "label", "required"]
  if (type === "text" || type === "toggle") return only(value, ...base)
  if (type === "select") return only(value, ...base, "options") && Array.isArray(options) &&
    options.length > 0 && options.length <= 20 && options.every(option => label(option, 80)) &&
    new Set(options).size === options.length
  return type === "number" && only(value, ...base, "min", "max") &&
    (min === undefined || (typeof min === "number" && Number.isFinite(min))) && (max === undefined || (typeof max === "number" && Number.isFinite(max))) &&
    (min === undefined || max === undefined || min <= max)
}

function point(input: unknown): input is [string, number] {
  return Array.isArray(input) && input.length === 2 && label(input[0]) && Number.isFinite(input[1])
}

/** Accept data, never arbitrary input attributes, actions or markup. */
export function readDataBlock(input: Record<string, unknown>): DataBlock | null {
  const { type, title, source, fields, kind, points, columns, rows, filter } = input
  if (source !== "answer.data" || !label(title, 120)) return null
  const base = ["type", "title", "source"]
  if (type === "chart") {
    if (!only(input, ...base, "kind", "points") || (kind !== "line" && kind !== "bar" && kind !== "pie") ||
        !Array.isArray(points) || !points.length || points.length > (kind === "pie" ? 12 : 64) ||
        !points.every(point) || new Set(points.map(p => p[0])).size !== points.length ||
        (kind === "pie" && (points.some(p => p[1] < 0) || points.every(p => !p[1])))) return null
    return { type, source, title, kind, points }
  }
  if (type === "form") {
    if (!only(input, ...base, "fields") || !Array.isArray(fields) || !fields.length || fields.length > 12 ||
        !fields.every(isField) || new Set(fields.map(f => f.label)).size !== fields.length) return null
    return { type, source, title, fields }
  }
  if ((type === "table" || type === "comparison") && only(input, ...base, "columns", "rows", "filter")) {
    const table = readComparison({ version: 1, title, columns, rows, filter })
    if (table && table.columns.every(name => label(name))) {
      return { type, source, title, columns: table.columns, rows: table.rows, filter: table.filter }
    }
  }
  return null
}
