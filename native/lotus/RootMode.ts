import { Storage } from "nsh"
import { readSession, sendRequest, sessionURL, type Connection, type SessionSnapshot } from "./BambooSession"

// A mode switch is a separately versioned operation, never a second chat
// message. Keep the operation durable until Bamboo proves it has settled.
type Operation = { id: string; birth: string; epoch: number; enabled: boolean }
const legacyKey = (ref: Connection) => "lotus.mode.v1." + sessionURL(ref)
const pendingKey = (ref: Connection) =>
  "lotus.mode.v2." + crypto.createHash("sha256").update(legacyKey(ref)).digest("hex")
const active = new Map<string, Promise<SessionSnapshot>>()
const valid = (n: unknown) => typeof n === "number" && Number.isSafeInteger(n) && n >= 0

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
export function operationId(epoch: number) {
  if (!valid(epoch)) throw Error("推理模式版本无效")
  return epoch + ":" + crypto.randomUUID()
}
export function boundId(id: string, epoch: number) {
  return valid(epoch) && id.startsWith(epoch + ":") && uuid.test(id.slice(String(epoch).length + 1))
}
export function settledEpoch(result: any, op: Operation): number | null {
  if (
    !result ||
    result.operation_id !== op.id ||
    result.expected_epoch !== op.epoch ||
    !valid(result.root_tool_authority_revision)
  )
    return null
  const newer = result.status === "fenced_by_successor"
  if (!newer && !["committed", "fenced", "rejected_incompatible"].includes(result.status)) return null
  const enabled = newer ? result.current_enabled : result.enabled_at_completion
  const mode = newer ? result.current_thinking_mode : result.thinking_mode_at_completion
  if (
    typeof enabled !== "boolean" ||
    mode !== (enabled ? "ultra" : "standard") ||
    (result.status === "committed" && enabled !== op.enabled)
  )
    return null
  const epoch = newer ? result.current_epoch : result.resulting_epoch
  return valid(epoch) && (newer ? epoch > op.epoch : epoch === op.epoch + 1) ? epoch : null
}

async function settle(ref: Connection, op: Operation, recovering: boolean): Promise<SessionSnapshot> {
  const path = sessionURL(ref) + "/root-mode-operations/" + encodeURIComponent(op.id)
  const body = JSON.stringify({
    birth_token: op.birth,
    expected_epoch: op.epoch,
    enabled: op.enabled,
    thinking_mode: op.enabled ? "ultra" : "standard",
  })
  const resp = await sendRequest(path + (recovering ? "/recover" : ""), {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body,
  }).catch(() => undefined)
  const result = await resp?.json().catch(() => null)
  // A pre-release client stored bare UUIDs. Only forget such a record
  // after the host explicitly refuses this exact recovery operation.
  if (recovering && uuid.test(op.id) && resp?.status === 400 && result?.error?.code === "invalid_root_mode_operation") {
    const session = await readSession(ref)
    await Storage.removeItem(pendingKey(ref))
    return session
  }
  if (resp?.status === 412 && result?.error?.code === "root_mode_birth_mismatch") {
    await Storage.removeItem(pendingKey(ref))
    throw Error("会话身份已更改，请重新载入会话")
  }
  const epoch = resp?.ok ? settledEpoch(result, op) : null
  if (epoch === null) {
    if (!recovering) return settle(ref, op, true)
    throw Error("推理模式尚未确认，请重新载入会话以恢复")
  }
  const fresh = await readSession(ref)
  if (!fresh.rootMode || fresh.rootMode.birth !== op.birth || fresh.rootMode.epoch < epoch)
    throw Error("无法核对当前推理模式，请重新载入会话")
  await Storage.removeItem(pendingKey(ref))
  if (!recovering && result.status !== "committed") throw Error("服务未接受推理模式变更，已刷新会话")
  return fresh
}
function exclusive(ref: Connection, change?: { proof: NonNullable<SessionSnapshot["rootMode"]>; enabled: boolean }) {
  const key = pendingKey(ref)
  const inFlight = active.get(key)
  if (inFlight) return change ? Promise.reject<SessionSnapshot>(Error("会话有待确认的推理模式")) : inFlight
  const pending = (async () => {
    const stored = await Storage.getItem(key)
    const saved = stored ?? (await Storage.getItem(legacyKey(ref)))
    if (saved !== null) {
      const op: Operation = JSON.parse(saved)
      if (
        !op ||
        typeof op.id !== "string" ||
        (!boundId(op.id, op.epoch) && !uuid.test(op.id)) ||
        typeof op.birth !== "string" ||
        !/^[0-9a-f]{64}$/i.test(op.birth) ||
        !valid(op.epoch) ||
        typeof op.enabled !== "boolean"
      )
        throw Error("推理模式操作记录无效")
      // Copy first. A crash at either step must still leave a recoverable operation.
      if (stored === null) await Storage.setItem(key, saved)
      await Storage.removeItem(legacyKey(ref))
      const state = await settle(ref, op, true)
      if (change) throw Error("已恢复上次操作，请确认模式后重试")
      return state
    }
    if (!change) return readSession(ref)
    const op = { ...change.proof, id: operationId(change.proof.epoch), enabled: change.enabled }
    await Storage.setItem(key, JSON.stringify(op))
    return settle(ref, op, false)
  })().finally(() => active.delete(key))
  active.set(key, pending)
  return pending
}
export const readConfirmedSession = (ref: Connection) => exclusive(ref)
export async function changeRootMode(ref: Connection, seen: SessionSnapshot, enabled: boolean) {
  if (!seen.rootMode || !seen.editable || !seen.mode) throw Error("当前会话不支持切换推理模式")
  const result = await exclusive(ref, { proof: seen.rootMode, enabled })
  if (
    result.birth !== seen.birth ||
    result.created !== seen.created ||
    result.mode !== (enabled ? "ultra" : "standard")
  )
    throw Error("推理模式已变化，请核对会话")
  return result
}
