import { beforeEach, describe, expect, it, vi } from "vitest"
import { apiClient, ApiError } from "@services/api"
import { readPatrolStatus } from "./patrolStatus"

vi.mock("@services/api", async (original) => ({ ...await original<typeof import("@services/api")>(), apiClient: { postOnce: vi.fn() } }))

const target = { projectId: "project", workId: "work", assignmentId: "attempt", generation: 2,
  assignmentAuthorityEpoch: 4, snapshot: { commit: "commit", seq: 24, authority_epoch: 5 } }
const scope = { project_id: "project", work_id: "work", assignment_id: "attempt", generation: 2, authority_epoch: 4 }
const id = { scope, progress_sequence: 10 }
const incident = {
  id, reason: "evidence_unknown", phase: "blocked", blocked_reason: { budget: "work" },
  attempts: 1, last_diagnosis_at_ms: null, accounting_pending: true,
  escalation: { operation: { kind: "escalation", incident: id }, reason: "budget_blocked",
    deliveries: 1, queued: true, next_delivery_ms: 3000 },
}
const checkpoint = { version: 3, cursor: 20, source_revision: 19, last_check_ms: 1000, next_check_ms: 2000,
  execution_facts_match: true, incident }
const wire = { state: "available", scope, ticket_commit: "commit", ticket_cursor: 24, execution_facts_revision: 19, checkpoint }
const post = vi.mocked(apiClient.postOnce)
const signal = new AbortController().signal
const read = () => readPatrolStatus(target, signal)
const resolved = {
  ...incident, phase: "resolved", blocked_reason: null,
  opened: { at_ms: 500, cursor: 11, source_revision: 10 }, last_diagnosis_at_ms: 700,
  last_diagnosis: { through_cursor: 13, source_revision: 12, advice: { escalate: "replan" }, uncertain: false },
  resolution: { at_ms: 850, cursor: 17 },
}

