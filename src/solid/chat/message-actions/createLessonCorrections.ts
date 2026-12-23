import { createMemo, createSignal } from "solid-js"
import { getBackendStorageScope } from "@services/api"
import { applyCorrection, listLessons, type Decision, type LessonSource, type Receipt } from "@services/chat/lessonCorrections"
import { historyMessageId } from "@shared/store/appStore/slices/chatSessionSlice/historyWindow"
import type { MessageTarget } from "./createMessageActions"

type Row = { item: LessonSource; result?: Receipt }
type Selection = { source: Row; decision: Decision }

export function createLessonCorrections(
  current: () => { id: string | null; lifetime?: string },
  project: () => string | null | undefined,
  allowed: (target: MessageTarget) => boolean,
) {
  const origin = createMemo(() => ({ session: current(), project: project() }), {
    equals: (before, after) => before?.session === after.session && before?.project === after.project,
  })
  type Panel = {
    origin: ReturnType<typeof origin>
    backend: string
    target: MessageTarget
    message: string
    rows?: Row[]
    selection?: Selection
    error?: "read" | "write"
    busy?: boolean
  }
  // Solid batches signal writes. Keep a synchronous reference so a second
  // submit in the same event cannot race a selection or a pending request.
  const [panel, publish] = createSignal<Panel | null>(null)
  let latest: Panel | null = null
  function setPanel(next: Panel | null) {
    latest = next
    publish(next)
  }
  const valid = (p: Panel) => p.origin === origin() && p.backend === getBackendStorageScope() && allowed(p.target)
  const visible = () => {
    const p = latest
    return p && valid(p) ? p : null
  }

  function settle(request: Panel, result: Panel) {
    // Another client can start a turn during the request. Clear this panel
    // when it loses authority so it cannot reappear stuck in a busy state.
    if (latest === request) setPanel(valid(request) ? result : null)
  }

  async function open(target: MessageTarget) {
    const session = current().id
    const message = historyMessageId(target.message)
    if (!session || !message || visible()?.busy || !allowed(target)) return
    const p: Panel = { origin: origin(), backend: getBackendStorageScope(), target, message }
    setPanel(p)
    try {
      const rows = (await listLessons(session, message)).map(item => ({ item }))
      settle(p, { ...p, rows })
    } catch {
      settle(p, { ...p, error: "read" })
    }
  }

  function choose(source: Row, decision: Decision) {
    const p = visible()
    if (!p || p.busy || p.error || !p.rows?.includes(source) || source.result === "withdrawn") return
    if (decision === "withdraw" ? !source.item.can_withdraw : !source.item.can_skip || source.item.pending || source.result) return
    setPanel({ ...p, selection: { source, decision } })
  }

  async function confirm() {
    const p = visible()
    const id = p?.origin.session.id
    if (!p?.selection || !id || p.busy || p.error) return
    const { source, decision } = p.selection
    const sending = { ...p, busy: true }
    setPanel(sending)
    try {
      const result = await applyCorrection(id, p.message, source.item.target, decision)
      settle(sending, { ...p, selection: undefined,
        rows: p.rows?.map(row => row === source ? { ...row, result } : row) })
    } catch {
      // A lost response may follow a committed withdrawal. Re-read before another decision.
      settle(sending, { ...p, selection: undefined, error: "write" })
    }
  }

  return {
    open, choose, confirm,
    get panel() { const p = panel(); return p && valid(p) ? p : null },
    back() { const p = visible(); if (p && !p.busy) setPanel({ ...p, selection: undefined }) },
    close() { if (!latest?.busy) setPanel(null) },
  }
}
