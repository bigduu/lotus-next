/**
 * Project domain types.
 *
 * Mirrors the Bamboo Project API contract (bigduu/Bamboo-agent#674).
 * Field names are snake_case to match backend JSON directly, consistent with the
 * existing AgentService DTOs in `services/chat`.
 */

export type ProjectStatus = "active" | "archived";
export type ProjectPathStatus = "configured" | "needs_selection" | "needs_configuration";

export interface WorkspaceBinding {
  path: string;
  label?: string | null;
  git_common_dir?: string | null;
}

/** Durable sidebar organization, independent of session execution metadata. */
export interface ProjectSidebar {
  sections: { id: string; name: string }[];
  session_sections: Record<string, string | null>;
  hidden_legacy: boolean;
}

export interface ProjectSummary {
  id: string;
  name: string;
  description?: string | null;
  /** Optional user-defined sidebar grouping, persisted by Bamboo. */
  section?: string | null;
  /** null = not initialized; absent = backend predates durable sections. */
  sidebar?: ProjectSidebar | null;
  status: ProjectStatus;
  revision: number;
  resource_revision: number;
  /** Primary user source/work folder. Distinct from Bamboo's internal project home. */
  project_path: string | null;
  /** Migration/configuration state for the authoritative primary path. */
  project_path_status: ProjectPathStatus;
  /** Default for user-started Project chats. Absent on older Bamboo servers. */
  new_chat_worktree?: boolean;
  /** The owner-visible Project Manager conversation, if provisioned. */
  project_manager_session_id?: string | null;
  /** Primary path plus additional workspace bindings. */
  workspace_count: number;
  created_at: string;
  updated_at: string;
}

export interface ProjectManifest extends ProjectSummary {
  schema_version: number;
  workspace_bindings: WorkspaceBinding[];
}

export interface ProjectListResponse {
  projects: ProjectSummary[];
}

export interface CreateProjectRequest {
  name: string;
  description?: string | null;
  /** Required primary user source/work folder for every newly-created Project. */
  project_path: string;
  workspace_bindings?: WorkspaceBinding[];
}

export interface PatchProjectRequest {
  name?: string;
  description?: string | null;
  /** `null` removes the Project from its current Section. */
  section?: string | null;
  /** CAS-updated primary folder; never inferred from workspace binding order. */
  project_path?: string;
  new_chat_worktree?: boolean;
  sidebar?: ProjectSidebar;
  /** One-time import; Bamboo filters stale assignments and never overwrites a snapshot. */
  import_sidebar?: ProjectSidebar;
}

export interface WorkspaceBindingRequest {
  path: string;
  label?: string | null;
  git_common_dir?: string | null;
}

export interface ProjectResourceKind {
  kind: "settings" | "skills" | "commands" | "memory" | "artifacts" | "state";
  present: boolean;
  item_count: number;
}

export interface ProjectResourceSummary {
  project_id: string;
  resource_revision: number;
  resources: ProjectResourceKind[];
}

export interface ProjectServiceOptions {
  requestTimeoutMs?: number;
}

/** Sentinel value for sessions that have no Project assignment. */
export const NO_PROJECT_ID = "__unassigned__";

/** Group key for sessions without a Project in sidebar projections. */
export const NO_PROJECT_GROUP_KEY = "__no_project__";

export interface DubhiveClient {
  profile: string
  device_id: string
  name: string
  target_id: string
  target_name: string
  target_url?: string | null
  projects: { id: string; name: string; key: string | null }[]
}
