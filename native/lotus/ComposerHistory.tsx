import { cleanup, computed, effect, signal, View } from "nsh"
import { hint, Icon, Menu, type Choice } from "../lotus-kit"
import { compareRfc3339Instants } from "../../src/shared/utils/compareRfc3339Instants"
import { history } from "./BambooChat"
import type { Conversation } from "./conversation"
import { prependHistory, type TranscriptRow } from "./messageProjection"
import { text as tr } from "./preferences"

const limit = 20
export function sentMessages(rows: readonly TranscriptRow[], created?: string, scheduled = false) {
  const sent: TranscriptRow[] = []
  for (let index = rows.length - 1; index >= 0 && sent.length < limit; index--) {
    const row = rows[index]
    if (row.role !== "user" || row.delivered || row.isError || !row.content.trim()) continue
    if (!row.submittedByUser && (scheduled || (created && compareRfc3339Instants(row.created_at, created) < 0)))
      continue
    sent.push(row)
  }
  return sent
}

export function ComposerHistory(p: { chat: Conversation; focus: () => void }) {
  const c = p.chat
  const open = signal(false),
    earlier = signal<TranscriptRow[]>([]),
    state = signal<"reading" | "failed" | null>(null)
  let version = 0
  const scope = computed(() => JSON.stringify([c.base(), c.selected(), c.info()?.created, c.info()?.birth]))
  const include = (rows: TranscriptRow[]) => sentMessages(rows, c.info()?.created, c.info()?.scheduled)
  const recent = computed(() => include(c.rows()))
  const items = computed(() => {
    const rows = recent()
    const seen = new Set(rows.map((row) => JSON.stringify([row.id, row.historyIndex])))
    return [...rows, ...earlier().filter((row) => !seen.has(JSON.stringify([row.id, row.historyIndex])))].slice(
      0,
      limit,
    )
  })
  effect(() => {
    scope()
    version++
    open.set(false)
    earlier.set([])
    state.set(null)
  })
  cleanup(() => {
    version++
  })
  async function prefix() {
    const epoch = ++version
    const ref = { base: c.base(), session: c.selected() }
    let page = c.lines()
    const left = limit - recent().length
    const prior: TranscriptRow[] = []
    if (!ref.session || left <= 0 || !page.window?.before) return
    state.set("reading")
    try {
      while (prior.length < left && page.window?.before && version === epoch) {
        const cursor = page.window.before
        const older = await history(ref, cursor)
        if (epoch !== version) return
        page = prependHistory(page, older, cursor)
        prior.push(...include(older.messages))
        earlier.set(prior.slice(0, left))
      }
      if (version === epoch) state.set(null)
    } catch {
      if (version === epoch) state.set("failed")
    }
  }
  const options = computed<Choice[]>(() => {
    const entries: Choice[] = items().map((row, index) => {
      const text = row.content.trim()
      return { id: "entry-" + index, label: text.length > 180 ? text.slice(0, 180) + "…" : text }
    })
    if (c.canRestore?.()) entries.unshift({ id: "restore", label: tr("composer_restore_previous_draft") })
    if (state())
      entries.push({
        id: "status",
        label: state() === "reading" ? tr("loading_earlier_messages") : tr("load_earlier_messages_failed"),
        disabled: true,
      })
    return entries.length ? entries : [{ id: "empty", label: tr("composer_empty_sent_text_history"), disabled: true }]
  })
  return (
    <Menu
      id="history"
      open={open()}
      setOpen={(value) => {
        open.set(value)
        if (value) void prefix()
        else {
          version++
          state.set(null)
        }
      }}
      placement="top"
      width={320}
      label={tr("composer_sent_text_history")}
      trigger={
        <View
          testID="sent"
          disabled={c.busy() || c.connecting() || c.retention?.editingBlocked()}
          role="button"
          focusable
          accessible
          accessibilityLabel={tr("composer_sent_text_history")}
          class="size-8 items-center justify-center rounded-lg hover:bg-accent"
          tooltip={hint(tr("composer_sent_text_history"), open())}
        >
          <Icon name="history" />
        </View>
      }
      options={options()}
      choose={(id) => {
        if (c.busy() || c.connecting() || c.retention?.editingBlocked()) return
        if (id === "restore" && c.canRestore()) c.recall()
        else if (id.startsWith("entry-")) {
          const value = items()[Number(id.slice(6))]?.content
          if (!value) return
          c.recall(value)
        } else return
        queueMicrotask(p.focus)
      }}
    />
  )
}
