import { isLocalTextChatId, loopback } from "./LocalChat"
import { mapTokenBudgetUsage, type TokenUsage } from "../../src/shared/types/tokenUsage"
import { sendRequest } from "./Transport"
export { sendRequest }
import { uiZhCn } from "../../src/shared/i18n/resources/ui-zh-CN"
import { ORDINARY_EFFORTS, type ModelGroup, type OrdinaryEffort, type PickerModelRef } from "./modelEffort"

export interface Connection {
  base: string
  session: string
}
export const validRevision = (etag: string | null): etag is string =>
  Boolean(etag && /^"\d{1,20}"$/.test(etag) && BigInt(etag.slice(1, -1)) <= 18446744073709551615n)

export type PermissionMode = "default" | "auto" | "bypass"
export interface SessionSnapshot {
  localText?: boolean
  canSend: boolean
  running: boolean
  permission: PermissionMode | null
  dispatchInherits?: boolean
  scheduled?: boolean
  activity?: string
  compatibility?: string
  waiting: boolean
  title: string
  workspace: string
  category?: string
  tokenUsage?: TokenUsage
  pinned: boolean
  model: string
  provider?: string
  effort: OrdinaryEffort
  mode: "standard" | "ultra" | null
  etag: string | null
  editable: boolean
  planStatus?: string
  executionAllowed?: boolean
  birth?: string
  rootMode?: { birth: string; epoch: number }
  usage?: {
    total: number
    limit: number
    system: number
    summary: number
    window: number
    thinking: number
    cached: number
  }
  lastRunStatus?: string
  resumeInterrupted?: boolean
  created?: string
  projectId?: string
}
export type SessionEdit =
  | { permission: PermissionMode; inheritanceConfirmed?: boolean }
  | { model: PickerModelRef }
  | { effort: OrdinaryEffort }

export const sessionURL = (connection: Connection) =>
  connection.base + "/api/v1/sessions/" + encodeURIComponent(connection.session)

export async function request(url: string, init?: RequestInit, timeoutMs = 10000) {
  const response = await sendRequest(url, init, timeoutMs)
  if (response.status === 412 || response.status === 409) throw new Error("会话已变更，请核对最新设置后重试")
  if (!response.ok) throw new Error("Bamboo 返回 HTTP " + response.status)
  return response
}

interface Catalog {
  providers: { id: string; display_name: string; enabled: boolean }[]
  models: { reference: PickerModelRef }[]
}

export async function readGroups(connection: Connection): Promise<ModelGroup[]> {
  const result = await request(connection.base + "/v1/bamboo/provider-catalog")
  const catalog: Catalog = await result.json()
  return catalog.providers
    .filter((provider) => provider.enabled)
    .map((provider) => ({
      provider: provider.id,
      label: provider.display_name || provider.id,
      models: [
        ...new Set(catalog.models.filter((m) => m.reference.provider === provider.id).map((m) => m.reference.model)),
      ],
    }))
    .filter((group) => group.models.length > 0)
}

