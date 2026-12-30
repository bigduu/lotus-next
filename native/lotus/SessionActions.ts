import { clearGuidance, sameGuidance } from "./QueueWithdrawal"
import { request, sessionURL, validRevision, type Connection, type SessionSnapshot } from "./BambooSession"
import { attachment, readHistory, sensitive } from "./ConversationHistory"
import { canResumeGoal, goalReview, type GoalResumeBinding } from "./GoalReview"
import { compareRfc3339Instants } from "../../src/shared/utils/compareRfc3339Instants"
import { isRecord, type Goal } from "./messageProjection"
import {
  readSessionLoopStatus,
  supportsAutomaticSessionLoopStatus,
  type SessionLoopCommand,
} from "../../src/services/chat/sessionLoop"

export type Choice = "allow_once" | "deny_once" | "allow_session"
type Permission = {
  generation: string
  revision: number
  tool: string
  operation: string
  workdir?: string
  resource: string
  choices: Choice[]
}
export type Question = { id: string; question: string; options: string[]; custom: boolean; permission?: Permission }
export type Timing = "after_round" | "after_run"
export type GuidanceUpload = { name: string; base64: string; type: string; size: number }
export type Guidance = {
  id: string; text: string; mode: Timing; images: string[]; incomplete?: boolean
  created?: string; revision?: number | string
}
export type ChildRequest = {
  parent: string
  session: string
  id: string
  attempt: number
  version: number
  tool: string
  resource: string
  permission: string
}
export function hiddenChild(item: ChildRequest) {
  return sensitive.test([item.tool, item.permission, item.resource].join(" ")) || /\[redacted\]/i.test(item.resource)
}
export function childKey(item: ChildRequest) {
  return JSON.stringify([item.parent, item.session, item.attempt, item.id])
}
// Scope the account snapshot to this parent before projecting anything. Event
// payloads may omit attempt/version and must never authorize a decision.
export function pendingChildren(sid: string, data: unknown): ChildRequest[] {
  check(isRecord(data) && data.schema_version === 1 && Array.isArray(data.approvals))
  const seen = new Set<string>(),
    items: ChildRequest[] = []
  for (const row of data.approvals) {
    if (!isRecord(row) || row.parent_session_id !== sid || row.state !== "pending") continue
    check(
      key(row.child_session_id) &&
        row.child_session_id !== sid &&
        key(row.request_id) &&
        typeof row.child_attempt === "number" &&
        Number.isSafeInteger(row.child_attempt) &&
        row.child_attempt >= 0 &&
        row.child_attempt <= 0xffffffff &&
        typeof row.version === "number" &&
        Number.isSafeInteger(row.version) &&
        row.version > 0 &&
        key(row.tool_name) &&
        key(row.permission) &&
        key(row.resource) &&
        row.approved == null,
    )
    const item = {
      parent: sid,
      session: row.child_session_id,
      id: row.request_id,
      attempt: row.child_attempt,
      version: row.version,
      tool: row.tool_name,
      permission: row.permission,
      resource: row.resource,
    }
    const id = childKey(item)
    check(!seen.has(id))
    seen.add(id)
    items.push(item)
  }
  return items
}
function check(ok: unknown): asserts ok {
  if (!ok) throw Error("操作未确认")
}
const key = (v: unknown): v is string => typeof v === "string" && !!v.trim() && v !== "." && v !== ".."
const strings = (v: unknown): v is string[] => Array.isArray(v) && v.every((x) => typeof x === "string")
const continued = (v: unknown) => v === "started" || v === "already_running" || v === "completed"

