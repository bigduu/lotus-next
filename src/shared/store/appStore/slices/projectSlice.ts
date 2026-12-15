/**
 * Project slice (ID-normalized store).
 *
 * Projects are stored by opaque `id`. Bamboo's list endpoint returns
 * summaries; the full manifest (with `workspace_bindings`) arrives through
 * `getProject`. The slice preserves manifest-level fields when a newer
 * summary without them arrives, and tracks which ids actually had their
 * detail loaded (`detail_loaded`) so `ensureProject` can tell a real manifest
 * apart from a summary synthesis. Ids that returned 404 are tombstoned
 * (`projectsMissing`) to avoid an unbounded refetch loop for sessions
 * referencing deleted or invisible Projects.
 */
import type { StateCreator } from "zustand/vanilla";
import {
  projectService,
  type CreateProjectRequest,
  type PatchProjectRequest,
  type ProjectManifest,
  type ProjectResourceSummary,
  type ProjectSummary,
  type WorkspaceBindingRequest,
  NO_PROJECT_ID,
} from "@services/project";
import { isApiError } from "@services/api";
import type { AppState } from "..";

/** Stored record: the API manifest plus internal bookkeeping. */
type StoredProject = ProjectManifest & {
  /** True once the full manifest (bindings etc.) came from the API. */
  detail_loaded?: boolean;
  /** Revision of the actual payload, before a feed event advertises a newer one. */
  confirmed_revision?: number;
};

/** A whole-sidebar CAS must use the revision that belongs to its snapshot. */
export const confirmedProjectRevision = (project: ProjectManifest): number =>
  (project as StoredProject).confirmed_revision ?? project.revision;

export interface ProjectSlice {
  projects: Record<string, ProjectManifest>;
  projectsLoading: boolean;
  projectsError: string | null;
  projectsLoadedAt: number | null;
  /** null = unknown; false = backend does not expose the Project API. */
  projectsAvailable: boolean | null;
  /** Tombstones for ids that 404'd — sessions may keep referencing them. */
  projectsMissing: Record<string, true>;
  projectResources: Record<string, ProjectResourceSummary>;
  projectResourcesLoading: Record<string, boolean>;
  projectResourcesError: Record<string, string | null>;

  loadProjects: () => Promise<void>;
  ensureProject: (projectId: string, opts?: { force?: boolean }) => Promise<void>;
  createProject: (req: CreateProjectRequest) => Promise<ProjectManifest>;
  openProjectManager: (projectId: string) => Promise<string>;
  updateProject: (
    projectId: string,
    revision: number,
    req: PatchProjectRequest,
  ) => Promise<ProjectManifest>;
  archiveProject: (projectId: string, revision: number) => Promise<ProjectManifest>;
  unarchiveProject: (projectId: string, revision: number) => Promise<ProjectManifest>;
  bindWorkspace: (
    projectId: string,
    revision: number,
    req: WorkspaceBindingRequest,
  ) => Promise<ProjectManifest>;
  unbindWorkspace: (projectId: string, revision: number, path: string) => Promise<ProjectManifest>;
  loadProjectResources: (projectId: string) => Promise<ProjectResourceSummary>;
  applyProjectEvent: (event: ProjectAccountEvent) => void;
}

/** Account-feed event shape for Project lifecycle. */
export interface ProjectAccountEvent {
  type: "project_created" | "project_updated" | "project_archived";
  project_id: string;
  revision: number;
}

const isManifest = (project: ProjectSummary | ProjectManifest): project is ProjectManifest =>
  Array.isArray((project as ProjectManifest).workspace_bindings);

const createProjectKey = (id: string | null | undefined): string | null => {
  if (!id || id === NO_PROJECT_ID) return null;
  return id;
};

const clearActiveProjectPreference = (): void => {
  try {
    if (typeof localStorage === "undefined") return;
    localStorage.removeItem("lotus_active_project_v1");
  } catch {
    // Best-effort cleanup.
  }
};

