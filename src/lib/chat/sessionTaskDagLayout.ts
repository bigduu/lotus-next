import type { TaskItem } from "@services/chat/AgentService"

export const taskNodeWidth = 188
export const taskNodeHeight = 80
const rowGap = 42
const rowSpacing = taskNodeHeight + rowGap
const columnGap = 14
const laneSpacing = 14
const padding = 12

type TaskEdge = { from: string; to: string; kind: "dependency" | "step" }

function rankTasks(ids: readonly string[], edges: readonly TaskEdge[]) {
  const dependencyCounts = new Map(ids.map((id) => [id, 0]))
  const dependents = new Map<string, string[]>()

  for (const { from, to } of edges) {
    dependencyCounts.set(to, dependencyCounts.get(to)! + 1)
    const targets = dependents.get(from) ?? []
    targets.push(to)
    dependents.set(from, targets)
  }

  const ready = ids.filter((id) => dependencyCounts.get(id) === 0)
  const ranks = new Map<string, number>()
  for (let index = 0; index < ready.length; index += 1) {
    const id = ready[index]!
    const nextRank = (ranks.get(id) ?? 0) + 1
    for (const target of dependents.get(id) ?? []) {
      ranks.set(target, Math.max(ranks.get(target) ?? 0, nextRank))
      const remaining = dependencyCounts.get(target)! - 1
      dependencyCounts.set(target, remaining)
      if (remaining === 0) ready.push(target)
    }
  }
  return ready.length === ids.length ? ranks : null
}

/** Keep only direct relationships, in plan order. Do not infer edges across hidden tasks. */
export function relatedTasks(items: readonly TaskItem[], task: TaskItem) {
  const ids = new Set(task.depends_on)
  ids.add(task.id)
  if (task.parent_id) ids.add(task.parent_id)
  return items.filter((item) =>
    ids.has(item.id) || item.parent_id === task.id || item.depends_on?.includes(task.id))
}