export function pendingQuestion(sid: string, data: unknown, workspace?: string): Question | null {
  check(isRecord(data))
  if (data.has_pending_question === false && data.permission_request == null && data.interaction_kind == null)
    return null
  check(
    data.has_pending_question === true &&
      typeof data.question === "string" &&
      strings(data.options) &&
      typeof data.allow_custom === "boolean" &&
      key(data.tool_call_id),
  )
  const q: Question = {
    id: data.tool_call_id,
    question: data.question,
    custom: data.allow_custom,
    options: data.options,
  }
  if (data.interaction_kind === "clarification" && data.permission_request == null) return q
  const p = data.permission_request
  check(
    data.interaction_kind === "permission" &&
      isRecord(p) &&
      p.session_id === sid &&
      p.request_id === q.id &&
      key(p.request_generation),
  )
  check(
    typeof p.policy_revision === "number" &&
      Number.isSafeInteger(p.policy_revision) &&
      p.policy_revision >= 0 &&
      key(p.tool_name) &&
      typeof p.permission_type === "string" &&
      typeof p.operation_summary === "string" &&
      typeof p.resource === "string" &&
      strings(p.allowed_decisions),
  )
  const shell = p.tool_name === "exec_command" || p.tool_name === "Bash"
  const args = isRecord(data.tool_arguments) ? data.tool_arguments : null
  const present = (v: unknown): v is string => typeof v === "string" && !!v.trim()
  const operation = shell ? (present(args?.cmd) ? args.cmd : p.resource) : p.operation_summary
  const resource = p.resource
  const workdir = shell
    ? present(args?.workdir)
      ? args.workdir
      : present(p.workspace_path)
        ? p.workspace_path
        : workspace || undefined
    : undefined
  const privateOperation = sensitive.test(
    operation + " " + resource + " " + (workdir ?? "") + " " + p.tool_name + " " + p.operation_summary,
  )
  const exact =
    Array.isArray(p.suggested_matchers) &&
    p.suggested_matchers.some((m) => isRecord(m) && m.id === "exact_resource" && m.kind === "exact_resource")
  const choices: Choice[] = []
  if (!privateOperation && operation.trim()) {
    if (p.allowed_decisions.includes("allow_once")) choices.push("allow_once")
    if (exact && resource.trim() && p.allowed_decisions.includes("allow_session")) choices.push("allow_session")
  }
  if (p.allowed_decisions.includes("deny_once")) choices.push("deny_once")
  return {
    id: q.id,
    question: "需要操作审批",
    custom: false,
    options: [],
    permission: {
      generation: p.request_generation,
      revision: p.policy_revision,
      tool: p.tool_name,
      operation: privateOperation ? "敏感操作详情已隐藏，请在受信任的审批界面核对。" : operation,
      workdir: privateOperation ? undefined : workdir,
      resource: privateOperation ? "" : resource,
      choices,
    },
  }
}