export const createProjectSlice: StateCreator<AppState, [], [], ProjectSlice> = (set, get) => {
  // In-flight dedupe for ensureProject: concurrent lazy loads and forced
  // event-driven refetches share one request per Project id.
  const projectInflight = new Map<string, Promise<void>>();
  // Discard the retired global destination. New drafts own their Project choice.
  clearActiveProjectPreference();

  return {
    projects: {},
    projectsLoading: false,
    projectsError: null,
    projectsLoadedAt: null,
    projectsAvailable: null,
    projectsMissing: {},
    projectResources: {},
    projectResourcesLoading: {},
    projectResourcesError: {},

    loadProjects: async () => {
      set({ projectsLoading: true, projectsError: null });
      try {
        const list = await projectService.listProjects();
        set((state) => {
          // The remote list is authoritative: ids absent from it were
          // deleted (or are invisible) and are pruned instead of lingering
          // as stale tombstones. Manifest-only fields of surviving ids are
          // preserved via mergeProjectIntoMap.
          const projects: Record<string, ProjectManifest> = {};
          for (const item of list.projects) {
            const existing = state.projects[item.id];
            if (existing) projects[item.id] = existing;
          }
          for (const item of list.projects) {
            mergeProjectIntoMap(projects, item);
          }

          return {
            projects,
            projectsLoading: false,
            projectsLoadedAt: Date.now(),
            projectsAvailable: true,
            projectsError: null,
          };
        });
      } catch (error) {
        // 404 means the backend predates the Project API. Anything else
        // (network, 5xx) leaves availability unknown so the UI does not
        // misreport a transient failure as "feature missing".
        const unavailable = isApiError(error) && error.status === 404;
        set((state) => ({
          projectsLoading: false,
          projectsError: error instanceof Error ? error.message : String(error),
          projectsAvailable: unavailable ? false : state.projectsAvailable,
        }));
        throw error;
      }
    },

    ensureProject: async (projectId, opts) => {
      const id = createProjectKey(projectId);
      if (!id) return;
      if (get().projectsMissing[id]) return;
      const existing = get().projects[id] as StoredProject | undefined;
      if (!opts?.force && existing?.detail_loaded) return;

      const inflight = projectInflight.get(id);
      if (inflight) {
        await inflight;
        return;
      }

      const request = (async () => {
        try {
          const manifest = await projectService.getProject(id);
          set((state) => {
            const projects = { ...state.projects };
            mergeProjectIntoMap(projects, manifest);
            const projectsMissing = { ...state.projectsMissing };
            delete projectsMissing[id];
            return { projects, projectsMissing };
          });
        } catch (error) {
          if (isApiError(error) && error.status === 404) {
            set((state) => {
              const projects = { ...state.projects };
              delete projects[id];
              return {
                projects,
                projectsMissing: { ...state.projectsMissing, [id]: true },
              };
            });
            return;
          }
          throw error;
        }
      })();
      projectInflight.set(id, request);
      try {
        await request;
      } finally {
        projectInflight.delete(id);
      }
    },

    createProject: async (req) => {
      const manifest = await projectService.createProject(req);
      set((state) => {
        const projects = { ...state.projects };
        mergeProjectIntoMap(projects, manifest);
        return { projects };
      });
      return manifest;
    },

    openProjectManager: async (projectId) => {
      const sessionId = await projectService.openProjectManager(projectId);
      if (get().projects[projectId]?.project_manager_session_id === sessionId) return sessionId;
      // Read the manifest after the open so a pre-creation snapshot cannot
      // replace the new binding or leave Project edits on the old revision.
      const manifest = await projectService.getProject(projectId);
      set((state) => {
        if (!state.projects[projectId]) return state;
        const projects = { ...state.projects };
        mergeProjectIntoMap(projects, {
          ...manifest,
          // The open receipt is also sufficient on hosts before the read field.
          project_manager_session_id: manifest.project_manager_session_id === undefined
            ? sessionId
            : manifest.project_manager_session_id,
        });
        return { projects };
      });
      return sessionId;
    },

    updateProject: async (projectId, revision, req) => {
      const id = createProjectKey(projectId);
      if (!id) throw new Error("Invalid project id");
      const manifest = await projectService.patchProject(id, revision, req);
      set((state) => {
        const projects = { ...state.projects };
        mergeProjectIntoMap(projects, manifest);
        return { projects };
      });
      return manifest;
    },

    archiveProject: async (projectId, revision) => {
      const id = createProjectKey(projectId);
      if (!id) throw new Error("Invalid project id");
      const manifest = await projectService.archiveProject(id, revision);
      set((state) => {
        const projects = { ...state.projects };
        mergeProjectIntoMap(projects, manifest);
        return { projects };
      });
      return manifest;
    },

    unarchiveProject: async (projectId, revision) => {
      const id = createProjectKey(projectId);
      if (!id) throw new Error("Invalid project id");
      const manifest = await projectService.unarchiveProject(id, revision);
      set((state) => {
        const projects = { ...state.projects };
        // Merge only the canonical response. mergeProjectIntoMap rejects an
        // out-of-order response, so a late restore can never roll a newer
        // archive/update backward.
        mergeProjectIntoMap(projects, manifest);
        // Restoring is not a selection action. Keep the current creation
        // default and session grouping stable even when another Project was
        // active while this request completed.
        return { projects };
      });
      return manifest;
    },

    bindWorkspace: async (projectId, revision, req) => {
      const id = createProjectKey(projectId);
      if (!id) throw new Error("Invalid project id");
      const manifest = await projectService.bindWorkspace(id, revision, req);
      set((state) => {
        const projects = { ...state.projects };
        mergeProjectIntoMap(projects, manifest);
        return { projects };
      });
      return manifest;
    },

    unbindWorkspace: async (projectId, revision, path) => {
      const id = createProjectKey(projectId);
      if (!id) throw new Error("Invalid project id");
      const manifest = await projectService.unbindWorkspace(id, revision, { path });
      set((state) => {
        const projects = { ...state.projects };
        mergeProjectIntoMap(projects, manifest);
        return { projects };
      });
      return manifest;
    },

    loadProjectResources: async (projectId) => {
      const id = createProjectKey(projectId);
      if (!id) throw new Error("Invalid project id");
      set((state) => ({
        projectResourcesLoading: { ...state.projectResourcesLoading, [id]: true },
        projectResourcesError: { ...state.projectResourcesError, [id]: null },
      }));
      try {
        const summary = await projectService.getProjectResources(id);
        set((state) => ({
          projectResources: { ...state.projectResources, [id]: summary },
          projectResourcesLoading: { ...state.projectResourcesLoading, [id]: false },
        }));
        return summary;
      } catch (error) {
        set((state) => ({
          projectResourcesLoading: { ...state.projectResourcesLoading, [id]: false },
          projectResourcesError: {
            ...state.projectResourcesError,
            [id]: error instanceof Error ? error.message : String(error),
          },
        }));
        throw error;
      }
    },

    applyProjectEvent: (event) => {
      if (
        event.type !== "project_created" &&
        event.type !== "project_updated" &&
        event.type !== "project_archived"
      ) {
        return;
      }
      const id = createProjectKey(event.project_id);
      if (!id) return;

      const existing = get().projects[id];
      if (existing && event.revision < existing.revision) return;

      // Bamboo's project events carry only {project_id, revision} — a rename
      // or binding change is NOT in the payload. Refetch the authoritative
      // manifest (deduped in ensureProject) so the UI never shows a stale
      // name until the next full reload.
      get()
        .ensureProject(id, { force: true })
        .then(() => {
          const current = get().projects[id];
          if (current && confirmedProjectRevision(current) < current.revision) {
            // An earlier in-flight read may predate this event's revision.
            return get().ensureProject(id, { force: true });
          }
        })
        .catch(() => {
          // 404s tombstone inside ensureProject; other failures leave the
          // last-known manifest in place.
        });

      if (!existing) return;
      set((state) => {
        const current = state.projects[id];
        if (!current || event.revision < current.revision) return state;
        const projects = { ...state.projects };
        projects[id] = {
          ...current,
          status: event.type === "project_archived" ? "archived" : current.status,
          revision: event.revision,
          updated_at: new Date().toISOString(),
        };
        return { projects };
      });
    },
  };
};