describe("readPatrolStatus", () => {
  beforeEach(() => { post.mockReset() })

  it("reads the exact current attempt, including an older immutable epoch after restart", async () => {
    post.mockResolvedValue(wire)
    expect(await read()).toEqual({
      status: "available", checkpoint: { cursor: 20, checkedRevision: 19, currentRevision: 19, lastCheck: 1000, nextCheck: 2000, incident: {
        projectId: "project", workId: "work", assignmentId: "attempt", generation: 2, progressSequence: 10,
        assignmentAuthorityEpoch: 4, opened: null, diagnosis: null, resolution: null,
        reason: "evidence_unknown", phase: "blocked", attempts: 1,
        lastDiagnosis: null, cooldownUntil: null, blockedReason: "budget/work", accountingPending: true,
        escalation: { reason: "budget_blocked", deliveries: 1, queued: true, nextDelivery: 3000 },
      } },
    })
    expect(post).toHaveBeenCalledExactlyOnceWith("tickets/patrol/status",
      { project_id: "project", work_id: "work", assignment_id: "attempt" }, { signal, cache: "no-store" })
  })

  it.each(["diagnosing", "awaiting_provider", "known", "over_cap", "unknown"])(
    "keeps %s usage separate from the saved pending flag", async (usage) => {
      const phase = usage === "diagnosing" ? "diagnosing" : "open"
      post.mockResolvedValue({ ...wire, checkpoint: { ...checkpoint, incident: {
        ...incident, phase, blocked_reason: null, pending_diagnostic_usage: usage,
      } } })
      expect(await read()).toMatchObject({ status: "available", checkpoint: { incident: {
        accountingPending: true, pendingDiagnosticUsage: usage,
      } } })
    },
  )

  it.each([
    { pending_diagnostic_usage: "future" }, { pending_diagnostic_usage: "diagnosing" },
    { pending_diagnostic_usage: "known", accounting_pending: false },
    { pending_diagnostic_usage: "known", phase: "diagnosing", blocked_reason: null },
  ])("keeps the pending flag without an inconsistent or unfamiliar usage detail %#", async (changes) => {
    const saved = { ...incident, ...changes }
    post.mockResolvedValue({ ...wire, checkpoint: { ...checkpoint, incident: saved } })
    const result = await read()
    expect(result).toMatchObject({ status: "available", checkpoint: { incident: { accountingPending: saved.accounting_pending } } })
    if ("checkpoint" in result) expect(result.checkpoint.incident).not.toHaveProperty("pendingDiagnosticUsage")
  })

  it.each(["available", "stale"])("keeps saved diagnosis attempts and the current Host limit for %s status", async (state) => {
    const current = state === "available"
    post.mockResolvedValue({ ...wire, state, execution_facts_revision: current ? 19 : 21,
      checkpoint: { ...checkpoint, execution_facts_match: current, incident: {
        ...incident, attempts: 4, diagnostic_attempt_limit: 3,
      } } })
    expect(await read()).toMatchObject({ status: state, checkpoint: { incident: {
      attempts: 4, diagnosticAttemptLimit: 3,
    } } })
  })

  it.each([0, -1, 1.5, 9, "2", null])("rejects an invalid diagnostic limit %j", async (diagnostic_attempt_limit) => {
    post.mockResolvedValue({ ...wire, checkpoint: { ...checkpoint, incident: { ...incident, diagnostic_attempt_limit } } })
    expect(await read()).toEqual({ status: "unknown" })
  })

  it("reads the Host delivery limit separately from the saved retry timestamp", async () => {
    const escalation = { ...incident.escalation, deliveries: 2, queued: false, delivery_limit: 2 }
    post.mockResolvedValue({ ...wire, checkpoint: { ...checkpoint, incident: { ...incident, escalation } } })
    expect(await read()).toMatchObject({ status: "available", checkpoint: { incident: {
      escalation: { deliveries: 2, deliveryLimit: 2, queued: false, nextDelivery: 3000 },
    } } })
  })

  it.each([0, -1, 1.5, 9, "2", null])("rejects an invalid delivery limit %j", async (delivery_limit) => {
    post.mockResolvedValue({ ...wire, checkpoint: { ...checkpoint, incident: {
      ...incident, escalation: { ...incident.escalation, delivery_limit },
    } } })
    expect(await read()).toEqual({ status: "unknown" })
  })

  it.each(["available", "stale"])("keeps the original escalation source on a %s checkpoint", async (state) => {
    const queued = state === "available"
    const escalation = { ...incident.escalation, queued, cursor: 15, source_revision: 14 }
    post.mockResolvedValue({ ...wire, state, execution_facts_revision: queued ? 19 : 21,
      checkpoint: { ...checkpoint, execution_facts_match: queued, incident: { ...resolved, escalation } } })
    expect(await read()).toMatchObject({ status: state, checkpoint: { incident: {
      escalation: { queued, source: { cursor: 15, revision: 14 } },
    } } })
  })

  it.each([
    { cursor: 15 }, { source_revision: 14 }, { cursor: null, source_revision: 14 },
    { cursor: 10, source_revision: 10 }, { cursor: 18, source_revision: 14 },
    { cursor: 15, source_revision: 9 }, { cursor: 15, source_revision: 20 },
    { cursor: 15.5, source_revision: 14 }, { cursor: 15, source_revision: "14" },
  ])("rejects an incomplete or inconsistent escalation source %#", async (source) => {
    post.mockResolvedValue({ ...wire, checkpoint: { ...checkpoint, incident: {
      ...resolved, escalation: { ...incident.escalation, ...source },
    } } })
    expect(await read()).toEqual({ status: "unknown" })
  })

  it("reads the saved assessment separately from the delivery and later checks", async () => {
    post.mockResolvedValue({ ...wire, state: "stale", execution_facts_revision: 21,
      checkpoint: { ...checkpoint, execution_facts_match: false, incident: { ...resolved,
        last_diagnosis: { ...resolved.last_diagnosis, note: "private", evidence: ["private"] },
      } } })
    const result = await read()
    expect(result).toMatchObject({ status: "stale", checkpoint: { incident: {
      assignmentAuthorityEpoch: 4, opened: { at: 500, cursor: 11, revision: 10 }, lastDiagnosis: 700,
      diagnosis: { cursor: 13, revision: 12, advice: { escalate: "replan" }, uncertain: false },
      escalation: { queued: true, reason: "budget_blocked" }, resolution: { at: 850, cursor: 17 },
    } } })
    expect(JSON.stringify(result)).not.toContain("private")
  })

  it.each([
    { opened: { ...resolved.opened, at_ms: 1001 } }, { opened: { ...resolved.opened, source_revision: 20 } },
    { opened: { ...resolved.opened, cursor: 21 } }, { last_diagnosis_at_ms: null },
    { last_diagnosis: { ...resolved.last_diagnosis, trusted: true, uncertain: "false" } },
    { last_diagnosis: { ...resolved.last_diagnosis, through_cursor: 21 } },
    { last_diagnosis: { ...resolved.last_diagnosis, source_revision: 20 } },
    { last_diagnosis: { ...resolved.last_diagnosis, advice: "dispatch" } },
    { last_diagnosis: { ...resolved.last_diagnosis, advice: { escalate: "private text" } } },
    { resolution: { at_ms: 1001, cursor: 15 } }, { resolution: { at_ms: 950, cursor: 21 } },
    { resolution: { at_ms: 400, cursor: 12 } }, { phase: "open" },
  ])("withholds contradictory saved timeline facts %#", async (changes) => {
    post.mockResolvedValue({ ...wire, checkpoint: { ...checkpoint, incident: { ...resolved, ...changes } } })
    expect(await read()).toEqual({ status: "unknown" })
  })

  it("keeps the saved diagnostic deadline separate from the next check, including stale history", async () => {
    const active = { ...incident, phase: "diagnosing", blocked_reason: null, diagnostic_deadline_ms: 1500 }
    post.mockResolvedValueOnce({ ...wire, checkpoint: { ...checkpoint, incident: active } })
    expect(await read()).toMatchObject({ status: "available", checkpoint: {
      nextCheck: 2000, incident: { diagnosticDeadline: 1500, cooldownUntil: null },
    } })
    post.mockResolvedValueOnce({ ...wire, state: "stale", execution_facts_revision: 21,
      checkpoint: { ...checkpoint, execution_facts_match: false, incident: { ...active, diagnostic_deadline_ms: 950 } } })
    expect(await read()).toMatchObject({ status: "stale", checkpoint: { incident: { diagnosticDeadline: 950 } } })
  })

  it.each([
    { phase: "resolved", diagnostic_deadline_ms: 1500 },
    { phase: "diagnosing", diagnostic_deadline_ms: "1500" },
    { phase: "diagnosing", diagnostic_deadline_ms: 253402300800000 },
    { phase: "diagnosing", diagnostic_deadline_ms: 500, opened: resolved.opened },
  ])("rejects an inconsistent diagnosis deadline %#", async (fields) => {
    post.mockResolvedValueOnce({ ...wire, checkpoint: { ...checkpoint, incident: {
      ...incident, blocked_reason: null, ...fields,
    } } })
    expect(await read()).toEqual({ status: "unknown" })
  })

  it("keeps the cooldown end independent of an earlier check and supports older servers", async () => {
    const cooling = { ...incident, phase: "cooldown", blocked_reason: null, last_diagnosis_at_ms: 900 }
    post.mockResolvedValueOnce({ ...wire, checkpoint: { ...checkpoint,
      incident: { ...cooling, cooldown_until_ms: 7500 } } })
    expect(await read()).toMatchObject({
      status: "available", checkpoint: { nextCheck: 2000, incident: { phase: "cooldown", cooldownUntil: 7500 } },
    })
    post.mockResolvedValueOnce({ ...wire, checkpoint: { ...checkpoint, incident: cooling } })
    expect(await read()).toMatchObject({
      status: "available", checkpoint: { nextCheck: 2000, incident: { phase: "cooldown", cooldownUntil: null } },
    })
  })

  it("retains an elapsed cooldown end on a historical record", async () => {
    post.mockResolvedValueOnce({ ...wire, state: "stale", execution_facts_revision: 21,
      checkpoint: { ...checkpoint, execution_facts_match: false, incident: {
        ...incident, phase: "cooldown", blocked_reason: null, last_diagnosis_at_ms: 800, cooldown_until_ms: 900,
      } } })
    expect(await read()).toMatchObject({ status: "stale", checkpoint: { incident: { cooldownUntil: 900 } } })
  })

  it.each([-1, 10.5, "7500", 253402300800000])("rejects an invalid cooldown timestamp %s", async (value) => {
    post.mockResolvedValue({ ...wire, checkpoint: { ...checkpoint,
      incident: { ...incident, phase: "cooldown", blocked_reason: null, cooldown_until_ms: value } } })
    expect(await read()).toEqual({ status: "unknown" })
  })

  it("rejects a cooldown timestamp attached to a blocked incident", async () => {
    post.mockResolvedValue({ ...wire, checkpoint: { ...checkpoint, incident: { ...incident, cooldown_until_ms: 7500 } } })
    expect(await read()).toEqual({ status: "unknown" })
  })

  it("preserves stale checkpoint data as history", async () => {
    post.mockResolvedValue({ ...wire, state: "stale", execution_facts_revision: 21,
      checkpoint: { ...checkpoint, execution_facts_match: false } })
    expect(await read()).toMatchObject({
      status: "stale", checkpoint: { cursor: 20, checkedRevision: 19, currentRevision: 21, incident: {
        projectId: "project", workId: "work", assignmentId: "attempt", generation: 2, progressSequence: 10,
      } },
    })
  })

  it("keeps zero as a saved event position and checked revision without an incident", async () => {
    post.mockResolvedValue({ ...wire, state: "stale", execution_facts_revision: 3,
      checkpoint: { ...checkpoint, cursor: 0, source_revision: 0, execution_facts_match: false, incident: null } })
    expect(await read()).toMatchObject({
      status: "stale", checkpoint: { cursor: 0, checkedRevision: 0, currentRevision: 3, incident: null },
    })
  })

  it.each(["not_checked", "busy", "unavailable", "corrupt", "unsupported"])("keeps %s distinct without a checkpoint", async (state) => {
    post.mockResolvedValue({ ...wire, state, checkpoint: null })
    expect(await read()).toEqual({ status: state })
  })

  it.each(Object.keys(scope))("rejects a mismatched %s fence", async (key) => {
    post.mockResolvedValue({ ...wire, scope: { ...scope, [key]: "foreign" } })
    expect(await read()).toEqual({ status: "unknown" })
  })

  it.each([
    { ...wire, ticket_commit: "different" },
    { ...wire, ticket_cursor: 23 },
    { ...wire, execution_facts_revision: 25 },
    { ...wire, state: "busy" },
    { ...wire, checkpoint: { ...checkpoint, source_revision: 18 } },
    { ...wire, checkpoint: { ...checkpoint, cursor: 25 } },
    { ...wire, checkpoint: { ...checkpoint, next_check_ms: 999 } },
    { ...wire, checkpoint: { ...checkpoint, incident: { ...incident, last_diagnosis_at_ms: 1001 } } },
    { ...wire, checkpoint: { ...checkpoint, incident: { ...incident, attempts: 9 } } },
    { ...wire, checkpoint: { ...checkpoint, incident: { ...incident, attempts: 0, phase: "diagnosing", blocked_reason: null, accounting_pending: false } } },
    { ...wire, checkpoint: { ...checkpoint, incident: { ...incident, escalation: { ...incident.escalation, deliveries: 0 } } } },
    { ...wire, checkpoint: { ...checkpoint, incident: { ...incident, escalation: { ...incident.escalation, deliveries: 9 } } } },
    { ...wire, checkpoint: { ...checkpoint, next_check_ms: Number.MAX_SAFE_INTEGER } },
    { ...wire, checkpoint: { ...checkpoint, incident: { ...incident, id: { ...id, progress_sequence: 21 } } } },
    { ...wire, checkpoint: { ...checkpoint, incident: { ...incident, id: { ...id, scope: { ...scope, generation: 1 } } } } },
    { ...wire, checkpoint: { ...checkpoint, incident: { ...incident, phase: "completed" } } },
    { ...wire, checkpoint: { ...checkpoint, incident: { ...incident, escalation: { ...incident.escalation, queued: "yes" } } } },
    { ...wire, checkpoint: { ...checkpoint, incident: { ...incident,
      escalation: { ...incident.escalation, operation: { kind: "escalation", incident: { ...id, progress_sequence: 9 } } } } } },
  ])("withholds inconsistent or malformed evidence %#", async (payload) => {
    post.mockResolvedValue(payload)
    expect(await read()).toEqual({ status: "unknown" })
  })

  it.each([[401, "denied"], [403, "denied"], [404, "unavailable"], [409, "unknown"], [500, "unknown"]] as const)(
    "retains a safe result after HTTP %d", async (code, status) => {
      post.mockRejectedValue(new ApiError("private internal path", code, "Failed"))
      expect(await read()).toEqual({ status })
    },
  )
})
