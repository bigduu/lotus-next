import { apiClient } from "@services/api"
import type { AssignmentState, Cursor, ReadEnvelope, SnapshotRef, Work } from "./types"

export type Selection = ({ view: "global" } | { view: "objective" | "focus"; id: string }) & { cursor?: Cursor }

export interface Opportunity {
  id: string
  kind: "unowned" | "unblocked" | "reverify" | "shared_blocker"
  work_id: string
  affected: number
  suggestion_only: true
}

export interface Verification {
  work_id: string; contract_revision: number; generation: number; submission_id: string | null
  user_acceptance_required: boolean
  action: "await" | "reconcile" | "verify" | "correct" | "review" | "await_owner" | "complete"
  reason: string
}

export interface ObjectiveRow extends Pick<Work, "contract_revision" | "generation" | "priority" | "id" | "kind" | "state" | "record_revision" | "archived"> {
  verification?: Verification | null
  opportunity?: Opportunity | null
  title: string; paused: boolean; blocked: string | null; preview_truncated: boolean
  outcomes: number; completed_outcomes: number; complete: boolean
  depends_on: string[]; dependencies_ready: boolean; omitted_dependencies: number
  open_approvals: number; open_questions: number; user_acceptance_required: boolean
  attempt: {
    state: AssignmentState; session_id: string | null; run_id: string | null
    process_stopped: boolean; steps: number; completed_steps: number
  } | null
  evidence: {
    submission_id: string; checks: number; artifacts: number
    artifact_verification: "passed" | "pending" | "failed" | null
  } | null
}

export type ObjectivePage = ReadEnvelope<{
  view: Selection["view"]; offset: number; total: number; occupied_slots: number; rows: ObjectiveRow[]
}>

export class StaleObjectives extends Error {}
const count = (n: number) => Number.isSafeInteger(n) && n >= 0
const optionalText = (value: string | null) => value === null || typeof value === "string"
const limit = 4

function validRow(row: ObjectiveRow) {
  const { attempt, evidence, verification, opportunity } = row
  if (verification && (verification.work_id !== row.id || verification.generation !== row.generation
    || verification.contract_revision !== row.contract_revision || verification.user_acceptance_required !== row.user_acceptance_required
    || !optionalText(verification.submission_id) || typeof verification.reason !== "string"
    || !["await", "reconcile", "verify", "correct", "review", "await_owner", "complete"].includes(verification.action)
    || (verification.action === "complete" && !row.complete)
    || (verification.submission_id && evidence && verification.submission_id !== evidence.submission_id))) return false
  if (opportunity && (typeof opportunity.id !== "string" || !opportunity.id || opportunity.id.length > 256
    || typeof opportunity.work_id !== "string" || !opportunity.work_id || opportunity.suggestion_only !== true
    || !count(opportunity.affected) || !["unowned", "unblocked", "reverify", "shared_blocker"].includes(opportunity.kind))) return false
  return typeof row.id === "string" && !!row.id && typeof row.title === "string" && optionalText(row.blocked)
    && ["goal", "work", "step"].includes(row.kind)
    && ["draft", "ready", "active", "submitted", "accepted", "blocked", "cancelled"].includes(row.state)
    && [row.complete, row.paused, row.archived, row.preview_truncated, row.dependencies_ready, row.user_acceptance_required]
      .every((value) => typeof value === "boolean")
    && [row.record_revision, row.generation, row.contract_revision, row.outcomes, row.completed_outcomes, row.open_approvals, row.open_questions, row.omitted_dependencies].every(count)
    && row.completed_outcomes <= row.outcomes && Array.isArray(row.depends_on)
    && row.depends_on.length <= 16 && row.depends_on.every((id) => typeof id === "string")
    && (attempt === null || (optionalText(attempt.session_id) && optionalText(attempt.run_id)
      && typeof attempt.process_stopped === "boolean" && typeof attempt.state === "string"
      && count(attempt.steps) && count(attempt.completed_steps) && attempt.completed_steps <= attempt.steps))
    && (evidence === null || (typeof evidence.submission_id === "string" && count(evidence.checks) && count(evidence.artifacts)
      && [null, "passed", "pending", "failed"].includes(evidence.artifact_verification)))
}

// A related page belongs to the visible Work board or must be discarded.
export async function readObjectives(snapshot: SnapshotRef, selection: Selection, signal: AbortSignal) {
  const page = await apiClient.postOnce<ObjectivePage>("tickets/world", {
    ...selection, limit, fixed_commit: snapshot.commit,
  }, { signal, cache: "no-store" })
  const { snapshot: stamp, data, next_cursor: next } = page
  if (stamp.commit !== snapshot.commit || stamp.seq !== snapshot.seq || stamp.authority_epoch !== snapshot.authority_epoch
    || page.index_seq !== stamp.seq || page.coverage !== "authoritative_scope"
    || data.view !== selection.view || data.offset !== (selection.cursor?.offset ?? 0)
    || !count(data.total) || !count(data.occupied_slots) || !count(page.omitted_count)
    || !Array.isArray(data.rows) || data.rows.length > limit || data.rows.some((row) => !validRow(row))
    || new Set(data.rows.map((row) => row.id)).size !== data.rows.length
    || (selection.view !== "global" && !data.offset && data.rows[0]?.id !== selection.id)
    || data.offset + data.rows.length + page.omitted_count !== data.total
    || page.truncated !== (page.omitted_count > 0)
    || (page.truncated ? !next || next.commit !== stamp.commit || !next.query_hash
      || (selection.cursor && next.query_hash !== selection.cursor.query_hash)
      || !data.rows.length || next.offset !== data.offset + data.rows.length : next != null)) {
    throw new StaleObjectives()
  }
  return page
}
