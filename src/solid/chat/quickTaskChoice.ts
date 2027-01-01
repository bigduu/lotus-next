import type { ProjectManifest } from "@services/project"
import { normalizeCategory } from "@services/chat/sessionCategory"
import type { Classification } from "@services/chat/quickTaskCreation"

export type TaskChoice = Classification | { kind: "new"; name: string }
export type QuickEntry = {
  projectId: string | null
  choice: TaskChoice
  projects: Record<string, ProjectManifest>
  disabled: boolean
  deliveryPending: boolean
  onChange: (project: string, choice: TaskChoice) => void
  onSubmit: () => void
  onOpen: (id: string, project: string | null) => void
  membership: string
}
export const classification = (choice: TaskChoice): Classification | undefined => {
  if (choice.kind !== "new") return choice
  const category = normalizeCategory(choice.name)
  return category ? { kind: "fixed", category } : undefined
}