export async function readSession(connection: Connection): Promise<SessionSnapshot> {
  const response = await request(sessionURL(connection))
  const { session } = await response.json()
  if (session?.id !== connection.session) throw new Error("Bamboo 返回了另一个会话")
  const etag = response.headers.get("etag")
  const effort = session.reasoning_effort ?? session.model_ref?.reasoning_effort ?? "auto"
  if (!ORDINARY_EFFORTS.includes(effort)) throw new Error("无法识别会话的推理档位")
  const mode =
    session.thinking_mode === "ultra" && session.root_orchestration_only === true
      ? "ultra"
      : session.thinking_mode === "standard" && session.root_orchestration_only === false
        ? "standard"
        : null
  const rootMode =
    typeof session.root_mode_birth_token === "string" &&
    /^[0-9a-f]{64}$/i.test(session.root_mode_birth_token) &&
    Number.isSafeInteger(session.root_mode_transition_epoch) &&
    session.root_mode_transition_epoch >= 0 &&
    session.kind === "root" &&
    mode
      ? { birth: String(session.root_mode_birth_token), epoch: Number(session.root_mode_transition_epoch) }
      : undefined
  const localText =
    session.chat_transport === "local-jsonl" ||
    (isLocalTextChatId(connection.session) &&
      session.live_model_selection === false &&
      !session.root_mode_birth_token &&
      session.execution_compatibility == null)
  const editable =
    !localText &&
    Boolean(
      validRevision(etag) &&
      (mode === "standard" || (mode === "ultra" && rootMode)) &&
      session.kind === "root" &&
      (session.activity === "idle" || session.activity === "terminal") &&
      session.is_running === false &&
      session.has_pending_question === false &&
      session.has_pending_approval !== true &&
      session.plan_mode?.status !== "awaiting_approval" &&
      session.execution_compatibility?.execution_allowed === true,
    )
  const waiting =
    session.has_pending_question === true ||
    session.has_pending_approval === true ||
    session.plan_mode?.status === "awaiting_approval"
  const running = session.is_running === true
  const canSend =
    !waiting &&
    session.is_running === false &&
    mode !== null &&
    session.kind === "root" &&
    (session.activity === "idle" || session.activity === "terminal") &&
    (localText
      ? loopback(connection.base) &&
        isLocalTextChatId(connection.session) &&
        mode === "standard" &&
        !session.parent_session_id &&
        session.live_model_selection === false &&
        session.permission_mode === "default" &&
        session.execution_compatibility?.execution_allowed !== false
      : session.execution_compatibility?.execution_allowed === true)
  const inheritance = session.supervisor_dispatch_inherits_permission_mode
  const permission =
    !localText &&
    (inheritance === undefined || typeof inheritance === "boolean") &&
    ["default", "bypass", "auto"].includes(session.permission_mode)
      ? session.permission_mode
      : null
  return {
    etag,
    localText,
    mode,
    rootMode,
    planStatus: session.plan_mode?.status,
    executionAllowed: session.execution_compatibility?.execution_allowed === true,
    birth: rootMode?.birth,
    category: typeof session.category === "string" ? session.category : undefined,
    tokenUsage: Number.isSafeInteger(session.token_usage?.total_tokens)
      ? mapTokenBudgetUsage(session.token_usage)
      : undefined,
    usage: Number.isSafeInteger(session.token_usage?.total_tokens)
      ? {
          total: session.token_usage.total_tokens,
          limit: session.token_usage.budget_limit ?? 0,
          system: session.token_usage.system_tokens ?? 0,
          window: session.token_usage.window_tokens ?? 0,
          summary: session.token_usage.summary_tokens ?? 0,
          thinking: session.token_usage.thinking_tokens ?? 0,
          cached: session.token_usage.cache_read_input_tokens ?? 0,
        }
      : undefined,
    lastRunStatus: session.last_run_status,
    resumeInterrupted: session.resume_interrupted === true,
    created: typeof session.created_at === "string" ? session.created_at : undefined,
    projectId: typeof session.project_id === "string" ? session.project_id : "",
    editable: editable && !waiting,
    canSend,
    running,
    waiting,
    permission,
    dispatchInherits: inheritance === true,
    scheduled: !!session.created_by_schedule_id,
    activity: typeof session.activity === "string" ? session.activity : undefined,
    compatibility:
      typeof session.execution_compatibility?.status === "string" ? session.execution_compatibility.status : undefined,
    title: session.title ?? "",
    workspace: session.workspace_path ?? "",
    pinned: session.pinned === true,
    effort,
    model: session.model_ref?.model ?? session.model ?? "",
    provider: session.model_ref?.provider ?? session.provider,
  }
}

export type SessionLifetime = Pick<SessionSnapshot, "birth" | "created">
export function matchesLifetime(expected: SessionLifetime, next: SessionLifetime) {
  return (
    (expected.birth === undefined || expected.birth === next.birth) &&
    (expected.created === undefined || expected.created === next.created)
  )
}

