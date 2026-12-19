import type { ProjectBoardOrder } from "@services/tickets/projectBoard"
import { workPriorities, type ScopeBinding, type WorkPriority, type WorkState } from "@services/tickets/types"

import { deadlineInstant } from "./workDeadline"
export { deadlineInstant, workDeadlineStatus, type DeadlineStatus } from "./workDeadline"

export { workPriorities, type WorkPriority }

// Presentation ports. The live board translates the query to the producer's DTO.
export interface WorkPlanningValue { priority: WorkPriority; expectedCompletionAt: string | null }
export interface WorkPlanningDraft { priority: WorkPriority; expectedCompletionAt: string }
export interface WorkPlanningQuery {
  order: ProjectBoardOrder | null
  priority: WorkPriority | null
  deadline: "any" | "overdue" | "unset"
  asOf: string | null
}
export type ControlCapability = { available: true } | { available: false; reason?: string }
export interface WorkCommandContext {
  operationId: string
  workId: string
  generation: number
  recordRevision: number
  binding: ScopeBinding
  expectedSeq: number
  expectedEpoch: number
}
export interface WorkRequestReceipt { operationId: string }
export type WorkRequestStatus =
  | { phase: "idle" }
  | { phase: "requested" | "awaiting_ack" | "acknowledged" | "conflict" | "denied" | "outcome_unknown" | "failed"; operationId: string; detail?: string }
export interface WorkControlCopy {
  planning: string; priority: string; desiredDeadline: string; deadlineHelp: string; clearDeadline: string
  currentPlanning: string; savePlanning: string; unsupported: string; ownerRequired: string; unavailableContext: string
  invalidDeadline: string; deadlineUnknown: string; deadlineUnset: string; deadlineInvalid: string
  overdue: string; withinDeadline: string; terminalDeadline: string; asOfUnknown: string; asOf: string
  query: string; order: string; orderUpdated: string; orderPriority: string; orderDeadline: string
  filterPriority: string; allPriorities: string; filterDeadline: string; anyDeadline: string; overdueOnly: string; unsetOnly: string
  serverQueryHelp: string; ownerControls: string; actualState: string; paused: string; pauseUnknown: string
  pause: string; resume: string; cancel: string; accept: string; submitting: string; requestSent: string
  awaitingAck: string; acknowledged: string; conflict: string; denied: string; outcomeUnknown: string; failed: string
  reload: string; reconcile: string; operation: string; actualStateHelp: string; completionGuard: string
  submission: string; evidence: string; unverified: string; evidenceNotRecorded: string; noUnverifiedRecorded: string
  userAcceptance: string; acceptanceConfirmation: string; acceptedByUser: string
  priorities: Record<WorkPriority, string>
  states: Record<WorkState, string>
}


type WorkIdentity = { id: string; generation: number; recordRevision: number; state: WorkState }

export interface ProjectWorkPlanningControlsProps {
  work: WorkIdentity
  editorOnly?: boolean
  reviewDraft?: boolean
  current: WorkPlanningValue | null
  draft: WorkPlanningDraft
  query: WorkPlanningQuery
  owner: boolean
  editCapability: ControlCapability
  queryCapability: ControlCapability
  command: WorkCommandContext | null
  request: WorkRequestStatus
  copy: WorkControlCopy
  onDraftChange: (value: WorkPlanningDraft) => void
  onDraftPatch?: (value: Partial<WorkPlanningDraft>) => void
  onQueryChange: (query: WorkPlanningQuery) => void
  onSavePlanning: (value: WorkPlanningValue, context: WorkCommandContext) => Promise<WorkRequestReceipt>
  onReload: () => void
  onReconcile?: (operationId: string) => void
}

export type WorkOwnerAction = "pause" | "resume" | "cancel" | "accept"
export interface WorkUserAcceptance {
  submissionId: string
  generation: number
  contractRevision: number
  stale: boolean
  stopGuardEnforced: boolean
  processStopped: boolean | null
  evidence: readonly string[]
  unverifiedItems: readonly string[]
}
export type WorkAcceptanceConfirmation = Pick<WorkUserAcceptance, "submissionId" | "generation" | "contractRevision">
export type WorkOwnerIntent = { kind: "pause" | "resume" | "cancel" }
  | { kind: "accept"; source: "user"; submissionId: string; generation: number; contractRevision: number; unverifiedItems: readonly string[] }

export interface ProjectWorkOwnerControlsProps {
  work: WorkIdentity & { contractRevision: number; currentSubmissionId: string | null; paused: boolean | null }
  owner: boolean
  acceptanceOnly?: boolean
  embedded?: boolean
  showAcceptance?: boolean
  capabilities: Record<WorkOwnerAction, ControlCapability>
  commands: Partial<Record<WorkOwnerAction, WorkCommandContext>>
  request: WorkRequestStatus
  acceptance: WorkUserAcceptance | null
  acceptanceConfirmation: WorkAcceptanceConfirmation | null
  acceptedByUser: boolean
  copy: WorkControlCopy
  onAcceptanceConfirmationChange: (confirmation: WorkAcceptanceConfirmation | null) => void
  onRequestAction: (intent: WorkOwnerIntent, context: WorkCommandContext) => Promise<WorkRequestReceipt>
  onReload: () => void
  onReconcile?: (operationId: string) => void
}

export function planningValue(draft: WorkPlanningDraft): WorkPlanningValue | null {
  if (!workPriorities.includes(draft.priority)) return null
  const value = draft.expectedCompletionAt.trim()
  if (value && deadlineInstant(value) === null) return null
  return { priority: draft.priority, expectedCompletionAt: value || null }
}
export function commandMatches(context: WorkCommandContext | null | undefined, work: { id: string; generation: number; recordRevision: number }, minimumGeneration: 0 | 1 = 1): context is WorkCommandContext {
  return !!context?.operationId && context.workId === work.id && context.generation === work.generation
    && context.recordRevision === work.recordRevision && !!context.binding?.scope_id
    && Number.isSafeInteger(context.generation) && context.generation >= minimumGeneration
    && Number.isSafeInteger(context.recordRevision) && context.recordRevision >= 1
    && !!context.binding.supervisor_session_id && Number.isSafeInteger(context.binding.binding_revision) && context.binding.binding_revision >= 1
    && Number.isSafeInteger(context.expectedSeq) && context.expectedSeq >= 0
    && Number.isSafeInteger(context.expectedEpoch) && context.expectedEpoch >= 1
}
