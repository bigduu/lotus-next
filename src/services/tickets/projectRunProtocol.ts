// Shared by both clients. Authorization and the lifetime of a retry stay with the caller.
export interface RunTarget {
  project_id: string
  scope_id: string
  work_id: string
  record_revision: number
  authority_epoch: number
}
interface Checkout { worktree: string; head: string; branch: string }
export interface RunOptions {
  coding_available?: boolean
  target: RunTarget
  project_revision: number
  worktrees: Checkout[]
  sections: { id: string; name: string }[]
}
export interface RunReceipt {
  status: string
  work_id: string
  operation_id: string
  assignment_id: string
  errors: unknown[]
}

export function validRunOptions(result: RunOptions, target: RunTarget) {
  return !!result?.target && Object.entries(target).every(([key, value]) => result.target[key as keyof RunTarget] === value)
    && Number.isSafeInteger(result.project_revision) && Array.isArray(result.worktrees) && Array.isArray(result.sections)
    && (result.coding_available === undefined || typeof result.coding_available === "boolean")
    && result.worktrees.every(item => [item?.worktree, item?.branch, item?.head].every(s => typeof s === "string" && !!s.trim()))
    && new Set(result.worktrees.map(item => item.worktree)).size === result.worktrees.length
    && result.sections.every(item => item?.id && item.name)
}

export function codingIdentity(plan: RunOptions, path: string, section: string) {
  const tree = plan.worktrees.find(t => t.worktree === path)
  if (!tree || plan.coding_available !== true) return
  const t = plan.target
  return [t.project_id, t.scope_id, t.work_id, t.authority_epoch, t.record_revision,
    plan.project_revision, section, path, tree.branch, tree.head]
}

export function runRequest(plan: RunOptions, path: string, section: string, operationId: string, coding?: "allow_host_commands") {
  if (coding !== undefined && (coding !== "allow_host_commands" || plan.coding_available !== true)) return
  const tree = plan.worktrees.find(candidate => candidate.worktree === path)
  if (!tree || (plan.sections.length ? !plan.sections.some(s => s.id === section) : section !== "")) return
  return { target: plan.target, start: {
    operation_id: operationId, project_revision: plan.project_revision, section_id: section || null,
    worktree: tree.worktree, head: tree.head, branch: tree.branch,
    ...(coding ? { coding } : {}),
  } }
}

export function acceptedRun(result: RunReceipt, operationId: string, workId: string) {
  return result?.operation_id === operationId && result.work_id === workId
    && result.status === "accepted_for_dispatch" && !!result.assignment_id && Array.isArray(result.errors)
}
