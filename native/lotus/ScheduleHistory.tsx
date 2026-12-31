import { cleanup, effect, Scroll, signal, Text, View } from "nsh"
import { Button, DialogFrame, IconButton, typography } from "../lotus-kit"
import { loadRuns, type ScheduleRun } from "./CatalogService"
import { readSession, matchesLifetime, type Connection, type SessionSnapshot } from "./BambooSession"
import { readHistory } from "./ConversationHistory"
import { isLocalTextChatId } from "./LocalChat"
import { ensure, safeId } from "./ProjectService"
import { ownerGuard } from "./settingsCatalog"
import type { Conversation } from "./conversation"
import { text as t } from "./preferences"
import { catalog } from "./locales/catalog"

const states = {
  queued: "queued_d6f766f2", running: "running_1f0eb99b", success: "successful_053461ce",
  failed: "failed_28384d7a", skipped: "skipped_71e95b28", missed: "missed_67330e9d", cancelled: "cancelled_a37778f1",
} as const
const id = (s: unknown): s is string => safeId(s) && s.trim() === s && !/[\p{Cc}\p{Cs}]/u.test(s)
const eligible = (s?: SessionSnapshot | null) => s?.dialogueRoot && !s.localText && id(s.scheduleId) &&
  s.created && Number.isFinite(Date.parse(s.created))

export function scheduledRoot(c: Conversation) {
  return !!(c.owner() && c.selected() && c.selected() !== "bamboo-default-supervisor" && eligible(c.info()))
}

function canOpen(run: ScheduleRun, runs: ScheduleRun[]) {
  if (!id(run.session) || isLocalTextChatId(run.session) || run.session === "bamboo-default-supervisor" ||
    !Object.hasOwn(states, run.code)) return false
  return run.message === undefined || (id(run.message) &&
    runs.filter(r => r.session === run.session && r.message === run.message).length === 1)
}

// Only an explicit jump scans history. Check every page for duplicate ids
// without retaining the transcript of another session or changing the draft.
async function taskIndex(ref: Connection, message: string, current: () => boolean) {
  let before: string | undefined, end: number | undefined, index: number | undefined
  do {
    const page = await readHistory(ref, before)
    const w = page.window
    ensure(current() && w && (end === undefined || w.start + w.ids.length === end) && (!before || w.ids.length))
    const slot = w.ids.indexOf(message)
    if (slot >= 0) {
      ensure(index === undefined && w.ids.lastIndexOf(message) === slot)
      index = w.start + slot
      ensure(page.messages.some(m => m.id === message && m.role === "user" && m.historyIndex === index))
    }
    before = w.before ?? undefined
    end = w.start
  } while (before)
  ensure(index !== undefined)
  return index
}

export function ScheduleHistory(p: { chat: Conversation; close: () => void }) {
  const c = p.chat, base = c.base(), source = c.info()!, selected = c.selected(), schedule = source.scheduleId!
  const { authorized } = c.sidebarView(selected)
  const runs = signal<ScheduleRun[]>([]), busy = signal(false), failed = signal(""), limit = signal(15)
  let live = true
  const current = () => live && authorized() && scheduledRoot(c) && c.selected() === selected &&
    c.info()?.scheduleId === schedule && c.info()?.projectId === source.projectId && matchesLifetime(source, c.info()!)
  const owner = ownerGuard(base, current)
  function close() {
    live = false
    p.close()
  }
  cleanup(() => { live = false })
  effect(() => { if (live && !current()) close() })
  function verify(session: string, target: SessionSnapshot) {
    const rows = c.list().filter(s => s.id === session)
    ensure(current() && eligible(target) && target.scheduleId === schedule && target.projectId === source.projectId &&
      (session !== selected || matchesLifetime(source, target)) && rows.length <= 1)
    if (rows.length) {
      const row = rows[0]
      ensure(row.created_at === target.created && row.created_by_schedule_id === schedule &&
        (row.project_id ?? "") === source.projectId && row.kind === "root" && !row.parent_session_id)
    }
  }
  async function inspect(run?: ScheduleRun) {
    if (busy() || !current()) return
    busy.set(true)
    failed.set("")
    try {
      ensure(await owner())
      const records = await loadRuns(base, schedule)
      ensure(current())
      if (!run) {
        ensure(await owner())
        runs.set(records)
        return
      }
      const updated = records.find(r => r.id === run.id)
      ensure(updated && canOpen(updated, records) && updated.session === run.session &&
        updated.time === run.time && updated.message === run.message && run.session)
      const ref = { base, session: run.session }
      const target = await readSession(ref)
      verify(ref.session, target)
      const index = run.message ? await taskIndex(ref, run.message, current) : undefined
      if (index !== undefined) {
        const latest = await readSession(ref)
        verify(ref.session, latest)
        ensure(matchesLifetime(target, latest))
      }
      ensure(await owner())
      verify(ref.session, target)
      ensure(!c.busy() && !c.loading() && !c.peerLocked())
      close()
      c.select(ref.session)
      if (run.message && index !== undefined && c.selected() === ref.session)
        c.searchJump.set({ session: ref.session, message: run.message, scheduled: {
          schedule, project: target.projectId, birth: target.birth, created: target.created!, index,
        } })
    } catch {
      if (live) {
        runs.set([])
        failed.set(run ? t("session_content_search_message_unavailable") : catalog("retry"))
      }
    } finally {
      if (live) busy.set(false)
    }
  }
  void inspect()
  return (
    <DialogFrame title={t("schedule_history")} onDismiss={close}>
      <View class="flex-row items-center justify-between gap-2">
        <Text class={typography.subtitle}>{t("schedule_history")}</Text>
        <IconButton id="schedule-history-close" icon="close" label={t("close_3fd47edc")} onPress={close} />
      </View>
      <If when={busy()}><Text class={typography.muted}>{t("loading_run_history_0ea0960f")}</Text></If>
      <If when={!!failed()}>
        <Text testID="schedule-history-error" class={typography.body}>{failed()}</Text>
        <Button id="schedule-history-retry" label={t("retry_b8784c8d")} onPress={() => void inspect()} />
      </If>
      <If when={!busy() && !failed() && !runs().length}>
        <Text class={typography.muted}>{t("no_runs_yet_6c3df58b")}</Text>
      </If>
      <Scroll class="shrink">
        <Each of={runs().slice(0, limit())} key={r => r.id}>
          {r => (
            <View testID={"schedule-record-" + r().id} class="flex-row flex-wrap items-center justify-between gap-2 py-2">
              <Text class={typography.body}>{new Date(r().time).toLocaleString() + " · " +
                (Object.hasOwn(states, r().code) ? t(states[r().code as keyof typeof states]) : t("unknown_error"))}</Text>
              <If when={canOpen(r(), runs())}>
                <Button id={"schedule-view-" + r().id} compact disabled={busy()}
                  label={t(r().message ? "schedule_view_run" : "schedule_open_session")}
                  onPress={() => void inspect(r())} />
              </If>
            </View>
          )}
        </Each>
        <If when={limit() < runs().length}>
          <Button id="schedule-history-more" compact label={t("project_work_more")} onPress={() => limit.update(n => n + 15)} />
        </If>
      </Scroll>
    </DialogFrame>
  )
}
