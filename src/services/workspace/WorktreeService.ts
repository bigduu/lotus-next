import { apiClient } from "../api"

export const WORKTREE_ROOT_VALIDATION_FEATURE = "worktree_root_validation"

export interface WorktreePreferences {
  default_root?: string | null
  project_roots?: Record<string, string>
}
export interface GitWorktree {
  path: string
  /** Escaped labels are display-only and must never become filesystem targets. */
  path_encoding?: "utf-8" | "escaped"
  branch: string | null
  head: string
  locked: boolean
  prunable: boolean
  dirty: boolean | null
  error: string | null
  occupied: boolean
  /** Backend ownership snapshot; session creation still validates the workspace. */
  project_owned?: boolean
  /** False for Git metadata, unavailable paths, and display-only path labels. */
  openable?: boolean
  sessions: { id: string; title: string; active: boolean }[]
}
export interface WorktreeRepository {
  path: string
  common_dir?: string
  error: string | null
  warnings?: string[]
  worktrees: GitWorktree[]
}
export interface ProjectWorktrees {
  project_id: string
  default_root: string | null
  default_root_source?: "global" | "project" | null
  repositories: WorktreeRepository[]
}
export const worktreeService = {
  preferences: () => apiClient.get<WorktreePreferences>("worktrees/preferences"),
  validateRoot: (root: string, signal: AbortSignal) =>
    apiClient.post<{ path: string }>("worktrees/validate-root", { root }, { signal }),
  saveRoot: (root: string | null, projectId?: string) =>
    apiClient.putOnce<WorktreePreferences>("worktrees/preferences", { root, ...(projectId ? { project_id: projectId } : {}) }),
  list: (projectId: string, { sourcesOnly = false }: { sourcesOnly?: boolean } = {}) =>
    apiClient.get<ProjectWorktrees>(`projects/${encodeURIComponent(projectId)}/worktrees${sourcesOnly ? "?sources_only=true" : ""}`),
  create: (projectId: string, request: { repository: string; root: string; name: string; branch: string }) =>
    apiClient.postOnce<{ path: string; project_owned_at_revision?: number | null }>(
      `projects/${encodeURIComponent(projectId)}/worktrees`, request,
    ),
}
