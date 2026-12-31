import { isDefaultSupervisor } from "../../src/lib/supervisor"
import { isLocalTextChatId, loopback } from "./LocalChat"
import { mapTokenBudgetUsage, type TokenUsage } from "../../src/shared/types/tokenUsage"
import { sendRequest } from "./Transport"
export { sendRequest }
import { localize, text } from "./preferences"
import { ORDINARY_EFFORTS, type ModelGroup, type OrdinaryEffort, type PickerModelRef } from "./modelEffort"

export interface Connection {
  base: string
  session: string
}
export const validRevision = (etag: string | null): etag is string =>
  Boolean(etag && /^"\d{1,20}"$/.test(etag) && BigInt(etag.slice(1, -1)) <= 18446744073709551615n)

export type PermissionMode = "default" | "auto" | "bypass"
export interface SessionSnapshot {
  dialogueRoot?: boolean
  assistantTitleVersion?: number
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
  expectedRootMode?: { birth_token: string; epoch: number; tool_authority_revision: number }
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

export function bambooStatus(status: number) {
  return (
    localize(
      "Bamboo 返回 HTTP ",
      "Bamboo returned HTTP ",
      "Bamboo 傳回 HTTP ",
      "Bamboo の応答 HTTP ",
      "Bamboo a renvoyé HTTP ",
      "Bamboo ने HTTP स्थिति लौटाई ",
    ) + status
  )
}

export function validSessionBirth(value: unknown): value is string {
  return typeof value === "string" && /^[0-9a-f]{64}$/i.test(value)
}

function responseMessage(status: number) {
  return status === 412 || status === 409
    ? localize(
        "会话已变更，请核对最新设置后重试",
        "The session changed. Check the latest settings and try again.",
        "工作階段已變更，請確認最新設定後再試。",
        "セッションが変更されました。最新の設定を確認して再試行してください。",
        "La session a changé. Vérifiez les paramètres et réessayez.",
        "सत्र बदल गया है। नई सेटिंग जाँचें और फिर कोशिश करें।",
      )
    : bambooStatus(status)
}
export class BambooResponseError extends Error {
  constructor(readonly status: number) {
    super(responseMessage(status))
  }
  translate() {
    return responseMessage(this.status)
  }
}

export async function request(url: string, init?: RequestInit, timeoutMs = 10000) {
  const response = await sendRequest(url, init, timeoutMs)
  if (!response.ok) throw new BambooResponseError(response.status)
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
  if (session?.id !== connection.session)
    throw new Error(
      localize(
        "Bamboo 返回了另一个会话",
        "Bamboo returned a different session.",
        "Bamboo 傳回了其他工作階段。",
        "別のセッションが返されました。",
        "Bamboo a renvoyé une autre session.",
        "Bamboo ने कोई दूसरा सत्र लौटाया।",
      ),
    )
  const etag = response.headers.get("etag")
  const effort = session.reasoning_effort ?? session.model_ref?.reasoning_effort ?? "auto"
  if (!ORDINARY_EFFORTS.includes(effort))
    throw new Error(
      localize(
        "无法识别会话的推理档位",
        "Unknown reasoning effort for this session.",
        "無法辨識此工作階段的推理等級。",
        "このセッションの推論レベルを認識できません。",
        "Niveau de raisonnement inconnu pour cette session.",
        "इस सत्र का तर्क स्तर पहचाना नहीं गया।",
      ),
    )
  const mode =
    session.thinking_mode === "ultra" && session.root_orchestration_only === true
      ? "ultra"
      : session.thinking_mode === "standard" && session.root_orchestration_only === false
        ? "standard"
        : null
  const rootMode =
    validSessionBirth(session.root_mode_birth_token) &&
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
  const dialogueRoot = session.kind === "root" && !session.parent_session_id &&
    (!session.root_session_id || session.root_session_id === connection.session)
  return {
    etag,
    dialogueRoot,
    assistantTitleVersion: dialogueRoot && !session.project_id &&
      isDefaultSupervisor({ id: session.id, kind: session.kind, parentSessionId: session.parent_session_id })
      ? session.title_version == null ? 0 : Number.isSafeInteger(session.title_version) ? session.title_version : -1
      : undefined,
    localText,
    mode,
    rootMode,
    expectedRootMode:
      rootMode && Number.isSafeInteger(session.root_tool_authority_revision) && session.root_tool_authority_revision >= 0
        ? { birth_token: rootMode.birth, epoch: rootMode.epoch, tool_authority_revision: session.root_tool_authority_revision }
        : undefined,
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
  return expected.birth === next.birth && expected.created === next.created
}

export async function saveSession(
  connection: Connection,
  seen: SessionSnapshot,
  edit: SessionEdit,
  current: () => boolean = () => true,
) {
  if (!current() || !seen.editable || !validRevision(seen.etag))
    throw new Error(
      localize(
        "当前会话只读",
        "This session is read-only.",
        "目前的工作階段為唯讀。",
        "このセッションは読み取り専用です。",
        "Cette session est en lecture seule.",
        "यह सत्र केवल पढ़ने के लिए है।",
      ),
    )
  const supervisor = connection.session === "bamboo-default-supervisor"
  if ("permission" in edit) {
    if (
      !seen.permission ||
      !["default", "auto", "bypass"].includes(edit.permission) ||
      (edit.permission === "auto" && !!edit.inheritanceConfirmed !== !!seen.dispatchInherits)
    )
      throw new Error(
        localize(
          "请先核对派发继承范围并确认权限",
          "Review the dispatch scope and confirm the permissions first.",
          "請先核對派送繼承範圍並確認權限。",
          "先に委任時の継承範囲と権限を確認してください。",
          "Vérifiez la portée de l’héritage et confirmez les autorisations.",
          "पहले सौंपे गए कार्य का दायरा जाँचें और अनुमतियों की पुष्टि करें।",
        ),
      )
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
      throw new Error(
        localize(
          "会话权限或派发继承范围已变更，请重新核对",
          "Permissions or dispatch inheritance changed. Review them again.",
          "工作階段權限或派送繼承範圍已變更，請重新確認。",
          "権限または委任時の継承範囲が変わりました。再度確認してください。",
          "Les autorisations ou leur portée ont changé. Vérifiez-les à nouveau.",
          "अनुमतियाँ या उनका दायरा बदल गया है। दोबारा जाँचें।",
        ),
      )
  } else {
    const before = await readSession(connection)
    if (!current() || !before.editable || !matchesLifetime(seen, before) || before.etag !== seen.etag)
      throw new Error(
        localize(
          "会话身份或版本已变化，请重新核对",
          "The session identity or version changed. Check again.",
          "工作階段身分或版本已變更，請重新確認。",
          "セッションの識別情報またはバージョンが変わりました。再度確認してください。",
          "L’identité ou la version de la session a changé. Vérifiez à nouveau.",
          "सत्र की पहचान या संस्करण बदल गया है। फिर से जाँचें।",
        ),
      )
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
      throw new Error(
        localize(
          "权限变更回执与本次请求不匹配，请刷新核对",
          "The permission receipt differs from the request. Refresh and check again.",
          "權限變更回覆與要求不符，請重新整理後確認。",
          "権限変更の応答が要求と一致しません。更新して確認してください。",
          "La réponse diffère de la demande de modification. Actualisez et vérifiez.",
          "अनुमति में बदलाव की पुष्टि अनुरोध से मेल नहीं खाती। रीफ़्रेश करके जाँचें।",
        ),
      )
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
  if (!current() || !matchesLifetime(seen, fresh) || !matches)
    throw new Error(
      localize(
        "读取到的会话设置与请求不同",
        "The current settings differ from the request.",
        "讀取到的工作階段設定與要求不符。",
        "読み取った設定が要求と一致しません。",
        "Les paramètres lus diffèrent de la demande.",
        "मौजूदा सेटिंग अनुरोध से अलग हैं।",
      ),
    )
  return fresh
}

export type SidebarEdit = { title: string } | { pinned: boolean }

export async function editSidebar(
  connection: Connection,
  edit: SidebarEdit,
  expected: SessionLifetime | undefined,
  listedCreation: string | undefined,
  current: () => boolean,
) {
  // A list row can omit the birth token. Only the first detail read can
  // supply it. A previously opened editor always needs an exact match.
  const before = await readSession(connection)
  if (!current() || (expected && !matchesLifetime(expected, before)) ||
      (listedCreation !== undefined && listedCreation !== before.created) || !validRevision(before.etag))
    throw new Error(
      localize(
        "当前会话身份或版本已变化",
        "The session identity or version changed.",
        "目前工作階段的身分或版本已變更。",
        "現在のセッションの識別情報またはバージョンが変わりました。",
        "L’identité ou la version de la session a changé.",
        "सत्र की पहचान या संस्करण बदल गया है।",
      ),
    )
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
    throw new Error(
      localize(
        "会话已更改，请核对最新状态",
        "The session changed. Check its current state.",
        "工作階段已變更，請確認最新狀態。",
        "セッションが変更されました。最新の状態を確認してください。",
        "La session a changé. Vérifiez son état actuel.",
        "सत्र बदल गया है। ताज़ा स्थिति जाँचें।",
      ),
    )
  }
  return fresh
}

type ClearFailure =
  | "conversation_clear_authority_conflict"
  | "conversation_clear_unknown"
  | "conversation_clear_incompatible"
  | "conversation_clear_unsupported"
  | "conversation_clear_readback_failed"

export class SessionClearError extends Error {
  constructor(readonly code: ClearFailure) {
    super(text(code))
  }
}

// A rejected clear and an unconfirmed write have different recovery paths.
// Send once. Only discard the local transcript after reading back the store.
export async function clearMessages(target: Connection, etag: string, verified: (session: unknown) => boolean) {
  const url = sessionURL(target)
  const response = await sendRequest(url + "/clear", { method: "POST", headers: { "If-Match": etag } }).catch(
    () => null,
  )
  if (!response) throw new SessionClearError("conversation_clear_unknown")
  const receipt = await response.json().catch(() => null)
  if (response.status === 409) {
    const code = receipt?.error?.code ?? receipt?.code
    if (code === "session_clear_authority_conflict")
      throw new SessionClearError("conversation_clear_authority_conflict")
    if (code === "session_execution_incompatible") throw new SessionClearError("conversation_clear_incompatible")
  }
  if ([404, 405, 501].includes(response.status)) throw new SessionClearError("conversation_clear_unsupported")
  if (!response.ok || receipt?.success !== true || receipt.session_id !== target.session)
    throw new SessionClearError("conversation_clear_unknown")
  try {
    const headers = { "Cache-Control": "no-cache" }
    const { session } = await (await request(url, { headers })).json()
    if (!verified(session)) throw new SessionClearError("conversation_clear_readback_failed")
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
  throw new SessionClearError("conversation_clear_readback_failed")
}
