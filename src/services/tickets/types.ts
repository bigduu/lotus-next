export type WorkState = "draft" | "ready" | "active" | "submitted" | "accepted" | "blocked" | "cancelled"
export type RequestStatus = "open" | "answered" | "approved" | "denied" | "superseded" | "expired" | "consumed"
export interface ScopeBinding { scope_id: string; supervisor_session_id: string; binding_revision: number }
export interface TicketInitialization { supervisor_session_id: string; incarnation_id: string; binding_revision: number }
export interface TicketInitializationResult { created: boolean; scope: TicketScope }
export type TicketScopeReasonCode = "scope_ready" | "scope_uninitialized" | "ticket_mutation_disabled" | "supervisor_mode_required" | "supervisor_identity_mismatch" | "scope_binding_mismatch" | "scope_requires_recovery" | "scope_io_error"
export interface TicketScopeAvailability { kind: "ready" | "uninitialized" | "disabled" | "forbidden" | "error"; reason_code: TicketScopeReasonCode }
export interface SnapshotRef { commit: string; seq: number; authority_epoch: number }
export interface Cursor { commit: string; query_hash: string; offset: number }
export interface ReadEnvelope<T> {
  snapshot: SnapshotRef; index_seq: number; coverage: string; truncated: boolean
  omitted_count: number; next_cursor: Cursor | null; data: T
}
export interface Overview {
  ticket_count: number; work_count: number; states: Partial<Record<WorkState, number>>
  open_questions: number; open_approvals: number; needs_acceptance: number
  pending_ingress?: { count: number; oldest: PendingIngressMessage | null }
}
export interface PendingIngressMessage { message_id: string; proposal_saved: boolean }
export interface IngressPreview extends PendingIngressMessage { text: string }
export interface TicketScope {
  available: boolean; reason?: string; health?: string; binding?: ScopeBinding
  availability?: TicketScopeAvailability; readable?: boolean; can_initialize?: boolean; initialization?: TicketInitialization | null
  mutation_enabled: boolean; dispatch_enabled: boolean; overview?: ReadEnvelope<Overview>
  capabilities?: { objective_world_v1?: boolean; scope_initialize_v1?: boolean; ticket_scope_v1?: boolean; multi_pending_v1?: boolean; precise_request_response_v1?: boolean; message_references_v1?: boolean; semantic_messages_v1?: boolean }
}
export const WORK_SESSION_BINDING_FEATURE = "work_session_binding"

export const workPriorities = ["low", "medium", "high", "critical"] as const
export type WorkPriority = typeof workPriorities[number]

export interface Work {
  scope_id?: string
  id: string; kind: "work" | "goal" | "step"; state: WorkState; generation: number
  record_revision: number; contract_revision: number; updated_seq: number; archived: boolean
  priority?: WorkPriority
  expected_completion_at?: string | null
  contract: { title: string; objective: string; constraints: string[]; acceptance: string[]; user_acceptance_required?: boolean }
  blocked: { reason: string } | null; active_assignment: string | null
  current_submission: string | null; accepted_submission: string | null
}
export interface Action { kind: string; target: string; data_hash: string; amount: string | null; permissions: string[]; risk: string }
export interface PendingRequest {
  id: string; work_id: string; assignment_id: string | null; generation: number
  contract_revision: number; prompt_revision: number; updated_seq: number
  kind: { kind: "question" } | { kind: "approval"; fingerprint: string; action: Action }
  prompt: string; status: RequestStatus; answer: string | null
  worker_packet_hash?: string | null
}
export type AssignmentState = "planned" | "dispatch_pending" | "admitted" | "running" | "submitted" | "blocked" | "failed" | "cancelling" | "cancelled" | "outcome_unknown"
export interface Assignment {
  id: string; work_id: string; generation: number; contract_revision: number; state: AssignmentState
  runtime: { session_id: string; run_id: string } | null; process_stopped?: boolean
}
export interface Submission {
  id: string; work_id: string; assignment_id?: string; generation: number; contract_revision: number; stale: boolean
  runtime?: Assignment["runtime"]
  artifacts: { uri: string; sha256: string }[]; evidence: string[]; updated_seq: number
  effects?: Record<string, { state: "planned" | "started" | "succeeded" | "failed_before_effect" | "outcome_unknown" }>
}
export interface WorkView {
  controls?: {
    accept_requires_stopped_assignment: boolean
    submission_id: string | null
    assignment_id: string | null
    process_stopped: boolean | null
  }
  ownerDecisions?: import("../scopedActions").ScopedAction[]
  ticket: Work; requests: PendingRequest[]; submissions: Submission[]
  assignments?: Assignment[]; sections?: ("assignments" | "requests" | "submissions" | "controls")[]
}
export interface TicketSnapshot {
  scope: TicketScope & { binding: ScopeBinding; overview: ReadEnvelope<Overview> }
  snapshot: SnapshotRef; views: WorkView[]; complete: boolean
}
export type Decision = { kind: "question"; answer: string } | { kind: "approval"; fingerprint: string; approve: boolean }
export interface ResponseCommand {
  operation_id: string; binding: ScopeBinding; expected_seq: number; expected_epoch: number
  target: { request_id: string; work_id: string; assignment_id: string | null; generation: number; contract_revision: number; prompt_revision: number }
  decision: Decision
}
