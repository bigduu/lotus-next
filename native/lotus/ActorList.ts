import { computed, signal } from "nsh"
import { ACTOR_SNAPSHOT_MAX_NODES, type ActorSubtreeSnapshot, type PublicActorSnapshotNode } from "../../src/services/chat/publicActorSnapshot"
import { projectPublicActorTree } from "../../src/services/chat/publicActorTree"
import { branchSummaries, subagentList, type SubagentFilter } from "../../src/services/chat/subagentList"
import type { Conversation } from "./conversation"
import { pendingActors } from "./ActorScope"

// Keep only explicit folds in memory. Never persist a query, title or transcript.
// A re-opened panel for this exact chat lifetime can restore its own choices.
type Folds = { defaultFolded: boolean; exceptions: Set<string> }
const history = new WeakMap<Conversation, Map<string, Folds>>()
const expanded = (): Folds => ({ defaultFolded: false, exceptions: new Set() })
const isFolded = (value: Folds, id: string) => value.defaultFolded !== value.exceptions.has(id)

function project(snapshot: ActorSubtreeSnapshot) {
  return {
    tree: projectPublicActorTree(snapshot, { root: "root", child: "child" }),
    nodes: new Map(snapshot.nodes.map(n => [n.actor_id, n])),
  }
}
type Row = { node: PublicActorSnapshotNode; match: boolean; folded: boolean }

function select(data: ReturnType<typeof project>, query: string, filter: SubagentFilter, pending?: Set<string>) {
  const list = subagentList(data.tree, query, filter, pending)
  return {
    ...list, nodes: data.nodes, branches: branchSummaries(list.tree, pending),
    matched: new Set(list.matches.map(n => n.actorId)),
  }
}

function visible(list: ReturnType<typeof select> | undefined, folds: Folds, selected?: string) {
  const rows: Row[] = []
  if (!list || (list.narrowed && !list.matches.length)) return rows
  // A jump from the report temporarily reveals the route. Stored folds are
  // untouched, including branches outside the current page or search.
  const route = new Set<string>()
  if (selected && list.matched.has(selected)) {
    let parent = list.tree.byId[selected].parentActorId
    while (parent) {
      route.add(parent)
      parent = list.tree.byId[parent].parentActorId
    }
  }
  const ids = [list.tree.rootActorId]
  while (ids.length) {
    const id = ids.pop()!, children = list.tree.childrenById[id] ?? []
    const folded = !!children.length && !route.has(id) && isFolded(folds, id)
    rows.push({ node: list.nodes.get(id)!, folded, match: list.matched.has(id) })
    if (!folded) for (let i = children.length - 1; i >= 0; i--) ids.push(children[i])
  }
  return rows
}

export function actorRows(snapshot: ActorSubtreeSnapshot | null, folded: Set<string>) {
  return visible(snapshot ? select(project(snapshot), "", "all") : undefined, { defaultFolded: false, exceptions: folded })
}

export function actorList(c: Conversation, scope: string, tree: () => ActorSubtreeSnapshot | null, selected: () => string) {
  const saved = history.get(c) ?? new Map<string, Folds>()
  history.set(c, saved)
  const base = signal(saved.get(scope) ?? expanded()), temporary = signal(expanded())
  const query = signal(""), filter = signal<SubagentFilter>("all")
  const data = computed(() => {
    const snapshot = tree()
    return snapshot && project(snapshot)
  })
  const pending = computed(() => {
    const snapshot = tree()
    // An unrelated in-flight plan or tree read must not drop the selected match.
    return snapshot ? pendingActors(c, scope, snapshot) : undefined
  })
  const list = computed(() => {
    const source = data()
    return source ? select(source, query(), filter(), pending()) : undefined
  })
  const folds = () => list()?.narrowed ? temporary() : base()
  const rows = computed(() => visible(list(), folds(), selected()))
  const anyFolded = computed(() => rows().some(row => row.folded))
  function apply(next: Folds) {
    if (list()?.narrowed) return temporary.set(next)
    // A temporarily childless branch can regain its descendants. Bound the
    // exceptions even when snapshots repeatedly replace their whole subtree.
    const exceptions = next.exceptions
    while (exceptions.size > ACTOR_SNAPSHOT_MAX_NODES) exceptions.delete(exceptions.values().next().value!)
    base.set(next)
    saved.delete(scope)
    saved.set(scope, next)
    if (saved.size > 32) saved.delete(saved.keys().next().value!)
  }
  function toggle(id: string, folded: boolean) {
    const current = folds(), exceptions = new Set(current.exceptions)
    if (current.defaultFolded === folded) exceptions.delete(id)
    else exceptions.add(id)
    apply({ ...current, exceptions })
  }
  function toggleAll() {
    const root = tree()?.root_actor_id
    if (root) apply(anyFolded() ? expanded() : { defaultFolded: true, exceptions: new Set([root]) })
  }
  function narrow(value: string, status: SubagentFilter) {
    temporary.set(expanded())
    query.set(value)
    filter.set(status)
  }
  return { rows, list, anyFolded, narrow, toggle, toggleAll, query, filter, pending, topology: () => data()?.tree }
}
