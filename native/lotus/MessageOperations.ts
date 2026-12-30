import { request, sessionURL, validRevision, type Connection } from "./BambooSession"
import { isRecord, type TranscriptRow } from "./messageProjection"
export interface CheckpointPreview {
  session_id: string
  target_message_id: string
  preview_token: string
  messages_removed: number
  later_messages: { message_id: string; role: "user" | "assistant"; excerpt: string }[]
  files: { path: string; action: "remove_created" | "restore_deleted" | "restore_modified" }[]
}

export type Source = Connection & { birth?: string; etag: string }
export type Selection = {
  row: TranscriptRow
  previous?: TranscriptRow
  question?: TranscriptRow
  first: boolean
  latest: boolean
}
function check(ok: unknown): asserts ok {
  if (!ok) throw Error("消息状态未确认")
}
function id(value: unknown): value is string {
  return typeof value === "string" && !!value && value.trim() === value && value !== "." && value !== ".."
}
export function checkedPreview(target: Connection, message: string, raw: unknown): CheckpointPreview {
  check(
    isRecord(raw) &&
      raw.session_id === target.session &&
      raw.target_message_id === message &&
      typeof raw.preview_token === "string" &&
      /^[0-9a-f]{64}$/.test(raw.preview_token),
  )
  check(
    typeof raw.messages_removed === "number" && Number.isSafeInteger(raw.messages_removed) && raw.messages_removed > 0,
  )
  check(
    Array.isArray(raw.later_messages) &&
      raw.later_messages.length <= raw.messages_removed &&
      raw.later_messages.every(
        (m) =>
          isRecord(m) &&
          id(m.message_id) &&
          (m.role === "user" || m.role === "assistant") &&
          typeof m.excerpt === "string",
      ),
  )
  check(
    Array.isArray(raw.files) &&
      raw.files.every(
        (f) =>
          isRecord(f) &&
          id(f.path) &&
          (f.action === "remove_created" || f.action === "restore_deleted" || f.action === "restore_modified"),
      ),
  )
  return {
    session_id: target.session,
    target_message_id: message,
    preview_token: raw.preview_token,
    messages_removed: raw.messages_removed,
    files: raw.files,
    later_messages: raw.later_messages,
  }
}
export function messageOperations(target: Source, current: () => boolean) {
  const url = sessionURL(target)
  function ensure() {
    check(current() && target.session !== "bamboo-default-supervisor")
  }
  async function post(path: string, data: unknown, newSession = false): Promise<unknown> {
    ensure()
    const reply = await request(
      path,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          ...(newSession ? { "Idempotency-Key": crypto.randomUUID() } : {}),
        },
        body: JSON.stringify(data),
      },
      20000,
    )
    const result = await reply.json()
    ensure()
    return result
  }
  async function verify(destination = target.session) {
    ensure()
    const response = await request(sessionURL({ ...target, session: destination }))
    if (destination === target.session)
      check(validRevision(target.etag) && response.headers.get("etag") === target.etag)
    const value = await response.json()
    ensure()
    const s = value?.session
    check(
      s?.id === destination &&
        s.kind === "root" &&
        !s.parent_session_id &&
        s.execution_compatibility?.execution_allowed === true &&
        s.is_running === false &&
        s.has_pending_question === false &&
        s.has_pending_approval !== true &&
        s.plan_mode?.status !== "awaiting_approval" &&
        (s.activity === "terminal" || s.activity === "idle"),
    )
    if (destination === target.session && target.birth) check(s.root_mode_birth_token === target.birth)
    return s
  }
  async function preview(message: string) {
    await verify()
    return checkedPreview(target, message, await post(url + "/checkpoint/preview", { target_message_id: message }))
  }
  async function restore(preview: CheckpointPreview) {
    check(preview.session_id === target.session)
    await verify()
    const { target_message_id, preview_token } = preview
    const result = await post(url + "/checkpoint/confirm", { target_message_id, preview_token })
    check(
      isRecord(result) &&
        result.session_id === target.session &&
        result.target_message_id === target_message_id &&
        result.preview_token === preview_token &&
        result.restore_files === true &&
        result.success === true &&
        result.messages_removed === preview.messages_removed &&
        result.file_errors === undefined,
    )
  }
  async function fork(message?: string) {
    const source = await verify()
    // A first-turn edit has no earlier user-visible fork point.
    const result = message
      ? await post(url + "/fork", { up_to_message_id: message })
      : await post(
          target.base + "/api/v1/sessions",
          {
            title_generated: false,
            permission_mode: "default",
            model: source.model,
            provider: source.provider,
            model_ref: source.model && source.provider ? { model: source.model, provider: source.provider } : undefined,
            workspace_path: source.workspace_path || undefined,
            project_id: source.project_id || undefined,
          },
          true,
        )
    check(isRecord(result) && isRecord(result.session))
    const dest = result.session.id ?? result.session.session_id
    check(id(dest) && dest !== target.session && dest !== "bamboo-default-supervisor")
    return dest
  }
  async function resume(destination: string, kind: "retry" | "interrupted" | "branch") {
    const session = await verify(destination)
    if (kind === "branch") {
      check(destination !== target.session && session.permission_mode === "default")
    } else {
      check(destination === target.session)
      if (kind === "interrupted") check(session.resume_interrupted === true)
      else {
        check(session.last_run_status === "error")
        const prepared = await post(url + "/messages/truncate", { mode: "error_retry" })
        check(
          isRecord(prepared) &&
            prepared.success === true &&
            prepared.session_id === target.session &&
            typeof prepared.messages_removed === "number" &&
            Number.isSafeInteger(prepared.messages_removed) &&
            prepared.messages_removed >= 0,
        )
      }
    }
    const reply = await post(target.base + "/api/v1/chat", {
      action: "resume",
      session_id: destination,
      execution: kind === "interrupted" ? { resume_interrupted: true } : {},
    })
    check(
      isRecord(reply) &&
        reply.session_id === destination &&
        (((reply.status === "started" || reply.status === "already_running") && id(reply.run_id)) ||
          (kind !== "interrupted" && reply.status === "completed")),
    )
  }
  return { fork, resume, preview, restore, verify }
}
