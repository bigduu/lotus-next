import { backendSupports, onBackendFeatures } from "@/lib/backendFeatures"
import { workspaceService } from "@services/workspace"
import type { FolderScope } from "@services/workspace/types"
import { createExternalSnapshot } from "../chat/snapshots"
import { createUiText } from "../shell/uiText"

const WORKSPACE_FOLDER_PICKER_FEATURE = "workspace_folder_picker"
const drivePath = /^[A-Za-z]:[\\/]/
const sharePath = /^\\\\[^\\]+\\[^\\]+/

export function isAbsoluteHostFolder(path: string): boolean {
  return path.startsWith("/") || drivePath.test(path) || sharePath.test(path)
}

export function folderPrefix(path: string) {
  if (!isAbsoluteHostFolder(path)) return null
  const windows = drivePath.test(path) || sharePath.test(path)
  const slash = path.lastIndexOf("/")
  const index = windows ? Math.max(slash, path.lastIndexOf("\\")) : slash
  const separator = path[index]!
  const parent = path.slice(0, index)
  if (windows && sharePath.test(path) && !sharePath.test(parent)) return null
  const directory = !parent || /^[A-Za-z]:$/.test(parent) ? parent + separator : parent
  return { directory, prefix: path.slice(index + 1).toLocaleLowerCase(), separator }
}

export function createWorkspaceFolderSelection() {
  const text = createUiText()
  const scope = createExternalSnapshot(onBackendFeatures, (): FolderScope | undefined =>
    backendSupports(WORKSPACE_FOLDER_PICKER_FEATURE) ? "workspace" : undefined)

  async function validate(path: string, signal?: AbortSignal) {
    const result = await workspaceService.validatePath(path, { scope: scope(), signal })
    if (!result.is_valid || typeof result.path !== "string" || !result.path.trim()) {
      throw new Error(result.error_message || text("invalid_path_1f83ecf9"))
    }
    return result.path
  }

  return { scope, validate }
}
