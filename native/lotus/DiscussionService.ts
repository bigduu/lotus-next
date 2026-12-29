import { sendRequest } from "./Transport"
import { checkOwner } from "./settingsCatalog"
import { BambooResponseError } from "./BambooSession"
import { ensure, safeId, supervisorId, type ProjectSummary, type ProjectSession } from "./ProjectService"

// Wire fields follow services/discussions and services/discussionGuests. No browser or Node dependencies.
export type Member = { id: string; name: string; role: string; guest_kind?: "human" | "agent" }
export type Settings = {
  session_id: string
  name: string
  role: string
  wake_on_mention: boolean
  auto_participate?: boolean
}
export type Binding = {
  group_id: string
  title: string
  member: Member
  revision?: number
  archived?: boolean
  last_sequence?: number
  last_message_at?: string | null
  can_add_members: boolean
  can_manage_members?: boolean
  placement?: { project_id: string; section_id: string | null } | null
  local_members: { session_id: string; member_id: string; session_birth: string; auto_participate?: boolean }[]
}
export type Operation =
  | { action: "rename"; title: string }
  | { action: "move"; placement: { project_id: string; section_id: string | null }; project_revision: number }
  | { action: "archive" | "restore" }
  | { action: "delete"; confirm_title: string }
export type Permissions = { read: boolean; post: boolean; invite: boolean }
export type Guest = { member: Member; permissions: Permissions }
export type Post = { operation_id: string; text: string; mention: string | null; mentions?: string[] }
export type RoomMessage = {
  post: Post
  author: Member
  sequence: number
  kind: "agent" | "human"
  created_at: string
  mention_name?: string
  mention_members?: Member[]
}
export type RoomPage = {
  group_id: string
  title: string
  members: Member[]
  messages: RoomMessage[]
  last_sequence: number
}
export type RoomActivity = {
  group_id: string
  member_id: string
  last_sequence: number
  last_incoming_sequence: number
}
export const roomFeature = "agent_discussions_v1"
export const supports = (features: string[], name: string) => features.includes("agent_discussion_" + name + "_v1")
const validNumber = (value: number) => Number.isSafeInteger(value) && value >= 0
const distinct = (items: string[]) => items.every(safeId) && new Set(items).size === items.length
export const validMember = (m: Member) =>
  safeId(m?.id) && typeof m.name === "string" && !!m.name.trim() && typeof m.role === "string"
export const participant = (p: Permissions) =>
  typeof p.read === "boolean" && typeof p.post === "boolean" && typeof p.invite === "boolean" && (p.read || p.post)
const permits = (p: Permissions, r: Permissions) => p.read === r.read && p.post === r.post && p.invite === r.invite
const validPost = (m: RoomMessage) =>
  validNumber(m.sequence) &&
  m.sequence > 0 &&
  validMember(m.author) &&
  ["human", "agent"].includes(m.kind) &&
  typeof m.post.text === "string" &&
  safeId(m.post.operation_id) &&
  (m.post.mention == null || safeId(m.post.mention)) &&
  (m.post.mentions === undefined || (Array.isArray(m.post.mentions) && distinct(m.post.mentions))) &&
  (m.mention_name === undefined || typeof m.mention_name === "string") &&
  (m.mention_members === undefined || (Array.isArray(m.mention_members) && m.mention_members.every(validMember))) &&
  typeof m.created_at === "string" &&
  Number.isFinite(Date.parse(m.created_at))
