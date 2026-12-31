import type { WorkView } from "./types"

export interface BoardAssignment {
  id: string
  state: string
  // Existing inspector facts. Legacy backends may omit them; do not infer.
  work_id?: string
  generation?: number
  authority_epoch?: number
  contract_revision?: number
  process_stopped?: boolean
  runtime: { session_id: string; run_id: string } | null
  awaiting_request?: string | null
  workspace: { repo: string; branch: string; worktree: string; base_commit: string } | null
}
export interface BoardWorkView extends Omit<WorkView, "assignments"> {
  assignments: BoardAssignment[]
  managed_admissions?: Record<string, { target_session_id: string; target_created_at: string; run_id: string }>
  // Only reconciled assignments whose writer epoch changed have an override.
  dispatch_authority_epochs?: Record<string, number>
}