/**
 * Merge a ProjectSummary or ProjectManifest into a normalized map. Preserves
 * the manifest-only `workspace_bindings` field when the incoming payload is a
 * newer summary without that array, and marks records
 * whose detail genuinely came from the API (`detail_loaded`).
 */
function mergeProjectIntoMap(
  map: Record<string, ProjectManifest>,
  project: ProjectSummary | ProjectManifest,
): void {
  const existing = map[project.id] as StoredProject | undefined;
  if (existing && project.revision < existing.revision) return;

  const managerSession = project.project_manager_session_id !== undefined
    ? project.project_manager_session_id
    : existing?.project_manager_session_id;

  if (isManifest(project)) {
    map[project.id] = {
      ...project,
      project_manager_session_id: managerSession,
      detail_loaded: true,
      confirmed_revision: project.revision,
    } as StoredProject;
    return;
  }

  const next: StoredProject = {
    ...project,
    project_manager_session_id: managerSession,
    schema_version: existing?.schema_version ?? 1,
    workspace_bindings: existing?.workspace_bindings ?? [],
    detail_loaded: existing?.detail_loaded ?? false,
    confirmed_revision: project.revision,
  };
  map[project.id] = next;
}

export { NO_PROJECT_ID };
export type { ProjectManifest, ProjectSummary };
