export type Cell = string | number

export type Comparison = {
  title: string
  columns: string[]
  rows: Cell[][]
  filter: number
  bars: number
}

const fields = new Set(["version", "title", "columns", "rows", "filter", "bars"])

function label(value: unknown, limit: number): value is string {
  return typeof value === "string" && value.length <= limit && !!value.trim() && value.trim() === value
}

function cell(value: unknown): value is Cell {
  return typeof value === "string" ? value.length <= 256 : Number.isFinite(value)
}

/** Interpret only the bounded, data-only v1 format. Reject the whole block on ambiguity. */
export function parseComparison(source: string): Comparison | null {
  if (source.length > 32_768) return null
  let input: unknown
  try {
    input = JSON.parse(source)
  } catch {
    return null
  }
  if (!input || typeof input !== "object" || Array.isArray(input) ||
      Object.keys(input).some(key => !fields.has(key))) return null
  const { version, title, columns, rows, filter, bars } = input as Record<string, unknown>
  if (version !== 1 || !label(title, 120) ||
      !Array.isArray(columns) || columns.length < 2 || columns.length > 8 ||
      !columns.every(name => label(name, 48)) || new Set(columns).size !== columns.length ||
      !Array.isArray(rows) || !rows.length || rows.length > 100 ||
      !rows.every(row => Array.isArray(row) && row.length === columns.length && row.every(cell))) return null

  const filterIndex = typeof filter === "string" ? columns.indexOf(filter) : -1
  const barsIndex = typeof bars === "string" ? columns.indexOf(bars) : -1
  if (filter !== undefined && filterIndex < 0) return null
  if (bars !== undefined && (barsIndex < 0 ||
      !rows.every(row => typeof row[barsIndex] === "number" && row[barsIndex] >= 0))) return null
  return { title, columns, rows, filter: filterIndex, bars: barsIndex }
}

export function compareCells(left: Cell, right: Cell) {
  if (typeof left === "number") return typeof right === "number" ? left - right : -1
  return typeof right === "number" ? 1 : left.localeCompare(right, undefined, { numeric: true })
}
