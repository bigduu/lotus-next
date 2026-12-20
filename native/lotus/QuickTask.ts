import { request, sessionURL } from "./BambooSession"
import { submit } from "./BambooChat"
import { checkOwner } from "./settingsCatalog"
import { categories, normalizeLabel, projectPath } from "./SessionPlacement"
import { isRecord } from "./messageProjection"

export type TaskProject = { id: string; name: string; path: string; categories: string[] }
export type TaskAttempt = {
  base: string
  project: TaskProject
  text: string
  category: string | null
  createKey: string
  messageKey: string
  created: number
  submitted: boolean
  rejected?: boolean
  session?: { id: string; created: string; birth?: string }
  sent?: boolean
}
function confirm(ok: unknown): asserts ok {
  if (!ok) throw Error("尚未核实任务归属或运行状态。")
}
const noCache = { "Cache-Control": "no-cache" }

async function manifest(base: string, project: string, active: () => boolean) {
  confirm(active() && (await checkOwner(base)) && active())
  const record = await (await request(projectPath(base, project), { headers: noCache })).json()
  confirm(
    active() &&
      record?.id === project &&
      record.status === "active" &&
      typeof record.name === "string" &&
      typeof record.project_path === "string" &&
      record.project_path,
  )
  return { id: project, name: record.name as string, path: record.project_path as string }
}
export async function taskProject(base: string, project: string, active: () => boolean): Promise<TaskProject> {
  const data = await manifest(base, project, active)
  return { ...data, categories: await categories(base, project) }
}
export async function prepareTask(
  base: string,
  project: TaskProject,
  text: string,
  category: string | null | undefined,
  active: () => boolean,
): Promise<TaskAttempt> {
  confirm(active() && !!text.trim() && !text.trim().startsWith("/"))
  if (category === undefined) {
    const server = await (
      await request(
        projectPath(base, project.id) + "/session-category-suggestion",
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ task_text: Array.from(text.trim()).slice(0, 2000).join("") }),
        },
        2500,
      )
    ).json()
    confirm(active() && server?.project_id === project.id)
    if (server.outcome === "selected" && typeof server.category === "string") category = server.category
    else {
      confirm(["timeout", "unavailable", "uncertain"].includes(server.outcome) && server.category === null)
      category = null
    }
  }
  confirm(category === null || (typeof category === "string" && normalizeLabel(category) === category))
  return {
    base,
    project,
    text,
    category,
    createKey: crypto.randomUUID(),
    messageKey: crypto.randomUUID(),
    submitted: false,
    created: Date.now(),
  }
}

function identify(task: TaskAttempt, session: unknown) {
  confirm(
    isRecord(session) &&
      session.kind === "root" &&
      typeof session.id === "string" &&
      session.id.trim() &&
      session.id !== "." &&
      session.id !== ".." &&
      session.id !== "bamboo-default-supervisor" &&
      session.root_session_id === session.id &&
      !session.parent_session_id,
  )
  confirm(typeof session.created_at === "string" && Number.isFinite(Date.parse(session.created_at)))
  task.session ??= { id: session.id, created: session.created_at }
  confirm(
    session.id === task.session.id &&
      session.created_at === task.session.created &&
      session.project_id === task.project.id &&
      session.category === task.category,
  )
}
async function receipt(task: TaskAttempt, active: () => boolean) {
  confirm(active())
  const data = await (
    await request(task.base + "/api/v1/session-create-operations/" + encodeURIComponent(task.createKey), {
      headers: noCache,
    })
  ).json()
  confirm(active())
  if (data?.status === "failed") {
    task.rejected = true
    throw Error("创建已被拒绝，请核对任务。")
  }
  if (data?.status === "succeeded") {
    identify(task, data.session)
    return true
  }
  if (data?.status === "unknown") return false
  throw Error("等待创建回执，请稍后核对同一任务。")
}
async function create(task: TaskAttempt, active: () => boolean) {
  if (task.session) return
  if (task.submitted && (await receipt(task, active))) return
  confirm(active() && Date.now() - task.created < 24 * 60 * 60 * 1000)
  const first = !task.submitted
  task.submitted = true
  let result
  try {
    result = await (
      await request(task.base + "/api/v1/sessions", {
        method: "POST",
        headers: { "Content-Type": "application/json", "Idempotency-Key": task.createKey },
        body: JSON.stringify({
          title_generated: false,
          project_id: task.project.id,
          category: task.category,
          permission_mode: "default",
        }),
      })
    ).json()
  } catch (error) {
    if (first && error instanceof Error && /HTTP (?:400|401|403|404|422)$/.test(error.message)) {
      task.rejected = true
      throw error
    }
    confirm(await receipt(task, active))
    return
  }
  if (!result?.session?.id) {
    confirm(await receipt(task, active))
    return
  }
  identify(task, result.session)
}
export async function executeTask(task: TaskAttempt, active: () => boolean) {
  const { base, project } = task
  const current = await manifest(base, project.id, active)
  confirm(current.path === project.path && current.name === project.name)
  await create(task, active)
  const destination = task.session
  confirm(active() && destination)
  const target = { base, session: destination.id }
  const { session } = await (await request(sessionURL(target), { headers: noCache })).json()
  identify(task, session)
  confirm(
    active() &&
      typeof session.root_mode_birth_token === "string" &&
      /^[0-9a-f]{64}$/i.test(session.root_mode_birth_token),
  )
  destination.birth ??= session.root_mode_birth_token
  confirm(
    destination.birth === session.root_mode_birth_token &&
      session.workspace_path === project.path &&
      session.thinking_mode === "standard" &&
      session.root_orchestration_only === false &&
      session.permission_mode === "default" &&
      session.execution_compatibility?.execution_allowed === true,
  )
  if (task.sent && session.message_count > 0) {
    const history = await (
      await request(base + "/api/v1/history/" + encodeURIComponent(destination.id), { headers: noCache })
    ).json()
    confirm(
      active() &&
        history.session_id === destination.id &&
        Array.isArray(history.messages) &&
        history.messages.some(
          (m: unknown) => isRecord(m) && m.role === "user" && m.id === task.messageKey && m.content === task.text,
        ),
    )
    return { id: destination.id, failed: session.last_run_status === "error" }
  }
  confirm(
    session.message_count === 0 &&
      session.activity === "idle" &&
      session.is_running === false &&
      session.has_pending_question === false &&
      session.has_pending_approval !== true &&
      Date.now() - task.created < 24 * 60 * 60 * 1000,
  )
  task.sent = true
  const answer = await submit(base, destination.id, task.text, task.messageKey, {
    effort: "auto",
    permission: "default",
    ultra: false,
  })
  confirm(!answer.messageId || answer.messageId === task.messageKey)
  return { id: destination.id, failed: answer.failed }
}