export const fits = (s: string, max: number) => !s.includes("\0") && new TextEncoder().encode(s).length <= max
export function targets(post: Post) {
  return post.mention ? [post.mention] : (post.mentions ?? [])
}
export function postFor(body: string, ids: string[], previous?: Post) {
  const text = body.trim()
  ensure(text && fits(text, 4096) && ids.length <= 24 && distinct(ids))
  if (previous && previous.text === text && JSON.stringify(targets(previous)) === JSON.stringify(ids)) return previous
  return {
    operation_id: crypto.randomUUID(),
    text,
    mention: ids.length === 1 ? ids[0] : null,
    ...(ids.length > 1 ? { mentions: [...ids] } : {}),
  }
}
type Participant = Pick<Binding, "group_id" | "member">
export function validatePage(room: Participant, result: RoomPage, after?: number) {
  ensure(
    result.group_id === room.group_id &&
      validNumber(result.last_sequence) &&
      Array.isArray(result.members) &&
      result.members.every(validMember) &&
      distinct(result.members.map((m) => m.id)) &&
      result.members.some((m) => m.id === room.member.id) &&
      Array.isArray(result.messages),
  )
  const cursor = after ?? result.last_sequence - result.messages.length
  ensure(
    (after !== undefined || result.last_sequence === 0 || result.messages.length > 0) &&
      validNumber(cursor) &&
      result.messages.every((m, i) => validPost(m) && m.sequence === cursor + i + 1) &&
      cursor + result.messages.length <= result.last_sequence &&
      (result.messages.length || cursor === result.last_sequence),
  )
  return result
}
export function validateReceipt(room: Participant, post: Post, saved: RoomMessage) {
  ensure(
    validPost(saved) &&
      saved.kind === "human" &&
      saved.author.id === room.member.id &&
      saved.post.operation_id === post.operation_id &&
      saved.post.text === post.text &&
      JSON.stringify(targets(saved.post)) === JSON.stringify(targets(post)),
  )
  return saved
}
const roomPath = (id: string) => {
  ensure(safeId(id))
  return "discussions/" + encodeURIComponent(id)
}
function binding(b: Binding) {
  ensure(safeId(b.group_id) && typeof b.title === "string" && validMember(b.member) && Array.isArray(b.local_members))
  ensure(distinct(b.local_members.map((l) => l.member_id)) && distinct(b.local_members.map((l) => l.session_id)))
  return b
}
export function roomError(e: unknown, write = false) {
  switch (e instanceof Error ? e.message : "") {
    case "missing":
      return "此讨论组已不可用，请选择其他讨论组。"
    case "lost":
      return "当前连接已无权访问该讨论组，请重新连接。"
    case "conflict":
      return "讨论组已变更，请刷新后核对。"
    case "rejected":
      return "Bamboo 未接受操作，请检查输入和成员设置。"
    case "unsafe":
      return "邀请链接要求 HTTPS 或本机回环地址。"
    default:
      return write ? "尚未确认操作结果，请刷新核对。" : "无法读取讨论组，请刷新后重试。"
  }
}
export function discussionService(base: string, features: string[], alive: () => boolean) {
  // Activity reads overlap the next ownership check. Neither their status
  // nor a delayed acknowledgement belongs to the new admission.
  let generation = 0
  let access: "unverified" | "owner" | "lost" = "unverified"
  function current(expected = generation) {
    if (expected !== generation) throw Error("stale")
    ensure(alive() && features.includes(roomFeature))
  }
  async function verify() {
    current()
    const check = ++generation
    access = "unverified"
    const admitted = await checkOwner(base).catch((e) => {
      current(check)
      if (e instanceof BambooResponseError && (e.status === 401 || e.status === 403)) return false
      throw Error("unverified")
    })
    current(check)
    access = admitted ? "owner" : "lost"
    if (!admitted) throw Error("lost")
  }
  const has = (name: string) => supports(features, name)
  async function call<T>(path: string, method = "GET", body?: unknown, key?: string): Promise<T> {
    current()
    if (access !== "owner") throw Error(access === "lost" ? "lost" : "unverified")
    const issued = generation
    const result = await sendRequest(
      base + "/api/v1/" + path,
      {
        method,
        headers: {
          ...(body === undefined ? {} : { "Content-Type": "application/json" }),
          ...(key ? { "Idempotency-Key": key } : {}),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
      },
      15000,
    )
    current(issued)
    if ([401, 403].includes(result.status)) {
      ++generation
      access = "lost"
      // Bamboo also refuses guest invitations when remote access has no
      // password. The caller must recheck ownership and the room binding.
      if (result.status === 403 && method === "POST" && /^discussions\/[^/]+\/guest-invites$/.test(path))
        throw Error("inviteDenied")
      throw Error("lost")
    }
    if (
      result.status === 404 &&
      method === "GET" &&
      /^discussions\/[^/]+(?:\?|$)/.test(path) &&
      path !== "discussions/activity" &&
      path !== "discussions/archived"
    )
      throw Error("missing")
    if (result.status === 409 || result.status === 412) throw Error("conflict")
    if ([400, 422].includes(result.status)) throw Error("rejected")
    if (!result.ok) throw Error("request")
    const data: T = result.status === 204 ? (undefined as T) : await result.json()
    current(issued)
    return data
  }
  async function rooms(archived = false) {
    ensure(!archived || has("management"))
    await verify()
    const rows = await call<Binding[]>(archived ? "discussions/archived" : "discussions")
    ensure(
      Array.isArray(rows) &&
        distinct(rows.map((b) => binding(b).group_id)) &&
        rows.every((b) => Boolean(b.archived) === archived),
    )
    return rows.sort((a, b) => (Date.parse(b.last_message_at || "") || 0) - (Date.parse(a.last_message_at || "") || 0))
  }
  async function activity() {
    ensure(has("activity"))
    const rows = await call<RoomActivity[]>("discussions/activity")
    ensure(
      Array.isArray(rows) &&
        distinct(rows.map((b) => b.group_id)) &&
        rows.every(
          (r) =>
            safeId(r.member_id) &&
            validNumber(r.last_incoming_sequence) &&
            validNumber(r.last_sequence) &&
            r.last_incoming_sequence <= r.last_sequence,
        ),
    )
    return rows
  }
  async function sessions(offset: number) {
    const response = await call<{
      sessions: (ProjectSession & { parent_session_id?: string | null })[]
      total: number
    }>("sessions?kind=root&limit=60&offset=" + offset)
    ensure(
      Array.isArray(response.sessions) && validNumber(response.total) && distinct(response.sessions.map((s) => s.id)),
    )
    return {
      items: response.sessions.filter(
        (s) => s.kind === "root" && !s.parent_session_id && s.id !== supervisorId && !!s.created_at,
      ),
      next:
        response.sessions.length && offset + response.sessions.length < response.total
          ? offset + response.sessions.length
          : null,
    }
  }
  async function checkSession(id: string, birth: string) {
    ensure(safeId(id) && !!birth && id !== supervisorId)
    const response = await call<{ session: ProjectSession & { parent_session_id?: string | null } }>(
      "sessions/" + encodeURIComponent(id),
    )
    ensure(
      response.session.id === id &&
        response.session.created_at === birth &&
        response.session.kind === "root" &&
        !response.session.parent_session_id,
    )
    return id
  }
  async function createSession(title: string, operationId: string) {
    const result = await call<{ session: ProjectSession }>("sessions", "POST", { title }, operationId)
    ensure(safeId(result.session.id) && result.session.kind === "root" && result.session.id !== supervisorId)
    return result.session.id
  }
  async function save(title: string, settings: Settings, operation_id: string, room?: Binding) {
    ensure(
      settings.session_id !== supervisorId &&
        safeId(settings.session_id) &&
        settings.name.trim() &&
        settings.role.trim() &&
        (!room || room.can_add_members === true),
    )
    const saved = binding(
      room
        ? await call<Binding>(roomPath(room.group_id) + "/members", "POST", settings)
        : await call<Binding>("discussions", "POST", { operation_id, title, settings }),
    )
    ensure(room ? saved.group_id === room.group_id && saved.member.id === room.member.id : saved.title === title)
    ensure(saved.local_members.some((l) => l.session_id === settings.session_id))
    return saved
  }
  async function role(room: Binding, id: string, update?: { role: string; auto_participate?: boolean }) {
    ensure(
      room.can_manage_members === true &&
        room.local_members.some((l) => l.member_id === id) &&
        (update || id !== room.member.id),
    )
    const saved = binding(
      await call<Binding>(
        roomPath(room.group_id) + "/members/" + encodeURIComponent(id),
        update ? "PATCH" : "DELETE",
        update,
      ),
    )
    ensure(
      saved.group_id === room.group_id &&
        saved.member.id === room.member.id &&
        saved.local_members.some((l) => l.member_id === id) === !!update,
    )
    return saved
  }
  async function projects() {
    const result = await call<{ projects: ProjectSummary[] }>("projects")
    ensure(Array.isArray(result.projects) && distinct(result.projects.map((p) => p.id)))
    return result.projects.filter((p) => p.status === "active" && validNumber(p.revision))
  }
  async function manage(room: Binding, operation: Operation) {
    const revision = room.revision
    ensure(has("management") && revision !== undefined && validNumber(revision))
    const saved = await call<Binding | null>(roomPath(room.group_id) + "/manage", "POST", { revision, operation })
    if (operation.action === "delete") {
      ensure(saved === null)
      return null
    }
    ensure(
      saved &&
        binding(saved).group_id === room.group_id &&
        saved.member.id === room.member.id &&
        saved.revision === revision + 1 &&
        !!saved.archived === (operation.action === "archive"),
    )
    if (operation.action === "move")
      ensure(
        saved.placement?.project_id === operation.placement.project_id &&
          saved.placement.section_id === operation.placement.section_id,
      )
    if (operation.action === "rename") ensure(saved.title === operation.title)
    return saved
  }
  async function guests(room: Binding) {
    ensure(has("guests"))
    const rows = await call<Guest[]>(roomPath(room.group_id) + "/guests")
    ensure(
      Array.isArray(rows) &&
        distinct(rows.map((g) => g.member.id)) &&
        rows.every((g) => validMember(g.member) && participant(g.permissions)),
    )
    return rows
  }
  async function guest(room: Binding, id: string, update?: { role: string; permissions: Permissions }) {
    ensure(has("guests") && safeId(id) && (!update || participant(update.permissions)))
    const saved = await call<Guest | undefined>(
      roomPath(room.group_id) + "/guests/" + encodeURIComponent(id),
      update ? "PATCH" : "DELETE",
      update,
    )
    ensure(
      update
        ? saved?.member.id === id && saved.member.role === update.role && permits(update.permissions, saved.permissions)
        : !saved,
    )
  }
  async function invite(room: Binding, permissions: Permissions) {
    ensure(has("guests") && participant(permissions))
    const invitation = await call<{ code: string; origin?: string; expires_at: string }>(
      roomPath(room.group_id) + "/guest-invites",
      "POST",
      { permissions },
    )
    const origin = new URL(invitation.origin ?? base)
    if (
      origin.username ||
      origin.password ||
      !(
        origin.protocol === "https:" ||
        (origin.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(origin.hostname))
      )
    )
      throw Error("unsafe")
    ensure(/^[a-f0-9]{64}$/.test(invitation.code) && Date.parse(invitation.expires_at) > Date.now())
    return origin.origin + "/?discussion=guest#room=" + encodeURIComponent(room.group_id) + "&code=" + invitation.code
  }
  async function read(room: Binding, after?: number) {
    const result = await call<RoomPage>(roomPath(room.group_id) + (after === undefined ? "" : "?after=" + after))
    return validatePage(room, result, after)
  }
  async function post(room: Binding, post: Post) {
    ensure(!post.mentions?.length || has("multi_mentions"))
    const saved = await call<RoomMessage>(roomPath(room.group_id) + "/messages", "POST", post)
    validateReceipt(room, post, saved)
  }
  return {
    verify,
    rooms,
    activity,
    has,
    sessions,
    checkSession,
    createSession,
    save,
    role,
    projects,
    manage,
    guests,
    guest,
    invite,
    read,
    post,
  }
}
export type DiscussionClient = ReturnType<typeof discussionService>
