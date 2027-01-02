import { localize as l, text as tr } from "./preferences"
import { cleanup, computed, effect, signal, Text, untracked, View } from "nsh"
import { Button } from "../lotus-kit"
import { localRecords } from "./LocalRecovery"
import { active, eligible, marker, observed, quietSchedule, sameMarker, unread, type Marker } from "./SessionInbox"
import { nativeProfileScope, profileVisit } from "./ProfileIdentity"
import { isBundledEngine, sameAuthorization } from "./Transport"
import { projectClient } from "./ProjectService"
import { readSupervisorApprovals } from "./SupervisorInbox"
import type { SessionItem } from "./BambooChat"
import type { Conversation } from "./conversation"

const receipts = localRecords(
  "lotus.session.read.v1",
  2000,
  120 * 24 * 60 * 60 * 1000,
  (x): x is Marker => {
    const m = x as Marker
    return (
      !!m && Number.isSafeInteger(m.count) && m.count >= 0 && Number.isFinite(m.at) && typeof m.pending === "boolean" &&
      [m.run, m.observedRun].every(id => id === undefined || (typeof id === "string" && id.length <= 256)) &&
      [m.read, m.observed].every(time => time === undefined || (typeof time === "string" && Number.isFinite(Date.parse(time))))
    )
  },
  1024 * 1024,
)
const key = (s: SessionItem) => JSON.stringify([s.id, s.created_at ?? ""])
const categories = ["approval", "running", "unread"] as const
type Kind = (typeof categories)[number]
const label = (kind: Kind) =>
  ({
    approval: tr("status_approval_required"),
    running: tr("running_1f0eb99b"),
    unread: l("未读", "Unread", "未讀", "未読", "Non lus", "अपठित"),
  })[kind]
export function createSessionActivity(c: Conversation) {
  const filter = signal<Kind | null>(null),
    data = signal(new Map<string, Marker>()),
    loaded = signal(false)
  const approvals = signal(new Set<string>())
  const writing = signal(false), failed = signal(false)
  const profile = () => nativeProfileScope(c.base())
  const actor = (s: SessionItem) => (profile() ? profile() + ":" : "") +
    (s.created_at ?? "") + (s.root_mode_birth_token ? ":" + s.root_mode_birth_token : "")
  const identity = (s: SessionItem) => JSON.stringify([s.id, actor(s)])
  const canPersist = () => c.localRecovery?.() === true && (!isBundledEngine(c.base()) || !!profile())
  let generation = 0
  effect(() => {
    const origin = c.base(), persist = canPersist(), version = ++generation
    profileVisit(origin)
    writing.set(false)
    failed.set(false)
    filter.set(null)
    data.set(new Map())
    loaded.set(!origin || !persist)
    if (origin && persist)
      void receipts.list(origin).then((saved) => {
        if (version !== generation) return
        data.set(new Map((saved ?? []).map((entry) => [JSON.stringify([entry.resource, entry.actor]), entry.value])))
        loaded.set(true)
      })
    cleanup(() => {
      generation++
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
    const origin = c.base(), visit = profileVisit(origin), sameAccount = sameAuthorization(origin),
      questions = pending()
    approvals.set(new Set())
    if (!origin || !c.owner?.() || c.connecting() || questions === "[]") return
    let live = true
    const current = () => live && c.base() === origin && c.owner() && !c.connecting() && pending() === questions &&
      sameAccount() && (!visit || visit.current())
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
      const id = identity(row),
        old = next.get(id)
      const reading =
        selected === row.id && viewed && (!row.created_at || !c.info()?.created || row.created_at === c.info()?.created)
      const retired = !reading && observed(row, old) && quietSchedule(row)
      if (!reading && !active(row) && !retired) continue
      // Retiring a successful run removes its shortcut without marking its history read.
      const value = retired && !old?.count && !old?.at && !old?.run ? undefined : marker(row, old, reading)
      if (value === old) continue
      if (value) next.set(id, value)
      else next.delete(id)
      changed = true
      if (persist && row.created_at) {
        const scope = { origin, resource: row.id, actor: actor(row) }
        if (!retired) void receipts.put(scope, value)
        else void receipts.retain([{ scope, value }], saved => saved.some(entry => entry.origin === origin &&
          entry.resource === row.id && entry.actor === scope.actor && sameMarker(entry.value, old)))
      }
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
    if (loaded() && s.id !== c.selected() && unread(s, data().get(identity(s))))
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
  const completed = computed(() => {
    const rows = c.list(), ids = new Set<string>(), ambiguous = new Set<string>()
    if (!c.base() || c.connecting() || !loaded()) return []
    for (const s of rows) {
      if (ids.has(s.id)) ambiguous.add(s.id)
      ids.add(s.id)
    }
    return rows.filter(s => !ambiguous.has(s.id) && status(s) === "unread" && eligible(s, data().get(identity(s))))
  })
  async function markRead() {
    const rows = completed()
    if (writing() || !rows.length) return
    const origin = c.base(), visit = profileVisit(origin), version = generation
    const account = sameAuthorization(origin), persist = canPersist()
    const current = () => version === generation && c.base() === origin && account() &&
      (!visit || visit.current()) && canPersist() === persist && !c.connecting()
    const revision = (s: SessionItem) => JSON.stringify([identity(s), s.project_id, s.created_by_schedule_id, s.schedule_run_id,
      s.updated_at, s.last_activity_at, s.message_count, s.last_run_status])
    const entries = rows.map(s => ({
      scope: { origin, resource: s.id, actor: actor(s) },
      id: identity(s), revision: revision(s), value: marker(s, data().get(identity(s)), true),
    }))
    // Evaluate again inside the local writer queue and after the storage call.
    // A newer completion must still require its own acknowledgement.
    const matches = () => {
      if (!current()) return false
      const latest = new Set(completed().map(revision))
      return entries.every(e => latest.has(e.revision))
    }
    writing.set(true)
    failed.set(false)
    try {
      const changed = new Map<string, Marker>()
      const result = persist ? await receipts.retain(entries, saved => {
        if (!matches()) return false
        const latest = new Map(saved.filter(r => r.origin === origin).map(r => [JSON.stringify([r.resource, r.actor]), r.value]))
        for (const entry of entries) {
          const stored = latest.get(entry.id)
          if (stored && !sameMarker(stored, data().get(entry.id))) changed.set(entry.id, stored)
        }
        return !changed.size
      }) : "saved"
      if (!matches()) return
      if (result === "stale" && changed.size) {
        data.set(new Map([...data(), ...changed]))
        return
      }
      if (result !== "saved") {
        failed.set(true)
        return
      }
      const next = new Map(data())
      for (const entry of entries) next.set(entry.id, entry.value)
      data.set(next)
    } finally {
      if (version === generation) writing.set(false)
    }
  }
  return { filter, selected, status, available, completed, markRead, writing, failed }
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
        <If when={m.completed().length > 0}>
          <Button id="mark-completed-read" compact disabled={m.writing()} onPress={() => void m.markRead()}
            label={tr("discussion_mark_read") + " " + m.completed().length} />
          <If when={m.failed()}>
            <Text class="text-xs text-destructive">
              {l("已读状态未保存", "Read status not saved", "已讀狀態未儲存", "既読を保存できませんでした",
                "Lecture non enregistrée", "पढ़ने की स्थिति सहेजी नहीं गई")}
            </Text>
          </If>
        </If>
      </View>
    </If>
  )
}