export function sessionActions(target: Connection, active: () => boolean, acceptQueueReceipt = active) {
  const sid = target.session,
    path = sessionURL(target),
    api = target.base + "/api/v1/"
  // Dispatch always requires a mounted view. The two queue mutations have
  // conversation-owned receipts. Reads and other writes remain view-bound.
  const received = (url: string, method: string) => {
    if (method === "POST" && url === path + "/guidance") return acceptQueueReceipt()
    if (method === "DELETE" && url.startsWith(path + "/guidance/")) return acceptQueueReceipt()
    return active()
  }
  async function send(url: string, method = "GET", body?: unknown, etag?: string, nonce?: string) {
    check(active())
    const response = await request(url, {
      method,
      headers: {
        "Cache-Control": "no-cache",
        ...(nonce ? { "Idempotency-Key": nonce } : {}),
        ...(etag ? { "If-Match": etag } : {}),
        ...(body === undefined ? {} : { "Content-Type": "application/json" }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    })
    check(received(url, method))
    return response
  }
  async function call(url: string, method = "GET", body?: unknown, etag?: string, nonce?: string): Promise<unknown> {
    const response = await send(url, method, body, etag, nonce)
    if (method === "DELETE") {
      check(response.status === 204)
      return null
    }
    if (response.status === 204) return null
    const data = await response.json()
    check(received(url, method))
    return data
  }
  async function verify(birth?: string, ordinary = false) {
    const response = await send(path)
    const session = await response.json()
    check(active() && isRecord(session) && isRecord(session.session))
    const s = session.session
    check(s.id === sid && isRecord(s.execution_compatibility) && s.execution_compatibility.execution_allowed === true)
    if (birth) check(s.root_mode_birth_token === birth)
    if (ordinary)
      check(
        sid !== "bamboo-default-supervisor" &&
          s.kind === "root" &&
          !s.parent_session_id &&
          s.is_running === false &&
          s.has_pending_question === false &&
          s.has_pending_approval !== true &&
          (!isRecord(s.plan_mode) || s.plan_mode.status !== "awaiting_approval") &&
          (s.activity === "terminal" || s.activity === "idle"),
      )
    return { session: s, etag: response.headers.get("etag") }
  }
  const respondPath = api + "respond/" + encodeURIComponent(sid)
  async function pending(workspace?: string) {
    return pendingQuestion(sid, await call(respondPath + "/pending"), workspace)
  }
  async function answer(question: Question, answer: string, birth?: string, expectedCreated?: string) {
    const { session } = await verify(birth)
    if (expectedCreated)
      check(session.created_at === expectedCreated && session.kind === "root" && !session.parent_session_id)
    const fresh = await pending(key(session.workspace_path) ? session.workspace_path : undefined)
    check(fresh && JSON.stringify(question) === JSON.stringify(fresh))
    const p = question.permission
    if (!p) {
      check(answer.trim() && (question.custom || question.options.includes(answer)))
      const result = await call(respondPath, "POST", { response: answer, expected_tool_call_id: question.id })
      check(isRecord(result) && result.success === true)
      return continued(result.auto_resume_status)
    }
    check(p.choices.some((choice) => choice === answer))
    const matcher = answer === "allow_session" ? "exact_resource" : undefined
    const result = await call(path + "/permission-decisions", "POST", {
      request_id: question.id,
      request_generation: p.generation,
      expected_policy_revision: p.revision,
      decision: answer,
      matcher_id: matcher,
    })
    check(
      isRecord(result) &&
        result.success === true &&
        typeof result.replayed === "boolean" &&
        isRecord(result.receipt) &&
        result.receipt.session_id === sid,
    )
    const receipt = result.receipt.decision
    check(
      isRecord(receipt) &&
        receipt.request_id === question.id &&
        receipt.request_generation === p.generation &&
        receipt.decision === answer &&
        (receipt.matcher_id ?? undefined) === matcher &&
        (receipt.confirm_global == null || receipt.confirm_global === false),
    )
    check(receipt.expected_policy_revision == null || receipt.expected_policy_revision === p.revision)
    return (
      (result.replayed === true && result.resume == null && result.auto_resume_status == null) ||
      (isRecord(result.resume) &&
        result.resume.success === true &&
        continued(result.resume.auto_resume_status) &&
        result.resume.auto_resume_status === result.auto_resume_status)
    )
  }
  async function children() {
    return pendingChildren(sid, await call(api + "subagents/snapshot"))
  }
  async function child(item: ChildRequest, approved: boolean, birth?: string) {
    check(item.parent === sid && (!approved || !hiddenChild(item)))
    await verify(birth)
    const fresh = (await children()).find((candidate) => childKey(candidate) === childKey(item))
    check(fresh && JSON.stringify(fresh) === JSON.stringify(item))
    const reply = await call(api + "child-approval/" + encodeURIComponent(item.session), "POST", {
      parent_session_id: sid,
      child_attempt: item.attempt,
      expected_version: item.version,
      request_id: item.id,
      approved,
    })
    check(isRecord(reply) && reply.delivered === true)
  }
  async function queue(): Promise<Guidance[]> {
    const data = await call(path + "/guidance")
    check(isRecord(data) && Array.isArray(data.messages) && (data.session_id === undefined || data.session_id === sid))
    const items = data.messages.map((m) => {
      check(
        isRecord(m) &&
          key(m.id) &&
          typeof m.text === "string" &&
          (!m.mode || m.mode === "after_round" || m.mode === "after_run"),
      )
      const mode: Timing = m.mode === "after_run" ? "after_run" : "after_round"
      const images = strings(m.images) ? m.images.map((id) => attachment(target, id)).filter(Boolean) : []
      const created = typeof m.created_at === "string" && /^\d{4}-\d\d-\d\dT/.test(m.created_at) &&
        Number.isFinite(Date.parse(m.created_at)) ? m.created_at : undefined
      const revision = (typeof m.revision === "string" && !!m.revision.trim()) ||
        (typeof m.revision === "number" && Number.isSafeInteger(m.revision) && m.revision >= 0)
        ? m.revision : undefined
      return {
        id: m.id,
        text: m.text,
        mode,
        images,
        created,
        revision,
        incomplete: (m.images != null && (!Array.isArray(m.images) || m.images.length !== images.length)) ||
          (m.revision != null && revision === undefined),
      }
    })
    check(new Set(items.map((m) => m.id)).size === items.length)
    return items
  }
  async function prepareGuidance(
    item: Omit<Guidance, "images"> & { images: GuidanceUpload[] },
    birth?: string,
    retained?: SessionSnapshot,
    created?: string,
  ) {
    const { session: current } = await verify(birth)
    // A re-read can confirm a legacy session, but cannot upgrade a missing
    // lifetime field on behalf of the editor that submitted the request.
    check((current.root_mode_birth_token ?? undefined) === birth && (current.created_at ?? undefined) === created)
    check(
      current.is_running === true && current.has_pending_question === false && current.has_pending_approval !== true,
    )
    if (retained) {
      const root = retained.expectedRootMode
      const model = isRecord(current.model_ref) ? current.model_ref : undefined
      check(
        root && retained.created && retained.mode === "standard" && retained.permission &&
        current.kind === "root" && !current.parent_session_id && (!current.root_session_id || current.root_session_id === sid) &&
        current.created_at === retained.created && current.thinking_mode === "standard" && current.root_orchestration_only === false &&
        current.root_mode_birth_token === root.birth_token && current.root_mode_transition_epoch === root.epoch &&
        current.root_tool_authority_revision === root.tool_authority_revision && current.permission_mode === retained.permission &&
        (current.supervisor_dispatch_inherits_permission_mode ?? false) === retained.dispatchInherits &&
        (current.project_id ?? "") === retained.projectId && (current.workspace_path ?? "") === retained.workspace &&
        (model?.provider ?? current.provider) === retained.provider && (model?.model ?? current.model) === retained.model &&
        (!isRecord(current.plan_mode) || current.plan_mode.status !== "awaiting_approval"),
      )
    }
    check(key(item.id) && (item.text.trim() || item.images.length))
    // Finish validation before the caller records a possible delivery. After
    // that point dispatch synchronously, with no intervening session read.
    return async () => {
      const receipt = await call(path + "/guidance", "POST", item)
      check(isRecord(receipt) && receipt.id === item.id && typeof receipt.activation_pending === "boolean")
    }
  }
  async function withdraw(item: Guidance, birth?: string, created?: string) {
    // A later lookup cannot supply the missing identity of the displayed row.
    check(!!birth && key(item.id))
    const queued = (await queue()).find((entry) => entry.id === item.id)
    check(queued && sameGuidance(queued, item))
    // The same queue ID and payload may exist in a replacement session.
    const { session } = await verify(birth)
    check(session.kind === "root" && !session.parent_session_id && session.created_at === created)
    await cancelGuidance(item.id)
    return queued
  }
  async function cancelGuidance(id: string) {
    check(key(id))
    await call(path + "/guidance/" + encodeURIComponent(id), "DELETE")
  }
  function clearQueue(
    items: Guidance[], scope: string, current: () => boolean, receiving: () => boolean,
    confirmed: (item: Guidance) => void,
  ) {
    return clearGuidance(items, {
      target, scope, current: () => active() && current(), receiving: () => acceptQueueReceipt() && receiving(),
      queue, cancel: cancelGuidance, confirmed,
    })
  }
  async function hasLoop() {
    const data = await call(api + "bootstrap")
    return (
      isRecord(data) &&
      isRecord(data.server) &&
      typeof data.server.version === "string" &&
      supportsAutomaticSessionLoopStatus(data.server.version)
    )
  }
  async function loop(command: SessionLoopCommand = { action: "status" }, birth?: string) {
    const reading = command.action === "status"
    if (!reading) await verify(birth, true)
    const status = readSessionLoopStatus(
      await call(path + "/loop", reading ? "GET" : "POST", reading ? undefined : command),
      sid,
      command,
    )
    if (command.action === "resume") check(status.loop?.state === "scheduled")
    if (command.action === "stop")
      check(!status.loop || status.loop.state === "stopped" || status.loop.state === "paused")
    return status.loop
  }
  async function saveGoal(
    current: Goal | undefined,
    text: string,
    enabled: boolean,
    auto: boolean,
    autoAnswer: boolean,
    etag: string,
    birth?: string,
  ) {
    check(validRevision(etag) && text.trim())
    await verify(birth, true)
    const before = (await readHistory(target)).goal
    check(JSON.stringify(before) === JSON.stringify(current))
    const gold = {
      ...before?.config,
      goal: text,
      enabled,
      auto_continue_enabled: auto,
      auto_answer_enabled: autoAnswer,
      ...(!auto ? { resume_after_restart: false, recovery: { max_attempts: 0, max_elapsed_seconds: 0 } } : {}),
    }
    const result = await call(path, "PATCH", { gold_config: gold }, etag)
    check(isRecord(result) && isRecord(result.session) && result.session.id === sid)
    const saved = (await readHistory(target)).goal
    check(
      saved?.objective === text &&
        saved.enabled === enabled &&
        saved.config?.auto_continue_enabled === auto &&
        saved.config?.auto_answer_enabled === autoAnswer &&
        (saved.config?.post_round_evaluation_enabled === true) ===
          (before?.config?.post_round_evaluation_enabled === true),
    )
  }
  async function configureGoal(
    current: Goal | undefined,
    action: "on" | "off" | "clear" | "set_prompt",
    message: string,
    nonce: string,
    birth?: string,
  ) {
    await verify(birth, true)
    check(JSON.stringify((await readHistory(target)).goal) === JSON.stringify(current))
    const reply = await call(api + "chat", "POST", { message, session_id: sid, message_id: nonce }, undefined, nonce)
    check(
      isRecord(reply) &&
        reply.session_id === sid &&
        isRecord(reply.goal_command) &&
        reply.goal_command.action === action &&
        typeof reply.goal_command.should_execute === "boolean",
    )
    check(continued(reply.status) || reply.status === "accepted" || reply.status === "queued")
  }
  async function readGoalReview(created: string, updatedAt?: string) {
    return goalReview(sid, created, await call(path + "/orchestration"), updatedAt)
  }
  async function resumeGoal(current: Goal | undefined, { birth, created, observedAt, etag }: GoalResumeBinding) {
    // A checkout or Ticket can change without a session metadata write.
    // Read delivery first, then recheck the saved checkpoint and all session gates.
    const complete = current?.status === "complete"
    let needsReverification: boolean | undefined
    if (complete) {
      check(birth && created && observedAt && validRevision(etag ?? null))
      const fresh = await readGoalReview(created, current.updatedAt)
      check(fresh.observedAt && compareRfc3339Instants(fresh.observedAt, observedAt) >= 0)
      needsReverification = fresh.needsReverification
    }
    check(canResumeGoal(current, needsReverification))
    check(JSON.stringify((await readHistory(target)).goal) === JSON.stringify(current))
    const { session, etag: revision } = await verify(birth, true)
    if (complete) check(session.created_at === created && validRevision(revision) && revision === etag)
    const config = session.gold_config
    if (config !== undefined)
      check(
        isRecord(config) &&
          (config.goal ?? config.evaluation_prompt) === current.objective &&
          config.enabled === current.enabled &&
          config.auto_continue_enabled === current.config?.auto_continue_enabled,
      )
    const result = await call(path + "/goal/resume", "POST", undefined, validRevision(revision) ? revision : undefined)
    check(
      isRecord(result) &&
        result.session_id === sid &&
        isRecord(result.goal_command) &&
        (result.goal_command.action === "resume" || (complete && result.goal_command.action === "status")) &&
        result.goal_command.should_execute === false &&
        result.status === "accepted",
    )
    return result.goal_command.action === "resume"
  }
  return {
    pending,
    answer,
    children,
    child,
    queue,
    prepareGuidance,
    withdraw,
    clearQueue,
    loop,
    hasLoop,
    saveGoal,
    readGoalReview,
    resumeGoal,
    configureGoal,
  }
}
