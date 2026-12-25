import { backendSupports } from "@/lib/backendFeatures"
import { apiClient, getBackendStorageScope, isApiError } from "@services/api"
import { workspaceService } from "@services/workspace"
import { isAbsoluteHostFolder } from "../../workspace/workspaceFolderSelection"
import { validPath } from "./references"

export type AnalysisWorkspace = { path: string; backend: string }

export async function checkAnalysisWorkspace(workspace: AnalysisWorkspace, signal?: AbortSignal) {
  const { path, backend } = workspace
  if (backend !== getBackendStorageScope()) return { error: "analysis_changed" } as const
  if (!backendSupports("workspace_folder_picker")) return { error: "analysis_unsupported" } as const
  if (!validPath(path) || !isAbsoluteHostFolder(path)) return { error: "analysis_invalid" } as const
  const tools = await apiClient.get<{ tools: string[] }>("bamboo/tools", { signal }).catch(() => null)
  if (!Array.isArray(tools?.tools) || !tools.tools.includes("Read")) return { error: "analysis_tools" } as const
  if (backend !== getBackendStorageScope()) return { error: "analysis_changed" } as const
  try {
    // Scoped validation resolves the directory inside the host root and opens it for listing.
    const result = await workspaceService.validatePath(path, { scope: "workspace", signal })
    if (result.is_valid !== true || typeof result.path !== "string" || !validPath(result.path) ||
        !isAbsoluteHostFolder(result.path)) return { error: "analysis_failed" } as const
    return { workspace: { path: result.path, backend } }
  } catch (error) {
    const status = isApiError(error) ? error.status : 0
    return { error: status === 401 || status === 403 ? "analysis_folder_denied"
      : status === 404 ? "analysis_folder_missing" : "analysis_failed" } as const
  }
}
