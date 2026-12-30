import {
  lessonEndpoint, lessonReceipt, lessonSources, type Decision, type LessonSource, type Receipt,
} from "../../src/services/chat/lessonCorrectionProtocol"
import { request } from "./BambooSession"
import type { InteractiveConversation } from "./ChatView"
import { messageOperations, type Source } from "./MessageOperations"
import type { TranscriptRow } from "./messageProjection"
import { nativeProfileScope } from "./ProfileIdentity"
import { checkOwner } from "./settingsCatalog"

function pathId(value: string) {
  return !!value && value.trim() === value && value !== "." && value !== ".."
}

// Opening a menu must not fetch lesson metadata. Bind only a unique, persisted
// reply to the current profile, actor, project and confirmed root permissions.
export function lessonVisit(c: InteractiveConversation, origin: Source | null, row: TranscriptRow) {
  if (!origin || !c.owner?.() || !pathId(origin.session) || !pathId(row.id) ||
    row.role !== "assistant" || row.historyIndex === undefined || row.runtimeNotice || !row.content.trim()) return
  const info = c.info(), state = c.lines()
  if (!info?.editable || !info.rootMode || !info.permission || !info.created || info.localText ||
    info.lastRunStatus === "suspended" || !info.executionAllowed || !info.mode ||
    !state.window || state.window.ids.indexOf(row.id) < 0 ||
    state.window.ids.indexOf(row.id) !== state.window.ids.lastIndexOf(row.id) ||
    !state.history.some((m) => m.role === "assistant" && !m.runtimeNotice && m.id === row.id &&
      m.historyIndex === row.historyIndex && m.created_at === row.created_at && m.content === row.content)) return
  return {
    ...origin, profile: nativeProfileScope(origin.base), message: row.id, text: row.content,
    service: c.capabilities?.(), authority: info.expectedRootMode?.tool_authority_revision,
    index: row.historyIndex, timestamp: row.created_at, created: info.created,
    project: info.projectId ?? "", workspace: info.workspace, permission: info.permission,
    mode: info.mode, epoch: info.rootMode.epoch, birth: info.rootMode.birth,
  }
}
export type LessonVisit = NonNullable<ReturnType<typeof lessonVisit>>

export function sameVisit(expected: LessonVisit, current: LessonVisit | undefined) {
  return !!current && (Object.keys(expected) as (keyof LessonVisit)[]).every((key) => expected[key] === current[key])
}

export type LessonRow = { item: LessonSource; index: number; result?: Receipt }
export type Choice = { row: LessonRow; action: Decision }

export function eligible(row: LessonRow, action: Decision) {
  if (row.result && row.result !== "pending") return false
  return action === "withdraw" ? row.item.can_withdraw : row.item.can_skip && !row.item.pending && !row.result
}

function check(ok: unknown): asserts ok {
  if (!ok) throw Error("Unconfirmed lesson")
}

export function lessonService(visit: LessonVisit, current: () => boolean) {
  const url = visit.base + "/api/v1/" + lessonEndpoint(visit.session, visit.message)
  async function verify() {
    const session = await messageOperations(visit, current).verify()
    check(current() && session.created_at === visit.created && session.chat_transport !== "local-jsonl" &&
      session.root_tool_authority_revision === visit.authority &&
      (session.root_session_id ?? visit.session) === visit.session && session.last_run_status !== "suspended" &&
      (session.project_id ?? "") === visit.project && (session.workspace_path ?? "") === visit.workspace &&
      session.permission_mode === visit.permission && session.root_mode_transition_epoch === visit.epoch &&
      session.thinking_mode === visit.mode && session.root_orchestration_only === (visit.mode === "ultra"))
  }
  async function sources(signal: AbortSignal) {
    check(current())
    const response = await request(url, {
      headers: { "Cache-Control": "no-store" }, signal: AbortSignal.any([signal, AbortSignal.timeout(12000)]),
    })
    const items = lessonSources(await response.json())
    check(current() && items.every((item) => item.scope === "global" || !!visit.project))
    return items
  }
  async function read(signal: AbortSignal) {
    check(current() && await checkOwner(visit.base) && current())
    await verify()
    return sources(signal)
  }
  async function apply({ row, action }: Choice, signal: AbortSignal, submitting: () => void) {
    check(current() && eligible(row, action) && await checkOwner(visit.base))
    const { item } = row
    // Another client may have changed the source or its allowed actions since
    // the user read the explanation. Never broaden the confirmed scope.
    const fresh = (await sources(signal)).find((entry) => entry.target === item.target)
    const retry = row.result === "pending" || item.pending
    check(current() && fresh && fresh.scope === item.scope && fresh.id === item.id && fresh.title === item.title &&
      fresh.pending === retry && fresh.can_skip === (!retry && item.can_skip) &&
      fresh.can_withdraw === item.can_withdraw)
    // Activity and tool authority can change while the list is in flight.
    await verify()
    check(current())
    submitting()
    const response = await request(url, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ target: item.target, action }),
    }, 20000)
    return lessonReceipt(await response.json(), action)
  }
  return { read, apply }
}