export async function saveSession(
  connection: Connection,
  seen: SessionSnapshot,
  edit: SessionEdit,
  current: () => boolean = () => true,
) {
  if (!current() || !seen.editable || !validRevision(seen.etag)) throw new Error("当前会话只读")
  const supervisor = connection.session === "bamboo-default-supervisor"
  if ("permission" in edit) {
    if (
      !seen.permission ||
      !["default", "auto", "bypass"].includes(edit.permission) ||
      (edit.permission === "auto" && !!edit.inheritanceConfirmed !== !!seen.dispatchInherits)
    )
      throw new Error("请先核对派发继承范围并确认权限")
    // Inheritance and metadata share a revision. An open selector never
    // authorizes a change to a replacement session or a different scope.
    const before = await readSession(connection)
    if (
      !current() ||
      !before.editable ||
      before.created !== seen.created ||
      before.birth !== seen.birth ||
      before.etag !== seen.etag ||
      before.permission !== seen.permission ||
      before.dispatchInherits !== seen.dispatchInherits
    )
      throw new Error("会话权限或派发继承范围已变更，请重新核对")
  } else {
    const before = await readSession(connection)
    if (!current() || !before.editable || !matchesLifetime(seen, before) || before.etag !== seen.etag)
      throw new Error("会话身份或版本已变化，请重新核对")
  }
  const body =
    "permission" in edit
      ? {
          permission_mode: edit.permission,
          ...(supervisor || seen.dispatchInherits
            ? { expected_supervisor_dispatch_inheritance: !!seen.dispatchInherits }
            : {}),
        }
      : "model" in edit
        ? { model_ref: edit.model }
        : edit.effort === "auto"
          ? { clear_reasoning_effort: true }
          : { reasoning_effort: edit.effort }
  const response = await request(sessionURL(connection), {
    method: "PATCH",
    headers: { "Content-Type": "application/json", "If-Match": seen.etag },
    body: JSON.stringify(body),
  })
  const receiptTag = response.headers.get("etag")
  if ("permission" in edit) {
    const changed = (await response.json().catch(() => null))?.session
    if (
      !current() ||
      changed?.id !== connection.session ||
      changed.permission_mode !== edit.permission ||
      (changed.supervisor_dispatch_inherits_permission_mode ?? false) !== !!seen.dispatchInherits ||
      !validRevision(receiptTag) ||
      BigInt(receiptTag.slice(1, -1)) <= BigInt(seen.etag.slice(1, -1))
    )
      throw new Error("权限变更回执与本次请求不匹配，请刷新核对")
  }
  const fresh = await readSession(connection)
  const matches =
    "permission" in edit
      ? fresh.permission === edit.permission &&
        fresh.dispatchInherits === seen.dispatchInherits &&
        fresh.created === seen.created &&
        fresh.birth === seen.birth &&
        current() &&
        validRevision(fresh.etag) &&
        receiptTag !== null &&
        BigInt(fresh.etag.slice(1, -1)) >= BigInt(receiptTag.slice(1, -1))
      : "model" in edit
        ? fresh.model === edit.model.model && fresh.provider === edit.model.provider
        : fresh.effort === edit.effort
  if (!current() || !matchesLifetime(seen, fresh) || !matches) throw new Error("读取到的会话设置与请求不同")
  return fresh
}

export type SidebarEdit = { title: string } | { pinned: boolean }

export async function editSidebar(
  connection: Connection,
  edit: SidebarEdit,
  expected: SessionLifetime,
  current: () => boolean,
) {
  const before = await readSession(connection)
  if (!current() || !matchesLifetime(expected, before) || !validRevision(before.etag))
    throw new Error("当前会话身份或版本已变化")
  await request(sessionURL(connection), {
    method: "PATCH",
    headers: { "Content-Type": "application/json", "If-Match": before.etag },
    body: JSON.stringify(edit),
  })
  const fresh = await readSession(connection)
  if (
    !current() ||
    !matchesLifetime(before, fresh) ||
    ("title" in edit ? fresh.title !== edit.title : fresh.pinned !== edit.pinned)
  ) {
    throw new Error("会话已更改，请核对最新状态")
  }
  return fresh
}

// A rejected clear and an unconfirmed write have different recovery paths.
// Send once. Only discard the local transcript after reading back the store.
export async function clearMessages(target: Connection, etag: string, verified: (session: unknown) => boolean) {
  const url = sessionURL(target)
  const response = await sendRequest(url + "/clear", { method: "POST", headers: { "If-Match": etag } }).catch(
    () => null,
  )
  if (!response) throw Error(uiZhCn.conversation_clear_unknown)
  const receipt = await response.json().catch(() => null)
  if (response.status === 409) {
    const code = receipt?.error?.code ?? receipt?.code
    if (code === "session_clear_authority_conflict") throw Error(uiZhCn.conversation_clear_authority_conflict)
    if (code === "session_execution_incompatible") throw Error(uiZhCn.conversation_clear_incompatible)
  }
  if ([404, 405, 501].includes(response.status)) throw Error(uiZhCn.conversation_clear_unsupported)
  if (!response.ok || receipt?.success !== true || receipt.session_id !== target.session)
    throw Error(uiZhCn.conversation_clear_unknown)
  try {
    const headers = { "Cache-Control": "no-cache" }
    const { session } = await (await request(url, { headers })).json()
    if (!verified(session)) throw Error(uiZhCn.conversation_clear_readback_failed)
    const history = await (
      await request(target.base + "/api/v1/history/" + encodeURIComponent(target.session), { headers })
    ).json()
    if (
      session?.id === target.session &&
      session.is_running === false &&
      !session.has_pending_question &&
      session.token_usage == null &&
      history?.session_id === target.session &&
      Array.isArray(history.messages) &&
      history.messages.length <= 1 &&
      history.messages.every((m: { role: string }) => m.role === "system") &&
      session.message_count === history.messages.length
    )
      return
  } catch {
    // The server already acknowledged the write. Never repeat it on a read error.
  }
  throw Error(uiZhCn.conversation_clear_readback_failed)
}
