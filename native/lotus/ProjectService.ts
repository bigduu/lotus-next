import { projectText } from "./locales/project"
import { BambooResponseError, validSessionBirth } from "./BambooSession"
import { sameAuthorization, sendRequest } from "./Transport"
import type {
  ProjectManifest,
  ProjectSummary,
  ProjectResourceSummary,
  PatchProjectRequest,
} from "../../src/services/project/types"
import type { BrowseFolderResponse, Workspace } from "../../src/services/workspace/types"
import { checkOwner } from "./settingsCatalog"
export type { ProjectManifest, ProjectSummary }
export type ProjectTicketLink = {
  project: Pick<ProjectSummary, "id" | "created_at" | "project_path">
  ticket: string
  session: string
  created: string
  birth?: string
}
export function verifyTicketActor(link: ProjectTicketLink, actor: ProjectSession) {
  if (actor.id !== link.session || actor.created_at !== link.created || actor.parent_session_id ||
      actor.root_mode_birth_token !== link.birth) throw Error("forbidden")
}
export function verifyTicketProject(expected: ProjectTicketLink["project"], fresh?: ProjectSummary) {
  if (!fresh || fresh.status !== "active" || fresh.id !== expected.id ||
      fresh.id === "@supervisor" || fresh.created_at !== expected.created_at || fresh.project_path !== expected.project_path)
    throw Error("forbidden")
}
export const supervisorId = "bamboo-default-supervisor"
export type ProjectSession = {
  id: string
  title: string
  kind: string
  project_id?: string
  root_mode_birth_token?: string | null
  worker_origin?: string | null
  parent_session_id?: string | null
  created_at: string
  category?: string
  is_running: boolean
  workspace_path?: string
}
export interface ProjectSessions {
  sessions: ProjectSession[]
  total: number
  features?: string[]
}
type Tree = {
  path: string
  branch: string | null
  dirty: boolean | null
  occupied: boolean
  project_owned?: boolean
  openable?: boolean
  path_encoding?: string
  error?: string | null
  locked: boolean
  prunable: boolean
}
export type Inventory = {
  project_id: string
  default_root: string | null
  repositories: { path: string; error: string | null; worktrees: Tree[] }[]
}
export type ProjectEvent =
  | { type: "create"; name: string; path: string }
  | { type: "edit"; project: ProjectManifest; changes: PatchProjectRequest }
  | { type: "archive" | "unarchive"; project: ProjectManifest }
  | { type: "bind" | "unbind"; project: ProjectManifest; path: string; label?: string }
export function hostPath(path: unknown): path is string {
  return (
    typeof path === "string" &&
    !path.includes("\0") &&
    !/[\r\n]/.test(path) &&
    /^(?:\/|[A-Za-z]:[\\/]|\\\\[^\\]+\\[^\\]+)/.test(path)
  )
}
export const safeId = (id: unknown): id is string =>
  typeof id === "string" && !!id.trim() && !id.includes("\0") && !/[/\\]/.test(id) && id !== "." && id !== ".."
