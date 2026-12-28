import type { ActorTreeData, ActorTreeNode } from "@services/chat/actorTreeView"

export type SubagentFilter = "all" | "attention" | "running" | "completed"

export interface BranchSummary { count: number; running: number; attention: number; approvals: number }

// Count only descendants in this view, including retained ancestors of filtered matches.
// A parent's own status never stands in for the work of a folded branch.
export function branchSummaries(tree: ActorTreeData, approvalId?: string) {
  const summaries = new Map<string, BranchSummary>()
  const visit = (id: string) => {
    const summary = { count: 0, running: 0, attention: 0, approvals: 0 }
    for (const child of tree.childrenById[id] ?? []) {
      const below = visit(child)
      summary.count += 1 + below.count
      const group = filterGroup(tree.byId[child], approvalId)
      summary.running += Number(group === "running") + below.running
      summary.approvals += Number(child === approvalId) + below.approvals
      summary.attention += Number(group === "attention" && child !== approvalId) + below.attention
    }
    if (summary.count) summaries.set(id, summary)
    return summary
  }
  visit(tree.rootActorId)
  return summaries
}

export function filterGroup(node: ActorTreeNode, approvalId?: string): SubagentFilter | undefined {
  if (node.actorId === approvalId || node.lifecycle === "failed" || node.lifecycle === "lost"
    || node.lifecycle === "suspended" || node.localTaskDiagnostic === "stop_unconfirmed") return "attention"
  if (node.lifecycle === "running" || node.lifecycle === "completed") return node.lifecycle
}

/** Keep ancestors as orientation, but only matched children participate in navigation. */
export function subagentList(tree: ActorTreeData, query: string, filter: SubagentFilter, approvalId?: string) {
  const term = query.trim().toLocaleLowerCase()
  const narrowed = !!term || filter !== "all"
  const counts = { all: 0, running: 0, attention: 0, completed: 0 }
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
    const group = filterGroup(node, approvalId)
    counts.all++
    if (group) counts[group]++
    if (filter !== "all" && group !== filter) continue
    matches.push(node)
    if (!narrowed) continue
    let ancestor: string | null = id
    while (ancestor && !included.has(ancestor)) {
      included.add(ancestor)
      ancestor = tree.byId[ancestor]?.parentActorId ?? null
    }
  }
  if (!narrowed) return { counts, matches, tree, narrowed }
  const childrenById: Record<string, string[]> = Object.create(null)
  for (const id of included) childrenById[id] = tree.childrenById[id].filter(child => included.has(child))
  return { counts, matches, tree: { ...tree, childrenById }, narrowed }
}
