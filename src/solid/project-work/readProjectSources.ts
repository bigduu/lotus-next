import { apiClient, getBackendStorageScope, isApiError } from "@services/api"
import { jianduMemoryApi, JianduMemoryApiError, sameJianduProjectContext, type JianduProjectContext } from "@services/memory/jianduMemoryApi"
import type { ProjectManifest } from "@services/project"
import { projectBoardClient, type ProjectBoardPage, type ProjectBoardTicket } from "@services/tickets/projectBoard"
import { verifiedArtifact } from "./verifiedArtifact"
import { workspaceService } from "@services/workspace/WorkspaceService"
import { deliveryFacts } from "@/lib/project-work/delivery"

export interface SourceScope {
  project: ProjectManifest
  session: string | null
  host: string
  signal: AbortSignal
}

export class ScopeChanged extends Error {}

export function sourceError(error: unknown): "project_sources_changed" | "project_usage_denied" | "project_sources_unavailable" {
  if (error instanceof ScopeChanged) return "project_sources_changed"
  if (isApiError(error) && [401, 403].includes(error.status)
    || error instanceof JianduMemoryApiError && error.code === "access_denied") return "project_usage_denied"
  return "project_sources_unavailable"
}

export function sourceKey(project: ProjectManifest) {
  return JSON.stringify([project.id, project.created_at, project.revision, project.resource_revision,
    project.status, project.project_path, project.project_path_status])
}

export function checkScope(scope: SourceScope) {
  if (scope.signal.aborted || getBackendStorageScope() !== scope.host) throw new ScopeChanged()
}

export async function confirmProject(scope: SourceScope) {
  checkScope(scope)
  const { project, signal } = scope
  const latest = await apiClient.getOnce<ProjectManifest>("projects/" + encodeURIComponent(project.id), { signal, cache: "no-store" })
  checkScope(scope)
  if (latest?.status !== "active" || sourceKey(latest) !== sourceKey(project)) throw new ScopeChanged()
}

export function relativeFile(root: string, path: string) {
  if (typeof path !== "string" || /\p{Cc}/u.test(path)) return
  const prefix = /[\\/]$/.test(root) ? root : root + (root.includes("\\") ? "\\" : "/")
  if (!path.startsWith(prefix)) return
  const relative = path.slice(prefix.length)
  if (relative.split(/[\\/]/).some(part => !part || part.startsWith("."))) return
  return relative
}

export async function projectFiles(scope: SourceScope) {
  checkScope(scope)
  const root = scope.project.project_path
  if (!root || scope.project.project_path_status !== "configured") throw new ScopeChanged()
  const files = await workspaceService.listWorkspaceFiles(root, { max_entries: 500, max_depth: 3, include_hidden: false, signal: scope.signal })
  checkScope(scope)
  return [...new Set(files.flatMap(file => {
    const name = file?.is_directory === false && relativeFile(root, file.path)
    return name ? [name] : []
  }))].sort()
}

export async function memoryContext(scope: SourceScope, expected?: JianduProjectContext) {
  checkScope(scope)
  if (!scope.session) throw new ScopeChanged()
  const context = await jianduMemoryApi.resolveProjectContext(scope.session)
  checkScope(scope)
  if (context.projectId !== scope.project.id || expected && !sameJianduProjectContext(expected, context)) throw new ScopeChanged()
  return context
}

export async function decision(scope: SourceScope, context: JianduProjectContext, id: string) {
  const current = await memoryContext(scope, context)
  const record = await jianduMemoryApi.getProjectMemory(current, id)
  await memoryContext(scope, current)
  if (record.status !== "active" || record.type !== "project") throw new ScopeChanged()
  return record
}

export async function readResult(scope: SourceScope, page: ProjectBoardPage, ticket: ProjectBoardTicket) {
  checkScope(scope)
  if (page.data.project_id !== scope.project.id || !page.data.rows.some(row => row.ticket === ticket)) throw new ScopeChanged()
  const view = await projectBoardClient.inspect(ticket.id, page.snapshot, scope.signal, ["assignments", "submissions"])
  checkScope(scope)
  const facts = deliveryFacts(ticket, view, page.snapshot.authority_epoch)
  if (!facts?.submission) throw new ScopeChanged()
  const hashes = facts.submission.artifacts.flatMap(a =>
    a && /^[a-f0-9]{64}$/.test(a.sha256) && a.uri === "artifact://ticket/" + a.sha256 ? [a.sha256] : [])
  return { id: facts.submission.id, session: facts.session, hashes: [...new Set(hashes)] }
}

export async function artifactReference(scope: SourceScope, page: ProjectBoardPage, ticket: ProjectBoardTicket, hash: string) {
  checkScope(scope)
  const latest = await projectBoardClient.page(scope.project.id, false, undefined, scope.signal)
  if (latest.snapshot.commit !== page.snapshot.commit || latest.snapshot.authority_epoch !== page.snapshot.authority_epoch
    || latest.snapshot.seq !== page.snapshot.seq) throw new ScopeChanged()
  const record = await readResult(scope, page, ticket)
  if (!record.hashes.includes(hash)) throw new ScopeChanged()
  await verifiedArtifact(hash)
  checkScope(scope)
  return JSON.stringify({ project_id: scope.project.id, ticket: ticket.id, generation: ticket.generation,
    submission: record.id, artifact: "artifact://ticket/" + hash })
}