export function ensure(ok: unknown): asserts ok {
  if (!ok) throw Error("invalid")
}
function summary(p: ProjectSummary) {
  return (
    safeId(p?.id) &&
    typeof p.name === "string" &&
    !!p.name.trim() &&
    ["active", "archived"].includes(p.status) &&
    Number.isSafeInteger(p.revision) &&
    p.revision >= 0 &&
    (p.project_path == null || hostPath(p.project_path))
  )
}
function verify(p: ProjectManifest, id?: string) {
  ensure(summary(p) && (!id || p.id === id))
  const bindings = p.workspace_bindings === undefined ? [] : p.workspace_bindings
  ensure(Array.isArray(bindings) && bindings.every((w) => hostPath(w.path)))
  return { ...p, workspace_bindings: bindings }
}
export function projectError(e: unknown, write = false) {
  return projectText(projectErrorKey(e, write))
}
// A separate request revoked access while this response was in flight.
// Clear protected views, but never treat this as proof a write was rejected.
export class ProjectAccessLost extends Error {
  constructor() { super("forbidden") }
}
export function projectErrorKey(e: unknown, write = false) {
  if (write && e instanceof ProjectAccessLost) return "unconfirmed"
  const code = e instanceof Error ? e.message : ""
  if (code === "planning-unsupported") return "planningUnsupported"
  if (code === "sprint-unlinked") return "sprintUnlinked"
  if (code === "forbidden") return "forbidden"
  if (code === "conflict") return "conflict"
  if (code === "unsupported") return "unsupported"
  if (code === "handoff-blocked") return "handoffBlocked"
  if (code === "folder") return "folderUnavailable"
  if (code === "rejected") return "rejected"
  if (write) return "unconfirmed"
  return code === "invalid" ? "invalid" : "loadFailed"
}
export function projectClient(base: string, alive: () => boolean, capability?: string, snapshot?: { cancel?: AbortSignal }) {
  // Never continue a multi-step operation or publish its result using a
  // replacement login, even if the URL, session and project still match.
  const account = sameAuthorization(base)
  const cancel = snapshot?.cancel
  const valid = () => {
    if (!account()) throw new ProjectAccessLost()
    ensure(!cancel?.aborted && alive())
  }
  let admitted = false
  const revocations = new Set<() => void>()
  function onAccessLost(listener: () => void) {
    revocations.add(listener)
    return () => { revocations.delete(listener) }
  }
  function revoke() {
    admitted = false
    version = ""
    for (const listener of revocations) listener()
  }
  let requested = 0
  let admission = 0
  let version = ""
  const owner = async () => {
    valid()
    const check = ++requested
    let observed = ""
    let capabilities: string[] = []
    const allowed = await checkOwner(base, (items) => { capabilities = items }, (value) => {
      observed = value
    }).catch((error) => {
      if (error instanceof BambooResponseError && [401, 403].includes(error.status)) return false
      throw error
    })
    valid()
    // Artifact reads can overlap a board refresh or a reply. A completed
    // newer decision supersedes both an old grant and an old refusal.
    if (check < admission) throw Error("superseded")
    admission = check
    admitted = allowed && (!capability || capabilities.includes(capability))
    version = admitted ? observed : ""
    if (!admitted) {
      revoke()
      throw Error("forbidden")
    }
  }
  async function call<T>(path: string, method = "GET", body?: unknown, revision?: number): Promise<T> {
    valid()
    if (!admitted) throw Error("forbidden")
    const verified = admission
    const response = await sendRequest(base + "/api/v1/" + path, {
      method,
      redirect: "error",
      credentials: "omit",
      signal: cancel ? AbortSignal.any([cancel, AbortSignal.timeout(20000)]) : AbortSignal.timeout(20000),
      ...(snapshot && { cache: "no-store" as const }),
      headers: {
        ...(body === undefined ? {} : { "Content-Type": "application/json" }),
        ...(revision === undefined ? {} : { "If-Match": '"' + revision + '"' }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    })
    valid()
    if ([401, 403].includes(response.status)) {
      // A late denial still fails its own request, but cannot revoke a
      // subsequent owner check completed by an explicit board refresh.
      if (verified === admission) revoke()
      // Bamboo also uses 403 for a valid owner planning a Sprint before the
      // first verified project link. Never echo a server-provided diagnostic.
      if (response.status === 403 && path === "tickets/sprints/command") {
        const denial = await response.json().catch(() => null)
        valid()
        if (denial?.error?.message === "scope_denied: Project has no verified link in this scope")
          throw Error("sprint-unlinked")
      }
      throw Error("forbidden")
    }
    if (response.status === 404 && ["tickets/scope", "tickets/project-board"].includes(path)) throw Error("unsupported")
    if ([409, 412].includes(response.status)) throw Error("conflict")
    if (response.status === 423 && path === "tickets/codex-handoff") throw Error("handoff-blocked")
    if (response.status === 422 && path === "tickets/inspect") {
      const denial = await response.json().catch(() => null)
      valid()
      if (denial?.error?.message === "context_budget_exceeded" || denial?.message === "context_budget_exceeded")
        throw Error("context_budget_exceeded")
    }
    if ([400, 422].includes(response.status)) throw Error("rejected")
    if (path === "tickets/project-run" && response.status >= 400 && response.status < 500 && response.status !== 408)
      throw Error([404, 405].includes(response.status) ? "unsupported" : "rejected")
    if (!response.ok) throw Error("request")
    const result: T = await response.json()
    valid()
    if (!admitted) throw new ProjectAccessLost()
    return result
  }
  const projectPath = (id: string) => {
    ensure(safeId(id))
    return "projects/" + encodeURIComponent(id)
  }
  async function list() {
    await owner()
    return verifiedProjects()
  }
  async function verifiedProjects() {
    const result = await call<{ projects: ProjectSummary[] }>("projects")
    ensure(
      Array.isArray(result.projects) &&
        result.projects.every(summary) &&
        new Set(result.projects.map((p) => p.id)).size === result.projects.length,
    )
    return result.projects
  }
  async function manifest(id: string) {
    return verify(await call<ProjectManifest>(projectPath(id)), id)
  }
  async function resources(id: string) {
    const result = await call<ProjectResourceSummary>(projectPath(id) + "/resources")
    ensure(
      result.project_id === id &&
        Array.isArray(result.resources) &&
        result.resources.every((r) => Number.isSafeInteger(r.item_count) && r.item_count >= 0),
    )
    return result
  }
  async function folder(path?: string) {
    const data = await call<BrowseFolderResponse>("workspace/browse-folder", "POST", { path, scope: "workspace" })
    ensure(
      hostPath(data.current_path) &&
        (!data.parent_path || hostPath(data.parent_path)) &&
        Array.isArray(data.folders) &&
        data.folders.every((f) => hostPath(f.path) && typeof f.name === "string"),
    )
    return data
  }
  async function validate(path: string) {
    ensure(hostPath(path))
    const data = await call<Workspace>("workspace/validate", "POST", { path, scope: "workspace" })
    if (data.is_valid !== true || !hostPath(data.path)) throw Error("folder")
    return data.path
  }
  async function mutate(action: ProjectEvent) {
    await owner()
    if (action.type === "create") {
      const project_path = await validate(action.path)
      const result = verify(await call<ProjectManifest>("projects", "POST", { name: action.name, project_path }))
      ensure(result.status === "active" && result.name === action.name && result.project_path === project_path)
      return result
    }
    const p = action.project,
      url = projectPath(p.id)
    verify(p)
    async function write(path: string, method: string, body: unknown) {
      const result = verify(await call<ProjectManifest>(url + path, method, body, p.revision), p.id)
      ensure(result.revision >= p.revision)
      return result
    }
    if (action.type === "archive" || action.type === "unarchive") {
      const result = await write("/" + action.type, "POST", {})
      ensure(result.status === (action.type === "archive" ? "archived" : "active"))
      return result
    }
    ensure(p.status === "active")
    if (action.type === "edit") {
      const changes = { ...action.changes }
      if (changes.project_path !== undefined) changes.project_path = await validate(changes.project_path)
      const result = await write("", "PATCH", changes)
      for (const key of Object.keys(changes) as (keyof PatchProjectRequest)[]) {
        ensure(key !== "import_sidebar" && (result[key] ?? null) === (changes[key] ?? null))
      }
      return result
    }
    if (action.type === "bind" || action.type === "unbind") {
      const adding = action.type === "bind",
        path = adding ? await validate(action.path) : action.path
      ensure(path !== p.project_path && p.workspace_bindings.some((w) => w.path === path) !== adding)
      const result = await write("/workspaces", adding ? "POST" : "DELETE", {
        path,
        label: adding ? action.label : undefined,
      })
      ensure(result.workspace_bindings.some((w) => w.path === path) === adding)
      return result
    }
    throw Error("invalid")
  }
  async function manager(id?: string) {
    await owner()
    if (!id) {
      const result = await call<{ session_id: string; incarnation_id: string }>("supervisor/default", "POST", {})
      ensure(result.session_id === supervisorId && safeId(result.incarnation_id))
      return result.session_id
    }
    const result = await call<{ project_id: string; session_id: string }>(projectPath(id) + "/manager", "POST", {})
    ensure(result.project_id === id && safeId(result.session_id) && result.session_id !== supervisorId)
    return result.session_id
  }
  async function sessions(id: string, offset = 0, category = "") {
    const query =
      category === "none" ? "&uncategorized=true" : category ? "&category=" + encodeURIComponent(category.slice(1)) : ""
    const result = await call<ProjectSessions>(
      "sessions?kind=root&project_id=" + encodeURIComponent(id) + "&limit=60&offset=" + offset + query,
    )
    ensure(
      Number.isSafeInteger(result.total) &&
        result.total >= 0 &&
        Array.isArray(result.sessions) &&
        result.sessions.every((s) => s.project_id === id && s.kind === "root" && safeId(s.id)) &&
        new Set(result.sessions.map((s) => s.id)).size === result.sessions.length,
    )
    return result
  }
  async function categories(id: string) {
    const result = await call<{ categories: { name: string; session_count: number }[] }>(
      projectPath(id) + "/session-categories",
    )
    ensure(
      Array.isArray(result.categories) &&
        result.categories.every(
          (c) => typeof c.name === "string" && c.name.trim() && Number.isSafeInteger(c.session_count),
        ),
    )
    return result.categories
  }
  async function session(id: string, project: string | null, createdAt?: string) {
    ensure(safeId(id))
    const { session } = await call<{ session: ProjectSession }>("sessions/" + encodeURIComponent(id))
    ensure(
      session.id === id &&
        session.kind === "root" &&
        (session.project_id ?? null) === project && (project !== null || id === supervisorId) &&
        (!createdAt || createdAt === session.created_at),
    )
    // Legacy roots can omit the token or send null. Keep all project visits
    // and linked tickets on the same representation as the chat snapshot.
    const birth = session.root_mode_birth_token ?? undefined
    ensure(birth === undefined || validSessionBirth(birth))
    return { ...session, root_mode_birth_token: birth }
  }
  async function inventory(id: string) {
    const result = await call<Inventory>(projectPath(id) + "/worktrees")
    ensure(
      result.project_id === id &&
        Array.isArray(result.repositories) &&
        result.repositories.every((r) => Array.isArray(r.worktrees) && typeof r.path === "string"),
    )
    return result
  }
  async function createTree(p: ProjectManifest, repository: string, root: string, name: string, branch: string) {
    ensure(
      hostPath(repository) &&
        hostPath(root) &&
        /^[a-zA-Z0-9_-]{1,80}$/.test(name) &&
        branch &&
        branch !== "HEAD" &&
        !branch.startsWith("-") &&
        !branch.includes("\0") &&
        !/[\r\n]/.test(branch),
    )
    await owner()
    const current = await manifest(p.id)
    if (current.status !== "active" || current.revision !== p.revision) throw Error("conflict")
    // Git may have created the checkout even when the HTTP reply is lost. Never replay this POST.
    const result = await call<{ path: string }>(projectPath(p.id) + "/worktrees", "POST", {
      repository,
      root,
      name,
      branch,
    })
    ensure(hostPath(result.path))
    return result.path
  }
  async function approvals() {
    const data = await call<{
      approvals: {
        session_id: string
        created_at: string
        title: string
        pending: { has_pending_question: boolean; interaction_kind: string }
      }[]
    }>("supervisor/default/approvals")
    ensure(
      Array.isArray(data.approvals) &&
        data.approvals.length <= 8 &&
        data.approvals.every(
          (row) =>
            safeId(row.session_id) &&
            Number.isFinite(Date.parse(row.created_at)) &&
            typeof row.title === "string" &&
            row.pending.has_pending_question === true &&
            row.pending.interaction_kind === "permission",
        ),
    )
    return data.approvals.map(({ session_id, created_at, title }) => ({ session_id, created_at, title }))
  }
  async function pending(id: string, birth: string, token?: string) {
    ensure(safeId(id) && Number.isFinite(Date.parse(birth)))
    const { session } = await call<{ session: ProjectSession }>("sessions/" + encodeURIComponent(id))
    ensure(session.id === id && session.created_at === birth && session.kind === "root")
    if (token) ensure(session.root_mode_birth_token === token)
    return id
  }
  return {
    owner,
    onAccessLost,
    admitted: () => admitted && account(),
    version: () => version,
    call,
    approvals,
    pending,
    list,
    verifiedProjects,
    manifest,
    resources,
    folder,
    validate,
    mutate,
    manager,
    sessions,
    categories,
    session,
    inventory,
    createTree,
  }
}
export type ProjectClient = ReturnType<typeof projectClient>
