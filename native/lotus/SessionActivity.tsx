import { localize as l, text as tr } from "./preferences"
import { cleanup, computed, effect, signal, Text, untracked, View } from "nsh"
import { localRecords } from "./LocalRecovery"
import { projectClient } from "./ProjectService"
import { readSupervisorApprovals } from "./SupervisorInbox"
import type { SessionItem } from "./BambooChat"
import type { Conversation } from "./conversation"

type Marker = { count: number; at: number; pending: boolean }
const receipts = localRecords(
  "lotus.session.read.v1",
  2000,
  120 * 24 * 60 * 60 * 1000,
  (x): x is Marker => {
    const m = x as Marker
    return (
      !!m && Number.isSafeInteger(m.count) && m.count >= 0 && Number.isFinite(m.at) && typeof m.pending === "boolean"
    )
  },
  1024 * 1024,
)
const key = (s: SessionItem) => JSON.stringify([s.id, s.created_at ?? ""])
const timestamp = (s: SessionItem) => Date.parse(s.last_activity_at ?? "") || 0
const categories = ["approval", "running", "unread"] as const
type Kind = (typeof categories)[number]
const label = (kind: Kind) =>
  ({
    approval: tr("project_work_approval"),
    running: tr("running_1f0eb99b"),
    unread: l("未读", "Unread", "未讀", "未読", "Non lus", "अपठित"),
  })[kind]
const active = (s: SessionItem) =>
  !!s.is_running || ["running", "waiting_bash", "waiting_children"].includes(s.activity ?? "")

export function createSessionActivity(c: Conversation) {
  const filter = signal<Kind | null>(null),
    data = signal(new Map<string, Marker>()),
    loaded = signal(false)
  const approvals = signal(new Set<string>())
  const canPersist = () => c.localRecovery?.() === true
  effect(() => {
    const origin = c.base(),
      persist = canPersist()
    let current = true
    filter.set(null)
    data.set(new Map())
    loaded.set(!origin || !persist)
    if (origin && persist)
      void receipts.list(origin).then((saved) => {
        if (!current) return
        data.set(new Map((saved ?? []).map((entry) => [JSON.stringify([entry.resource, entry.actor]), entry.value])))
        loaded.set(true)
      })
    cleanup(() => {
      current = false
    })
  })
  const pending = computed(() =>
    JSON.stringify(
      c
        .list()
        .filter((s) => s.has_pending_question && s.created_at)
        .map((s) => [s.id, s.created_at, s.updated_at]),
    ),
  )
  effect(() => {
    const origin = c.base(),
      questions = pending()
    approvals.set(new Set())
    if (!origin || !c.owner?.() || c.connecting() || questions === "[]") return
    let live = true
    const current = () => live && c.base() === origin && c.owner() && !c.connecting() && pending() === questions
    untracked(
      () =>
        void readSupervisorApprovals(projectClient(origin, current))
          .then((rows) => {
            if (current()) approvals.set(new Set(rows.map((s) => JSON.stringify([s.session_id, s.created_at]))))
          })
          .catch(() => {}),
    )
    cleanup(() => {
      live = false
    })
  })
  effect(() => {
    const rows = c.list(),
      selected = c.selected(),
      origin = c.base(),
      persist = canPersist()
    const viewed = !c.loading?.() && c.info?.() != null && (!c.panel?.() || c.panel?.() === "session")
    if (!origin || !loaded() || c.connecting()) return
    const next = new Map(untracked(data))
    let changed = false
    for (const row of rows) {
      const id = key(row),
        old = next.get(id)
      const reading =
        selected === row.id && viewed && (!row.created_at || !c.info()?.created || row.created_at === c.info()?.created)
      const running = active(row)
      if (!reading && !running) continue
      const at = reading ? Math.max(timestamp(row), old?.at ?? 0) : (old?.at ?? 0)
      const count = reading ? Math.max(row.message_count ?? 0, old?.count ?? 0) : (old?.count ?? 0)
      if (old && old.at === at && old.count === count && old.pending === running) continue
      const value = { at, count, pending: running }
      next.set(id, value)
      changed = true
      if (persist && row.created_at) void receipts.put({ origin, resource: row.id, actor: row.created_at }, value)
    }
    if (changed) data.set(next)
  })
  effect(() => {
    if (
      !c.base() ||
      c.connecting() ||
      c.list().length > 60 ||
      !c.list().some((s) => active(s) || s.has_pending_question)
    )
      return
    const timer = setInterval(() => {
      if (!c.busy() && !c.connecting()) void c.refreshList()
    }, 15000)
    cleanup(() => clearInterval(timer))
  })
  const status = (s: SessionItem): Kind | null => {
    if (approvals().has(key(s))) return "approval"
    if (active(s)) return "running"
    const seen = data().get(key(s))
    if (
      loaded() &&
      s.id !== c.selected() &&
      (seen?.pending ||
        ((s.message_count ?? 0) > 0 && (!seen || s.message_count! > seen.count || timestamp(s) > seen.at)))
    )
      return "unread"
    return null
  }
  const available = computed(() => {
    const counts = { approval: 0, running: 0, unread: 0 }
    for (const row of c.list()) {
      const category = status(row)
      if (category && row.id !== "bamboo-default-supervisor") counts[category]++
    }
    return categories.filter((category) => counts[category] > 0).map((kind) => ({ kind, count: counts[kind] }))
  })
  effect(() => {
    if (filter() && !available().some((x) => x.kind === filter())) filter.set(null)
  })
  const selected = () => (available().some((x) => x.kind === filter()) ? filter() : null)
  return { filter, selected, status, available }
}

export function ActivityFilters(p: { model: ReturnType<typeof createSessionActivity>; reset: () => void }) {
  const m = p.model
  return (
    <If when={!!m.available().length}>
      <View class="flex-row flex-wrap gap-1 px-3 pt-2">
        <Each of={m.available()} key={(item) => item.kind}>
          {(item) => (
            <View
              testID={"activity-" + item().kind}
              accessible
              focusable
              role="button"
              accessibilityLabel={label(item().kind) + " " + item().count}
              accessibilityState={{ selected: m.selected() === item().kind }}
              onPress={() => {
                m.filter.set(m.selected() === item().kind ? null : item().kind)
                p.reset()
              }}
              class={
                m.selected() === item().kind
                  ? "h-7 flex-row items-center gap-1 rounded-lg bg-accent px-2"
                  : "h-7 flex-row items-center gap-1 rounded-lg px-2 hover:bg-accent"
              }
            >
              <View
                class={
                  item().kind === "approval"
                    ? "size-1.5 rounded-full bg-destructive"
                    : item().kind === "running"
                      ? "size-1.5 rounded-full bg-primary"
                      : "size-1.5 rounded-full bg-muted-foreground"
                }
              />
              <Text class="text-xs text-foreground">{label(item().kind) + " " + item().count}</Text>
            </View>
          )}
        </Each>
      </View>
    </If>
  )
}
