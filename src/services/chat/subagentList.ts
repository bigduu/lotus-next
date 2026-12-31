import type { ActorTreeData, ActorTreeNode } from "./actorTreeView"

export type SubagentFilter = "all" | "attention" | "running" | "completed" | "other"

export interface BranchSummary { count: number; running: number; attention: number; approvals: number }

type Pending = string | ReadonlySet<string>
const waiting = (id: string, pending?: Pending) => typeof pending === "string" ? id === pending : pending?.has(id) === true

// Count only descendants in this view, including retained ancestors of filtered matches.
// A parent's own status never stands in for the work of a folded branch.
export function branchSummaries(tree: ActorTreeData, pending?: Pending) {
  const summaries = new Map<string, BranchSummary>()
  // Use reverse traversal order so even a full 1024-node chain works on small native stacks.
  const ids = [tree.rootActorId]
  for (let i = 0; i < ids.length; i++) for (const id of tree.childrenById[ids[i]] ?? []) ids.push(id)
  for (let i = ids.length - 1; i >= 0; i--) {
    const children = tree.childrenById[ids[i]]
    if (!children?.length) continue
    const summary = { count: 0, running: 0, attention: 0, approvals: 0 }
    for (const child of children) {
      const below = summaries.get(child)
      const group = filterGroup(tree.byId[child], pending)
      const approval = waiting(child, pending)
      summary.count += 1 + (below?.count ?? 0)
      summary.running += Number(group === "running") + (below?.running ?? 0)
      summary.approvals += Number(approval) + (below?.approvals ?? 0)
      summary.attention += Number(group === "attention" && !approval) + (below?.attention ?? 0)
    }
    summaries.set(ids[i], summary)
  }
  return summaries
}

export function filterGroup(node: ActorTreeNode, pending?: Pending): SubagentFilter | undefined {
  if (waiting(node.actorId, pending) || node.lifecycle === "failed" || node.lifecycle === "lost"
    || node.lifecycle === "suspended" || node.localTaskDiagnostic === "stop_unconfirmed") return "attention"
  if (node.lifecycle === "running" || node.lifecycle === "completed") return node.lifecycle
}

/** Keep ancestors as orientation, but only matched children participate in navigation. */
export function subagentList(tree: ActorTreeData, query: string, filter: SubagentFilter, pending?: Pending) {
  const term = query.trim().toLocaleLowerCase()
  const narrowed = !!term || filter !== "all"
  let unavailable = 0
  const counts = { all: 0, running: 0, attention: 0, completed: 0, other: 0 }
  const matches: ActorTreeNode[] = []
  const included = new Set<string>()
  const stack = [tree.rootActorId]
  while (stack.length) {
    const id = stack.pop()!
    const node = tree.byId[id]
    if (!node) continue
    const children = tree.childrenById[id] ?? []
    for (let i = children.length - 1; i >= 0; i--) stack.push(children[i])
    if (!node.parentActorId || (term && !node.title.toLocaleLowerCase().includes(term)
      && !node.actorId.toLocaleLowerCase().includes(term))) continue
    const group = filterGroup(node, pending) ?? "other"
    counts.all++
    counts[group]++
    if (group === "other" && (node.lifecycle === "unconfirmed" || node.lifecycle === "unknown")) unavailable++
    if (filter !== "all" && group !== filter) continue
    matches.push(node)
    if (!narrowed) continue
    let ancestor: string | null = id
    while (ancestor && !included.has(ancestor)) {
      included.add(ancestor)
      ancestor = tree.byId[ancestor]?.parentActorId ?? null
    }
  }
  if (!narrowed) return { counts, unavailable, matches, tree, narrowed }
  const childrenById: Record<string, string[]> = Object.create(null)
  for (const id of included) childrenById[id] = tree.childrenById[id].filter(child => included.has(child))
  return { counts, unavailable, matches, tree: { ...tree, childrenById }, narrowed }
}