export function layoutSessionTaskDag(items: readonly TaskItem[], availableWidth = Infinity) {
  const ids = items.map((item) => item.id)
  const prerequisites = new Map(items.map((item) => [item.id, new Set(item.depends_on)]))
  const dependencies: TaskEdge[] = []
  const steps: TaskEdge[] = []
  for (const { id, parent_id: parentId } of items) {
    const required = prerequisites.get(id)!
    for (const from of required) {
      if (prerequisites.has(from)) dependencies.push({ from, to: id, kind: "dependency" })
    }
    // One line is enough when the same pair already has a dependency.
    if (parentId && parentId !== id && prerequisites.has(parentId) &&
      !required.has(parentId) && !prerequisites.get(parentId)?.has(id)) {
      steps.push({ from: parentId, to: id, kind: "step" })
    }
  }
  const edges = [...dependencies, ...steps]
  // Put steps under their parents when grouping agrees with the dependency
  // order. If the two conflict, real prerequisites determine the rows.
  const ranks = rankTasks(ids, edges) ?? (steps.length ? rankTasks(ids, dependencies) : null)
  if (!ranks) return null

  const rankOf = (id: string) => ranks.get(id) ?? 0
  const firstRank = ({ from, to }: TaskEdge) => Math.min(rankOf(from), rankOf(to))
  const lastRank = ({ from, to }: TaskEdge) => Math.max(rankOf(from), rankOf(to))
  // Route lines that skip rows down the left side of the node boxes.
  const longEdges = edges.filter((edge) => lastRank(edge) > firstRank(edge) + 1)
  longEdges.sort((left, right) => firstRank(left) - firstRank(right) || lastRank(right) - lastRank(left))
  const laneEnds: number[] = []
  const edgeLanes = new Map<(typeof edges)[number], number>()
  for (const edge of longEdges) {
    const reusable = laneEnds.findIndex((end) => end < firstRank(edge))
    const lane = reusable === -1 ? laneEnds.length : reusable
    laneEnds[lane] = lastRank(edge)
    edgeLanes.set(edge, lane)
  }
  const lanesWidth = laneEnds.length * laneSpacing

  const rows: string[][] = []
  for (const id of ids) {
    const row = rows[rankOf(id)] ??= []
    row.push(id)
  }
  const maxColumns = rows.reduce((largest, row) => Math.max(largest, row.length), 1)
  // Use the panel width before scaling text. The same geometry drives cards and ports.
  const space = availableWidth - padding * 2 - lanesWidth - (maxColumns - 1) * columnGap
  const nodeWidth = Math.max(124, Math.min(taskNodeWidth, Math.floor(space / maxColumns)))
  const columnSpacing = nodeWidth + columnGap
  const positions = new Map<string, { x: number; y: number }>()
  rows.forEach((row, rank) => {
    row.forEach((id, column) => positions.set(id, {
      x: padding + lanesWidth + (column + (maxColumns - row.length) / 2) * columnSpacing,
      y: padding + rank * rowSpacing,
    }))
  })

  // Attach lines in visual order. A long route approaches both cards from
  // its left lane, even when the destination card is far to the right.
  type Line = { edge: TaskEdge; start: string; end: string; x1: number; x2: number; laneX?: number }
  const lines: Line[] = edges.map((edge) => {
    const forward = rankOf(edge.from) <= rankOf(edge.to)
    const lane = edgeLanes.get(edge)
    return { edge, x1: 0, x2: 0, start: forward ? edge.from : edge.to, end: forward ? edge.to : edge.from,
      laneX: lane === undefined ? undefined : padding + lane * laneSpacing }
  })
  const ports = new Map<string, { target: number; line: Line; start: boolean }[]>()
  const attach = (line: Line, start: boolean) => {
    const id = start ? line.start : line.end
    const other = start ? line.end : line.start
    const top = !start || rankOf(id) === rankOf(other)
    const key = (top ? "in:" : "out:") + id
    const entries = ports.get(key) ?? []
    entries.push({ line, start, target: line.laneX ?? positions.get(other)!.x })
    ports.set(key, entries)
  }
  for (const line of lines) {
    attach(line, true)
    attach(line, false)
  }
  for (const entries of ports.values()) {
    entries.sort((a, b) => a.target - b.target)
    entries.forEach(({ line, start }, index) => {
      const node = positions.get(start ? line.start : line.end)!
      const x = node.x + 8 + (nodeWidth - 16) * (index + 1) / (entries.length + 1)
      if (start) line.x1 = x
      else line.x2 = x
    })
  }

  return {
    nodeWidth,
    positions,
    edges: lines.map((line) => {
      const { edge, laneX, x1, x2 } = line
      const start = positions.get(line.start)!
      const end = positions.get(line.end)!
      if (start.y === end.y) {
        const gutter = start.y - padding / 2
        return { ...edge, path: `M ${x1} ${start.y} V ${gutter} H ${x2} V ${end.y}` }
      }
      const y1 = start.y + taskNodeHeight
      const y2 = end.y - (edge.kind === "dependency" ? 2 : 0)
      if (laneX !== undefined) {
        // Keep departure and arrival segments in opposite halves of the gap.
        // A lane is never shared by two lines touching the same rank.
        const offset = 10 + (rowGap / 2 - 10) * edgeLanes.get(edge)! / laneEnds.length
        return { ...edge, path: `M ${x1} ${y1} V ${y1 + offset} H ${laneX} V ${end.y - offset} H ${x2} V ${y2}` }
      }
      const bend = (y1 + y2) / 2
      return { ...edge, path: `M ${x1} ${y1} C ${x1} ${bend}, ${x2} ${bend}, ${x2} ${y2}` }
    }),
    width: padding * 2 + lanesWidth + nodeWidth + (maxColumns - 1) * columnSpacing,
    height: padding * 2 + taskNodeHeight + Math.max(0, rows.length - 1) * rowSpacing,
  }
}
