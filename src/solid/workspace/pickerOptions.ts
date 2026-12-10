import type { ProjectSummary } from "@services/project"
import { environmentPathName } from "../chat/environment/environmentSources"
import type { PickerOption } from "../ui/searchable-picker"

export function projectPickerOption(project: ProjectSummary): PickerOption {
  return { value: project.id, label: project.name, detail: project.project_path ?? undefined }
}

export function repositoryPickerOption(path: string): PickerOption {
  return { value: path, label: environmentPathName(path), detail: path }
}
