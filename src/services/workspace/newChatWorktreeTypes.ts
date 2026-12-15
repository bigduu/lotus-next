import type { WorktreeRepository } from "./WorktreeService"

/** Inventory order never specifies a preferred source. */
export function worktreeSource(repositories: WorktreeRepository[], workspace?: string | null) {
  const configured = repositories.find(repo => repo.path === workspace)
  if (configured) return configured
  const available = repositories.filter(repo => !repo.error)
  return available.length === 1 ? available[0] : undefined
}

/** A null selection keeps the selected workspace. */
export interface NewChatWorktreeSelection {
  repository: string
  /** null follows the effective default. Any string is a one-off edit, even an empty field. */
  root: string | null
  name: string
  branch: string
}

export function createWorktreeSelection(repository: string): NewChatWorktreeSelection {
  const date = new Date().toISOString().slice(0, 10).replaceAll("-", "")
  const name = `chat-${date}-${crypto.randomUUID().slice(0, 6)}`
  return { repository, root: null, name, branch: `chat/${name}` }
}

/** Pure configuration UI; all filesystem mutations belong to first-send preparation. */
export interface NewChatWorktreeControlProps {
  projectId: string | null
  workspacePath: string | null | undefined
  value: NewChatWorktreeSelection | null
  onChange: (value: NewChatWorktreeSelection | null) => void
  automatic?: boolean
  disabled?: boolean
  preparedPath?: string | null
  error?: string | null
}
