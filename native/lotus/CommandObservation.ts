import { localize as l, text as tr } from "./preferences"
import { runtimeNoticeFromMetadata } from "../../src/lib/chat/runtimeNotices"
import {
  readBackgroundCommandSnapshot,
  validCommandHandle,
  validBackgroundCommandIdentity,
  type BackgroundCommandRef,
} from "../../src/services/chat/backgroundCommandProtocol"
import { request, sessionURL, type Connection, type SessionSnapshot } from "./BambooSession"
import { jsonBody, safeId } from "./WorkbenchParts"
import type { TranscriptRow } from "./messageProjection"

export function commandNotice(row?: TranscriptRow) {
  return row?.role === "assistant" ? (row.runtimeNotice ?? runtimeNoticeFromMetadata(undefined, row.content)) : null
}

// A suspended wait is a different resource from the current model run.
export function commandWait(info: SessionSnapshot | null, rows: TranscriptRow[]) {
  if (
    !info ||
    info.localText ||
    info.running ||
    info.waiting ||
    info.lastRunStatus !== "suspended" ||
    (info.activity && info.activity !== "waiting_bash")
  )
    return null
  const notice = commandNotice(rows.at(-1))
  return notice?.runtimeKind === "background_exec_wait" ? notice : null
}

export function canCancelCommand(id?: string) {
  return validCommandHandle(id)
}
export async function cancelCommand(ref: Connection, handle: string) {
  if (!canCancelCommand(handle)) throw Error(tr("background_command_status_unconfirmed"))
  const res = await request(sessionURL(ref) + "/background-command-wait/cancel", jsonBody({ exec_session_id: handle }))
  const receipt = await res.json()
  if (receipt?.status !== "cancelled" || receipt?.exec_session_id !== handle)
    throw Error(
      l(
        "未确认后台命令已停止，请刷新状态",
        "Couldn’t confirm the background command stopped. Refresh its status.",
        "尚未確認背景命令已停止，請重新整理狀態。",
        "バックグラウンドコマンドの停止を確認できません。状態を更新してください。",
        "Impossible de confirmer l’arrêt de la commande en arrière-plan. Actualisez son état.",
        "बैकग्राउंड कमांड रुकने की पुष्टि नहीं हुई। स्थिति रीफ़्रेश करें।",
      ),
    )
}

export async function commandSnapshot(base: string, ref: BackgroundCommandRef, signal: AbortSignal) {
  if (!validBackgroundCommandIdentity(ref.commandId, ref.runId) || !Number.isFinite(Date.parse(ref.createdAt)))
    throw Error(tr("background_command_status_unconfirmed"))
  const url =
    sessionURL({ base, session: ref.sessionId }) +
    "/runs/" +
    safeId(ref.runId) +
    "/background-commands/" +
    safeId(ref.commandId)
  const raw = await request(url, {
    signal: AbortSignal.any([signal, AbortSignal.timeout(12000)]),
    cache: "no-store",
    headers: { "Bamboo-Session-Created-At": ref.createdAt },
  })
  return readBackgroundCommandSnapshot(await raw.json(), ref)
}
