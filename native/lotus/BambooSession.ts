import { ORDINARY_EFFORTS, type ModelGroup, type OrdinaryEffort, type PickerModelRef } from "./modelEffort"

export interface Connection {
  base: string
  session: string
}
export const validRevision = (etag: string | null): etag is string =>
  Boolean(etag && /^"\d{1,20}"$/.test(etag) && BigInt(etag.slice(1, -1)) <= 18446744073709551615n)

export type PermissionMode = "default" | "auto" | "bypass"
export interface SessionSnapshot {
  canSend: boolean
  running: boolean
  permission: PermissionMode | null
  waiting: boolean
  title: string
  workspace: string
  pinned: boolean
  model: string
  provider?: string
  effort: OrdinaryEffort
  mode: "standard" | "ultra" | null
  etag: string | null
  editable: boolean
}
export type SessionEdit = { permission: PermissionMode } | { model: PickerModelRef } | { effort: OrdinaryEffort }

export const sessionURL = (connection: Connection) =>
  connection.base + "/api/v1/sessions/" + encodeURIComponent(connection.session)

export async function request(url: string, init?: RequestInit, timeoutMs = 10000) {
  const response = await fetch(url, {
    ...init,
    redirect: "error",
    credentials: "omit",
    signal: AbortSignal.timeout(timeoutMs),
  })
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
  const editable = Boolean(
    validRevision(etag) &&
      mode === "standard" &&
      session.kind === "root" &&
      (session.activity === "idle" || session.activity === "terminal") &&
      session.is_running === false &&
      session.has_pending_question === false &&
      session.has_pending_approval !== true &&
      session.execution_compatibility?.execution_allowed === true,
  )
  const waiting = session.has_pending_question === true || session.has_pending_approval === true
  const running = session.is_running === true
  const canSend =
    !waiting &&
    session.is_running === false &&
    mode !== null &&
    session.kind === "root" &&
    (session.activity === "idle" || session.activity === "terminal") &&
    session.execution_compatibility?.execution_allowed === true
  // Editing supervisor permissions requires a separate inheritance confirmation.
  const permission =
    session.id !== "bamboo-default-supervisor" &&
    [undefined, false].includes(session.supervisor_dispatch_inherits_permission_mode) &&
    ["default", "bypass", "auto"].includes(session.permission_mode)
      ? session.permission_mode
      : null
  return {
    etag,
    mode,
    editable: editable && !waiting,
    canSend,
    running,
    waiting,
    permission,
    title: session.title ?? "",
    workspace: session.workspace_path ?? "",
    pinned: session.pinned === true,
    effort,
    model: session.model_ref?.model ?? session.model ?? "",
    provider: session.model_ref?.provider ?? session.provider,
  }
}

export async function saveSession(connection: Connection, seen: SessionSnapshot, edit: SessionEdit) {
  if (!seen.editable || !validRevision(seen.etag)) throw new Error("当前会话只读")
  if (
    "permission" in edit &&
    (connection.session === "bamboo-default-supervisor" ||
      !seen.permission ||
      !["default", "auto", "bypass"].includes(edit.permission))
  ) {
    throw new Error("请在 Lotus 桌面版核对权限")
  }
  const body =
    "permission" in edit
      ? { permission_mode: edit.permission }
      : "model" in edit
        ? { model_ref: edit.model }
        : edit.effort === "auto"
          ? { clear_reasoning_effort: true }
          : { reasoning_effort: edit.effort }
  await request(sessionURL(connection), {
    method: "PATCH",
    headers: { "Content-Type": "application/json", "If-Match": seen.etag },
    body: JSON.stringify(body),
  })
  const fresh = await readSession(connection)
  const matches =
    "permission" in edit
      ? fresh.permission === edit.permission
      : "model" in edit
        ? fresh.model === edit.model.model && fresh.provider === edit.model.provider
        : fresh.effort === edit.effort
  if (!matches) throw new Error("读取到的会话设置与请求不同")
  return fresh
}

export type SidebarEdit = { title: string } | { pinned: boolean }

export async function editSidebar(connection: Connection, edit: SidebarEdit) {
  const before = await readSession(connection)
  if (!validRevision(before.etag)) throw new Error("当前会话没有可验证的版本")
  await request(sessionURL(connection), {
    method: "PATCH",
    headers: { "Content-Type": "application/json", "If-Match": before.etag },
    body: JSON.stringify(edit),
  })
  const fresh = await readSession(connection)
  if ("title" in edit ? fresh.title !== edit.title : fresh.pinned !== edit.pinned) {
    throw new Error("会话已更改，请核对最新状态")
  }
  return fresh
}
