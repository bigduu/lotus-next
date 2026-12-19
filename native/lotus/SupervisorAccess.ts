import { request } from "./BambooSession"
import { jsonBody, requireRecord as verify } from "./WorkbenchParts"
import {
  canWriteManagedSessions,
  decodeManagedSessionReceipt,
  decodeManagedSessions,
  managedSessionId,
  type ManagedSessionIntent,
  type ManagedSessionsResponse,
  type ManagedSessionLink,
} from "../../src/services/supervisorScope/managedSessionProtocol"
import {
  canWriteProjectScope,
  decodeProjectScope,
  decodeProjectScopeReceipt,
  projectId,
  sameProjects,
  sameSupervisor,
  record,
} from "../../src/services/supervisorScope/projectScopeProtocol"
import type { ProjectScopeResponse } from "../../src/services/supervisorScope/types"

export type Directory = {
  projects: ProjectScopeResponse
  links: ManagedSessionsResponse
}
type Target = { id: string; created: string; project: string }
export type Review =
  | { type: "projects"; projects: string[] }
  | { type: "session"; id: string; enable: boolean; target?: Target }

export function supervisorDirectory(base: string, signal: AbortSignal) {
  const root = base + "/api/v1/"
  const path = "supervisor/default/"
  async function call(endpoint: string, body?: unknown, method = "PUT") {
    verify(!signal.aborted)
    const response = await request(root + endpoint, {
      ...(body === undefined ? {} : jsonBody(body, method)),
      cache: "no-store",
      signal: AbortSignal.any([signal, AbortSignal.timeout(10000)]),
    })
    const data: unknown = await response.json()
    verify(!signal.aborted)
    return data
  }
  async function load(after?: string, search = ""): Promise<Directory> {
    if (after !== undefined) verify(managedSessionId(after))
    const query =
      after || search
        ? "?limit=20" +
          (after ? "&after=" + encodeURIComponent(after) : "") +
          (search ? "&query=" + encodeURIComponent(search) : "")
        : ""
    const [scope, list] = await Promise.all([call(path + "scope"), call(path + "sessions" + query)])
    const projects = decodeProjectScope(scope)
    const links = decodeManagedSessions(list)
    verify(
      sameSupervisor(projects.scope.supervisor, links.scope.supervisor) &&
        projects.scope.state_revision === links.scope.state_revision &&
        sameProjects(projects.scope.allowed_projects, links.scope.allowed_projects) &&
        !!projects.management_access === !!links.management_access &&
        projects.owner_authorization.available &&
        links.owner_authorization.available &&
        (!after || links.next_after !== after),
    )
    return { projects, links }
  }
  async function preview(directory: Directory, row: ManagedSessionLink) {
    const { links } = directory
    const target = row.current_user_target
    verify(
      links.sessions.includes(row) &&
        links.management_access &&
        links.capabilities.current_user_bound_history_v1 &&
        target,
    )
    const supervisor = links.scope.supervisor
    const result = record(
      await call(path + "sessions/" + encodeURIComponent(row.session_id) + "/history", { supervisor, target }, "POST"),
    )
    const seen = record(result?.current_user_target)
    const owner = record(result?.supervisor)
    verify(
      result &&
        seen &&
        owner &&
        owner.session_id === supervisor.session_id &&
        owner.incarnation_id === supervisor.incarnation_id &&
        result.session_id === row.session_id &&
        Object.entries(target).every(([k, v]) => seen[k] === v) &&
        result.history_snapshot_source === "durable" &&
        Array.isArray(result.messages),
    )
    return result.messages
      .flatMap((msg) => {
        const m = record(msg)
        return m && (m.role === "user" || m.role === "assistant") && typeof m.content === "string" && m.content
          ? [{ role: String(m.role), body: m.content.slice(0, 8192) }]
          : []
      })
      .slice(-12)
  }
  async function change(observed: Directory, review: Review) {
    const { supervisor, state_revision, allowed_projects } = observed.links.scope
    const before = await load()
    verify(
      sameSupervisor(supervisor, before.links.scope.supervisor) &&
        state_revision === before.links.scope.state_revision &&
        sameProjects(allowed_projects, before.links.scope.allowed_projects) &&
        !before.links.management_access &&
        !observed.links.management_access,
    )
    const proof = { incarnation_id: supervisor.incarnation_id, expected_state_revision: state_revision }
    if (review.type === "projects") {
      const ids = review.projects
      verify(
        canWriteProjectScope(observed.projects) &&
          canWriteProjectScope(before.projects) &&
          ids.length <= 64 &&
          ids.every(projectId) &&
          new Set(ids).size === ids.length &&
          !sameProjects(ids, allowed_projects),
      )
      const result = record(await call(path + "scope", { ...proof, allowed_projects: ids }))
      const receipt = decodeProjectScopeReceipt(result?.receipt, {
        supervisor,
        expected_state_revision: state_revision,
        mutation: { kind: "configure_project_scope", allowed_projects: ids },
      })
      const current = await load()
      verify(
        !current.projects.management_access &&
          sameSupervisor(supervisor, current.projects.scope.supervisor) &&
          current.projects.scope.state_revision === receipt.state_revision &&
          sameProjects(ids, current.projects.scope.allowed_projects),
      )
      return current
    }
    const { id, enable, target } = review
    verify(canWriteManagedSessions(observed.links) && canWriteManagedSessions(before.links) && managedSessionId(id))
    const existing = before.links.sessions.find((link) => link.session_id === id)
    verify(JSON.stringify(existing) === JSON.stringify(observed.links.sessions.find((link) => link.session_id === id)))
    if (enable) {
      verify(
        !existing?.authorized &&
          !existing?.authorization_error &&
          target &&
          target.id === id &&
          allowed_projects.includes(target.project),
      )
      const session = record(record(await call("sessions/" + encodeURIComponent(id)))?.session)
      verify(
        session &&
          session.kind === "root" &&
          session.id === id &&
          session.created_at === target.created &&
          Number.isFinite(Date.parse(target.created)) &&
          session.project_id === target.project,
      )
    } else verify(existing?.enabled)
    const intent: ManagedSessionIntent = {
      supervisor,
      expected_state_revision: state_revision,
      target_session_id: id,
      enabled: enable,
    }
    const result = record(await call(path + "sessions/" + encodeURIComponent(id), { ...proof, enabled: enable }))
    const receipt = decodeManagedSessionReceipt(result?.receipt, intent)
    const current = await load()
    const link = current.links.sessions.find((item) => item.session_id === id)
    verify(
      !current.links.management_access &&
        sameSupervisor(supervisor, current.links.scope.supervisor) &&
        receipt.state_revision === current.links.scope.state_revision &&
        receipt.link_revision === (link?.link_revision ?? null) &&
        (enable
          ? link?.enabled &&
            link.authorized &&
            link.target_created_at === target?.created &&
            link.target_project_id === target?.project
          : !link?.enabled),
    )
    return current
  }
  return { load, change, preview }
}
