import { createSignal, flush } from "solid-js"
import { render } from "@solidjs/web"
import { afterEach, beforeEach, expect, it, vi } from "vitest"
import { changeLocale } from "@shared/i18n/runtime"
import { uiText } from "@shared/i18n/text"
import { apiClient } from "@services/api"
import { readPatrolStatus, type PatrolStatusRead } from "@services/tickets/patrolStatus"
import { readRuntimeObservation, type RuntimeObservationRead } from "@services/tickets/runtimeObservation"
import {
  assignmentHealthCopyKeys, type AssignmentAttempt, type AssignmentHealthCopy, type HealthRead,
} from "@/lib/project-work/assignmentHealth"
import { makeAssignmentHealthCopy } from "./assignmentHealthCopy"
import { AssignmentHealthPanel, type AssignmentHealthPanelProps } from "./AssignmentHealthPanel"

const copy = Object.fromEntries(assignmentHealthCopyKeys.map((key) => [key, `copy:${key}`])) as AssignmentHealthCopy
const now = Date.parse("2026-10-17T17:30:00Z")
const read = <T,>(value: T): Extract<HealthRead<T>, { status: "available" }> => ({
  status: "available", value, updatedAt: "2026-10-17T17:29:59Z", validUntil: "2026-10-17T17:31:00Z",
})
const attempt = (extra: Partial<AssignmentAttempt> = {}): AssignmentAttempt => ({
  id: "assignment-current", work_id: "work", generation: 2, authority_epoch: 3, state: "running", workspace: null,
  runtime: { session_id: "session-current", run_id: "run-current" }, ...extra,
})
const target = {
  projectId: "project", workId: "work", assignmentId: "assignment-current", generation: 2, assignmentAuthorityEpoch: 3,
  snapshot: { commit: "commit-10", seq: 10, authority_epoch: 3 },
}
const scope = {
  project_id: target.projectId, work_id: target.workId, assignment_id: target.assignmentId,
  generation: target.generation, authority_epoch: target.assignmentAuthorityEpoch,
}
const signal = () => new AbortController().signal
type RuntimeFacts = Extract<RuntimeObservationRead, { status: "sample" }>["facts"]
const sample = (facts: Partial<RuntimeFacts> = {}): RuntimeObservationRead => ({
  status: "sample", facts: { startedAt: null, heartbeatAt: null, progress: null, wait: null, outcomeUnknown: false, ...facts },
})
type Checkpoint = Extract<PatrolStatusRead, { checkpoint: unknown }>["checkpoint"]
const checkpoint = (incident: Partial<NonNullable<Checkpoint["incident"]>> = {}): Checkpoint => ({
  cursor: 20, checkedRevision: 19, currentRevision: 19, lastCheck: now - 1000, nextCheck: now + 60_000,
  incident: {
    projectId: target.projectId, workId: target.workId, assignmentId: target.assignmentId, generation: target.generation,
    assignmentAuthorityEpoch: target.assignmentAuthorityEpoch, opened: null, diagnosis: null, resolution: null,
    progressSequence: 8, reason: "repeated_errors", phase: "open",
    attempts: 0, lastDiagnosis: null, cooldownUntil: null, blockedReason: null, accountingPending: false, escalation: null,
    ...incident,
  },
})
const staleCheckpoint = (incident: Parameters<typeof checkpoint>[0]): Checkpoint =>
  ({ ...checkpoint(incident), currentRevision: 21 })
const openSession = vi.fn()
const base = (): AssignmentHealthPanelProps => ({
  workId: target.workId, generation: target.generation, authorityEpoch: target.assignmentAuthorityEpoch,
  currentAssignmentId: target.assignmentId, attempts: read([attempt()]), runtimeObservation: { status: "unknown" },
  patrolStatus: { status: "unsupported" }, sessions: { status: "unknown" }, nowMs: now, locale: "en-US", copy, onOpenSession: openSession,
})

let host: HTMLDivElement
let dispose: () => void
let setProps: (props: AssignmentHealthPanelProps) => void
function mount() {
  const [props, update] = createSignal(base())
  setProps = update
  dispose = render(() => <AssignmentHealthPanel {...props()} />, host)
}
function update(extra: Partial<AssignmentHealthPanelProps> = {}) {
  setProps({ ...base(), ...extra })
  flush()
}
const content = (id: string) => host.querySelector(`[data-testid="${id}"]`)?.textContent ?? ""
const metric = (label: string) =>
  [...host.querySelectorAll("[data-testid='assignment-observation'] dt")].find((element) => element.textContent === label)?.nextElementSibling

beforeEach(async () => {
  await changeLocale("en-US")
  host = document.body.appendChild(document.createElement("div"))
  openSession.mockReset()
  mount()
})
afterEach(() => { dispose(); host.remove() })

it("shows exact Assignment/session/run refs with unrecorded timestamps while telemetry is unavailable", () => {
  update({ attempts: { status: "available", value: [attempt()], updatedAt: null }, runtimeObservation: { status: "unavailable" } })
  expect(content("assignment-owner-status")).toBe(copy.confirmed)
  expect(content("assignment-current")).toContain("session-current")
  expect(content("assignment-current")).toContain("run-current")
  expect(metric(copy.heartbeat)?.textContent).toBe(copy.unknown)
  expect(content("assignment-observation-status")).toBe(copy.runtimeUnavailable)
  expect(content("patrol-checkpoint-state")).toBe(uiText("assignment_health_unsupported"))
  expect(host.querySelector("time")).toBeNull()
  expect(host.querySelector("button")).toBeNull()
})

it.each(["unsupported", "unknown"] as const)("does not present %s assignment authority as an empty successful read", (status) => {
  update({ attempts: { status, reason: "Authoritative read unavailable" } })
  expect(content("assignment-source-status")).toBe(copy[status])
  expect(content("assignment-owner-status")).toBe(copy.ownerUnknown)
  expect(content("assignment-history")).not.toContain(copy.emptyHistory)
  expect(host.textContent).toContain("Authoritative read unavailable")
})

it("downgrades an expired assignment snapshot while retaining locatable history", () => {
  update({ attempts: { ...read([attempt()]), validUntil: "2026-10-17T17:30:00Z" } })
  expect(content("assignment-source-status")).toBe(copy.unknown)
  expect(content("assignment-owner-status")).toBe(copy.ownerUnknown)
  expect(metric(copy.heartbeat)?.textContent).toBe(copy.unknown)
  expect(content("assignment-history")).toContain("session-current")
  expect(host.querySelector("time")?.dateTime).toBe("2026-10-17T17:29:59Z")
})

it("navigates only verified exact attempts and retains blocked historical references with reasons", () => {
  const past = (suffix: string) => attempt({ id: `assignment-${suffix}`, generation: 1, role: "reviewer",
    runtime: { session_id: `session-${suffix}`, run_id: `run-${suffix}` }, end_reason: "Handed off after review" })
  const attempts = [attempt(), past("denied"), past("missing"), past("unknown")]
  update({ attempts: read(attempts), sessions: read(attempts.map((item, index) => ({
    assignment_id: item.id, ...item.runtime!, access: (["accessible", "denied", "missing", "unknown"] as const)[index],
  }))) })
  expect(host.querySelectorAll("button")).toHaveLength(1)
  host.querySelector("button")!.click()
  expect(openSession).toHaveBeenCalledExactlyOnceWith({
    assignment_id: "assignment-current", session_id: "session-current", run_id: "run-current",
  })
  expect(host.textContent).toContain(copy.executor)
  expect(content("assignment-history")).not.toContain(copy.executor)
  for (const key of ["sessionDenied", "sessionMissing", "sessionUnknown"] as const) expect(content("assignment-history")).toContain(copy[key])
  for (const text of ["session-denied", "session-missing", copy.reviewer, "Handed off after review"]) {
    expect(content("assignment-history")).toContain(text)
  }
  expect(host.querySelector("a")).toBeNull()
})

it("allows a verified historical session without transferring current ownership", () => {
  const collaborator = attempt({ id: "collaboration-ref", role: "collaborator",
    runtime: { session_id: "collaborator-session", run_id: "collaborator-run" } })
  update({ attempts: read([collaborator, attempt()]), sessions: read([{ assignment_id: collaborator.id, ...collaborator.runtime!, access: "accessible" }]) })
  expect(content("assignment-current")).toContain("session-current")
  expect(content("assignment-current")).not.toContain("collaborator-session")
  expect(content("assignment-history")).toContain(copy.collaborator)
  host.querySelector("button")!.click()
  expect(openSession).toHaveBeenCalledExactlyOnceWith({ assignment_id: collaborator.id, ...collaborator.runtime! })
})

it("rejects a late old-generation process report and heartbeat while retaining its historical attempt", async () => {
  const old = attempt({ id: "assignment-old", generation: 1, runtime: { session_id: "session-old", run_id: "run-old" } })
  update({ attempts: read([old]), currentAssignmentId: old.id, generation: 1 })
  vi.spyOn(apiClient, "postOnce").mockResolvedValueOnce({
    shadow_card: { assignment_state: "running", process: "running_reported" },
    scope: { ...scope, assignment_id: old.id, generation: 1 }, ticket_commit: target.snapshot.commit,
    state: "observed", started_at_ms: now - 1000, heartbeat_at_ms: now, progress: null, expected_wait: null, execution_outcome_unknown: false,
  })
  const observation = await readRuntimeObservation({ ...target, mode: "active", assignmentState: "running" }, signal())
  expect(observation).toEqual({ status: "unknown" })
  update({ attempts: read([old, attempt()]), runtimeObservation: observation })
  expect(content("assignment-current")).toContain("session-current")
  expect(content("assignment-current")).not.toContain("session-old")
  expect(content("assignment-history")).toContain("session-old")
  expect(metric(copy.heartbeat)?.textContent).toBe(copy.unknown)
  expect(content("assignment-observation")).not.toContain(copy.reportedRunning)
})

it.each(["user", "dependency", "running_tool"] as const)("compares the %s allowance at the saved check with an exclusive deadline", (kind) => {
  const localized = makeAssignmentHealthCopy(uiText)
  const label = "Diagnostic allowance at last check"
  const wait = { kind, issuedAt: now - 3000, allowanceUntil: now - 1000 }
  const runtimeObservation = sample({ wait })
  for (const [lastCheck, expected] of [
    [wait.issuedAt - 1, localized.unknown], [wait.issuedAt, "Within the allowance"],
    [wait.allowanceUntil - 1, "Within the allowance"], [wait.allowanceUntil, "Allowance elapsed"],
    [wait.allowanceUntil + 1, "Allowance elapsed"],
  ] as const) {
    update({ copy: localized, runtimeObservation, patrolStatus: { status: "available",
      checkpoint: { ...checkpoint(), incident: null, lastCheck } } })
    expect(metric(label)?.textContent).toBe(expected)
    expect(metric(localized.waitReason)?.textContent).toBe(localized[kind])
    expect(metric(localized.diagnosticAllowance)?.querySelector("time")?.dateTime).toBe(new Date(wait.allowanceUntil).toISOString())
  }
  for (const patrolStatus of [{ status: "stale", checkpoint: staleCheckpoint({}) }, { status: "not_checked" }, { status: "busy" }] as const) {
    update({ copy: localized, runtimeObservation, patrolStatus })
    expect(metric(label)?.textContent).toBe(localized.unknown)
  }
  update({ copy: localized, runtimeObservation: sample({ wait, outcomeUnknown: true }),
    patrolStatus: { status: "available", checkpoint: checkpoint() } })
  expect(metric(label)?.textContent).toBe(localized.unknown)
  update({ copy: localized, runtimeObservation: sample() })
  expect(metric(label)).toBeUndefined()
})

it("renders heartbeat, progress, waiting and block reasons as independent facts", () => {
  update({ runtimeObservation: sample({
    startedAt: now - 10_000, heartbeatAt: now - 2000,
    wait: { kind: "running_tool", issuedAt: now - 4000, allowanceUntil: now + 60_000 },
  }), blockReason: "Waiting for an accepted dependency" })
  expect(content("assignment-observation")).toContain(copy.heartbeatHint)
  expect(content("assignment-observation")).toContain(copy.running_tool)
  expect(content("assignment-observation")).toContain("Waiting for an accepted dependency")
  expect(metric(copy.progress)?.textContent).toBe(copy.unknown)
  expect(metric(copy.heartbeat)?.querySelector("time")?.dateTime).toBe("2026-10-17T17:29:58.000Z")
})

it.each([
  ["zh-TW", "上次心跳", "上次有效進展", "正在等待執行中的工具", "重複發生錯誤", "診斷中", "檢查點忙碌中"],
  ["ja-JP", "前回のハートビート", "前回の有効な進捗", "実行中のツールを待機中", "エラーの繰り返し", "診断中", "チェックポイントは使用中です"],
  ["fr-FR", "Dernier signe de vie", "Dernière progression effective", "En attente de la fin d’un outil", "Erreurs répétées", "Diagnostic en cours", "Point de contrôle occupé"],
  ["hi-IN", "आखिरी हार्टबीट", "आखिरी वास्तविक प्रगति", "चल रहे टूल की प्रतीक्षा है", "बार-बार त्रुटियाँ", "निदान जारी है", "चेकपॉइंट व्यस्त है"],
] as const)("localizes live observations and historical diagnoses together in %s", async (locale, heartbeat, progress, waiting, reason, phase, busy) => {
  const patrolStatus = { status: "stale", checkpoint: staleCheckpoint({
    phase: "diagnosing", attempts: 1, opened: { at: now - 6000, cursor: 8, revision: 18 },
  }) } as const
  update({ patrolStatus })
  await changeLocale(locale, { persist: false })
  flush()
  expect(content("assignment-patrol")).toContain(reason)
  expect(content("assignment-patrol")).toContain(phase)

  const localized = makeAssignmentHealthCopy(uiText)
  update({ locale, copy: localized, patrolStatus, runtimeObservation: sample({
    startedAt: now - 8000, heartbeatAt: now - 2000,
    wait: { kind: "running_tool", issuedAt: now - 4000, allowanceUntil: now + 60_000 },
  }) })
  expect(metric(heartbeat)?.querySelector("time")?.dateTime).toBe(new Date(now - 2000).toISOString())
  expect(metric(progress)?.textContent).toBe(localized.unknown)
  expect(metric(localized.incidentProgress)?.textContent).toBe(localized.noNewProgress)
  expect(localized.incidentProgress).not.toBe("Progress since the incident opened")
  expect(localized.noNewProgress).not.toBe("No new progress confirmed")
  expect(localized.progress_observed).not.toBe("Effective progress observed")
  expect(metric(localized.waitReason)?.textContent).toBe(waiting)
  expect(metric(localized.allowanceAtCheck)?.textContent).toBe(localized.unknown)
  expect(localized.allowanceAtCheck).not.toBe("Diagnostic allowance at last check")
  expect(localized.withinAllowance).not.toBe("Within the allowance")
  expect(localized.allowanceElapsed).not.toBe("Allowance elapsed")
  expect(new Set([localized.user, localized.dependency, localized.running_tool]).size).toBe(3)

  update({ locale, copy: localized, patrolStatus: { status: "busy" } })
  expect(content("patrol-checkpoint-state")).toBe(busy)
  expect(content("assignment-patrol")).not.toContain(reason)
})

it("keeps explicit outcome uncertainty separate from runtime progress or acceptance", () => {
  update({ attempts: read([attempt({ state: "outcome_unknown" })]), runtimeObservation: sample({ outcomeUnknown: true }) })
  expect(content("assignment-observation")).toContain(copy.outcomeUnknown)
  expect(metric(copy.progress)?.textContent).toBe(copy.unknown)
  expect(metric(copy.heartbeat)?.textContent).toBe(copy.unknown)
  expect(content("assignment-observation")).not.toContain(copy.terminal_observed)
})

it("rejects cross-Work attempt/Patrol facts without exposing session or incident evidence", async () => {
  vi.spyOn(apiClient, "postOnce").mockResolvedValueOnce({
    scope: { ...scope, work_id: "another-work" }, ticket_commit: target.snapshot.commit, checkpoint: { secret: "hidden-evidence" },
  })
  const patrolStatus = await readPatrolStatus(target, signal())
  update({ attempts: read([attempt({ work_id: "another-work", runtime: { session_id: "hidden-session", run_id: "hidden-run" } })]),
    patrolStatus })
  expect(content("assignment-source-status")).toBe(copy.unknown)
  expect(content("assignment-owner-status")).toBe(copy.ownerUnknown)
  expect(content("patrol-checkpoint-state")).toBe(uiText("assignment_health_unknown"))
  expect(host.textContent).not.toContain("hidden-session")
  expect(host.textContent).not.toContain("hidden-evidence")
  expect(content("assignment-patrol")).not.toContain(uiText("assignment_health_no_incidents"))
})

it("does not infer process termination from a missing active-assignment reference", () => {
  update({ currentAssignmentId: null, attempts: read([attempt({ state: "cancelled" }),
    attempt({ id: "confirmed-stopped", state: "cancelled", process_stopped: true })]) })
  expect(content("assignment-owner-status")).toBe(copy.noCurrentExecutor)
  expect(content("assignment-current")).toContain(copy.noCurrentHint)
  expect(metric(copy.heartbeat)?.textContent).toBe(copy.unknown)
  expect(content("assignment-history")).toContain(copy.stopUnconfirmed)
  expect(content("assignment-history")).toContain(copy.stoppedConfirmed)
})

it.each([
  ["budget/work", "Insufficient token budget for this work item"],
  ["budget/daily", "Insufficient daily token budget"],
  ["budget/total", "Insufficient total token budget"],
  ["budget/unavailable", "Token budget unavailable"],
  ["provider", "Diagnostic provider unavailable"],
  ["input", "Invalid diagnostic data"],
  ["session_timeout", "Diagnostic session timed out"],
  ["unknown_usage", "Diagnostic token usage unknown"],
  ["attempt_limit", "Diagnostic attempt limit reached"],
  ["budget/future", "budget/future"],
  ["future_block", "future_block"],
])("describes the saved patrol block %s and clears it on refresh", (blockedReason, label) => {
  update({ patrolStatus: { status: "available", checkpoint: checkpoint({ phase: "blocked", blockedReason }) } })
  expect(content("assignment-patrol")).toContain(label)
  update({ patrolStatus: { status: "busy" } })
  expect(content("assignment-patrol")).not.toContain(label)
})

it("distinguishes saved incidents with the same assignment and sequence across work and generation changes", () => {
  const identity = () => [...host.querySelectorAll("[data-testid='assignment-patrol'] dt")]
    .filter((term) => ["Project ID", "Work ID", "Assignment", "Generation", "Incident progress boundary"].includes(term.textContent ?? ""))
    .map((term) => term.nextElementSibling?.textContent)
  update({ patrolStatus: { status: "available", checkpoint: checkpoint() } })
  expect(identity()).toEqual(["project", "work", "assignment-current", "2", "8"])

  const next = { projectId: "other-project", workId: "other-work", generation: 3 }
  update({ workId: next.workId, generation: next.generation,
    patrolStatus: { status: "stale", checkpoint: staleCheckpoint(next) } })
  expect(identity()).toEqual(["other-project", "other-work", "assignment-current", "3", "8"])

  update({ patrolStatus: { status: "available", checkpoint: { ...checkpoint(), incident: null } } })
  expect(identity()).toEqual([])
  update({ patrolStatus: { status: "busy" } })
  expect(identity()).toEqual([])
})

it("distinguishes advice, delivery and patrol resolution across updates and language changes", async () => {
  const record = {
    assignmentAuthorityEpoch: 7, opened: { at: now - 6000, cursor: 9, revision: 8 },
    attempts: 1, lastDiagnosis: now - 4000,
    diagnosis: { cursor: 11, revision: 10, advice: "observe" as const, uncertain: true },
    escalation: { reason: "persistent_anomaly", deliveries: 1, queued: true, nextDelivery: now },
  }
  update({ patrolStatus: { status: "available", checkpoint: checkpoint(record) } })
  const patrol = () => content("assignment-patrol")
  for (const value of ["Authority epoch7", "Event 9 · record v8", "Event 11 · record v10",
    "Continue observing", "Marked uncertain", "Queued in Supervisor Inbox"]) expect(patrol()).toContain(value)
  expect(patrol()).not.toContain("Patrol resolution time")
  update({ patrolStatus: { status: "stale", checkpoint: staleCheckpoint({ ...record, phase: "resolved",
    diagnosis: { ...record.diagnosis, advice: { escalate: "authority_change" }, uncertain: false },
    resolution: { at: now - 2000, cursor: 17 },
  }) } })
  expect(patrol()).toContain("Patrol resolution time")
  expect(patrol()).toContain("Event 17")
  expect(patrol()).toContain("Authority changed")
  expect(patrol()).not.toContain("Marked uncertain")
  expect(patrol()).not.toContain("Continue observing")
  for (const [locale, label, epoch] of [
    ["zh-CN", "巡检记录的解决时间", "权限纪元"], ["zh-TW", "巡檢記錄的解決時間", "權限紀元"],
    ["ja-JP", "巡回で解決を記録した日時", "権限の世代"], ["fr-FR", "Résolution enregistrée par la surveillance", "Version des autorisations"],
    ["hi-IN", "निगरानी में दर्ज समाधान का समय", "अनुमति संस्करण"],
  ] as const) {
    await changeLocale(locale, { persist: false })
    flush()
    expect(patrol()).toContain(label)
    expect(patrol()).toContain(epoch)
  }
  update({ patrolStatus: { status: "busy" } })
  expect(host.querySelectorAll("[data-testid='assignment-patrol'] time")).toHaveLength(0)
})

it.each([
  ["cooldown", "cooldownUntil", "patrol_status_cooldown_end"],
  ["diagnosing", "diagnosticDeadline", "patrol_status_diagnostic_deadline"],
] as const)("shows the saved %s deadline and clears it on phase or checkpoint changes", async (phase, field, label) => {
  const record = { phase, attempts: 1, lastDiagnosis: now - 2000 }
  const end = now + 120_000
  const deadline = () => [...host.querySelectorAll("[data-testid='assignment-patrol'] dt")]
    .find((element) => element.textContent === uiText(label))?.nextElementSibling
  update({ patrolStatus: { status: "available", checkpoint: checkpoint(record) } })
  expect(deadline()?.textContent).toBe(uiText("assignment_health_unknown"))
  expect(deadline()?.querySelector("time")).toBeNull()

  update({ patrolStatus: { status: "stale", checkpoint: staleCheckpoint({ ...record, [field]: end }) } })
  for (const locale of ["en-US", "zh-CN", "zh-TW", "fr-FR", "ja-JP", "hi-IN"] as const) {
    await changeLocale(locale, { persist: false })
    flush()
    expect(content("assignment-patrol")).toContain(uiText("patrol_status_historical_hint", { checked: 19, current: 21 }))
    expect(deadline()?.querySelector("time")?.dateTime).toBe(new Date(end).toISOString())
  }
  update({ patrolStatus: { status: "available", checkpoint: checkpoint() } })
  expect(deadline()).toBeUndefined()
  update({ patrolStatus: { status: "available", checkpoint: checkpoint({ ...record, [field]: end }) } })
  expect(deadline()?.querySelector("time")?.dateTime).toBe(new Date(end).toISOString())
  update({ patrolStatus: { status: "busy" } })
  expect(deadline()).toBeUndefined()
})

it("updates the saved block reason when the display language changes", async () => {
  update({ patrolStatus: { status: "stale", checkpoint: staleCheckpoint({ phase: "blocked", blockedReason: "budget/daily" }) } })
  for (const [locale, label] of [
    ["zh-CN", "每日 Token 预算不足"],
    ["zh-TW", "每日 Token 預算不足"],
    ["fr-FR", "Budget quotidien de jetons insuffisant"],
    ["ja-JP", "1 日のトークン予算が不足しています"],
    ["hi-IN", "दैनिक टोकन बजट अपर्याप्त है"],
  ] as const) {
    await changeLocale(locale, { persist: false })
    flush()
    expect(content("assignment-patrol")).toContain(label)
    expect(content("assignment-patrol")).toContain(uiText("patrol_status_historical_hint", { checked: 19, current: 21 }))
  }
})

it.each([
  ["reconcile_receipt", "Result needs verification"],
  ["deterministic_anomaly", "Reproducible error"],
  ["replan", "Plan needs revision"],
  ["resource_conflict", "Resource conflict"],
  ["acceptance_dispute", "Disagreement over acceptance"],
  ["uncertain", "Diagnosis inconclusive"],
  ["persistent_anomaly", "Persistent issue"],
  ["diagnostic_timeout", "Diagnosis timed out"],
  ["diagnostic_unavailable", "Diagnosis unavailable"],
  ["budget_blocked", "Budget prevents diagnosis"],
  ["invalid_diagnostic", "Invalid diagnosis"],
  ["future_reason", "future_reason"],
])("explains the saved escalation reason %s until the next checkpoint clears it", (reason, label) => {
  update({ patrolStatus: { status: "available", checkpoint: checkpoint({ escalation: {
    reason, deliveries: 1, queued: true, nextDelivery: now,
  } }) } })
  expect(content("assignment-patrol")).toContain(label)
  update({ patrolStatus: { status: "available", checkpoint: checkpoint() } })
  expect(content("assignment-patrol")).not.toContain(label)
})

it("shows distinct current limits without rewriting saved counts or inferring a retry", () => {
  const patrol = () => content("assignment-patrol")
  const escalation = { reason: "uncertain", deliveries: 1, queued: true, nextDelivery: now }
  update({ patrolStatus: { status: "available", checkpoint: checkpoint({
    diagnosticAttemptLimit: 3, escalation: { ...escalation, deliveryLimit: 2 },
  }) } })
  expect(patrol()).toContain("0 · current limit 3")
  expect(patrol()).toContain("1 · current limit 2")
  update({ patrolStatus: { status: "stale", checkpoint: staleCheckpoint({ attempts: 4, diagnosticAttemptLimit: 2, escalation }) } })
  expect(patrol()).toContain("4 · current limit 2")
  expect(patrol()).not.toContain("1 · current limit")
  expect(patrol()).not.toContain(uiText("patrol_status_escalation_next"))
  update({ patrolStatus: { status: "available", checkpoint: checkpoint({ attempts: 4, escalation }) } })
  expect(patrol()).not.toContain("current limit")
})

it("stops showing a future delivery at the Host limit and clears the warning after a receipt", () => {
  const patrol = () => content("assignment-patrol")
  const next = uiText("patrol_status_escalation_next")
  const exhausted = "Delivery attempt limit reached"
  const escalation = { reason: "persistent_anomaly", deliveries: 2, deliveryLimit: 2, queued: false, nextDelivery: now }
  update({ patrolStatus: { status: "available", checkpoint: checkpoint({ escalation: { ...escalation, deliveryLimit: 3 } }) } })
  expect(patrol()).toContain(next)
  expect(patrol()).not.toContain(exhausted)
  update({ patrolStatus: { status: "stale", checkpoint: staleCheckpoint({ escalation }) } })
  expect(patrol()).not.toContain(next)
  expect(patrol()).toContain(exhausted)
  expect(patrol()).toContain(uiText("patrol_status_escalation_unconfirmed"))
  update({ patrolStatus: { status: "available", checkpoint: checkpoint({ escalation: { ...escalation, queued: true } }) } })
  expect(patrol()).toContain(uiText("patrol_status_escalation_queued"))
  expect(patrol()).not.toContain(exhausted)
  expect(patrol()).not.toContain(next)
  update({ patrolStatus: { status: "available", checkpoint: checkpoint({ escalation, phase: "resolved" }) } })
  expect(patrol()).not.toContain(exhausted)
  expect(patrol()).not.toContain(next)
})

it("keeps delivery history without scheduling a retry on a resolved incident", () => {
  const escalation = { reason: "uncertain", deliveries: 1, queued: false, nextDelivery: now }
  const patrol = () => content("assignment-patrol")
  const next = uiText("patrol_status_escalation_next")
  update({ patrolStatus: { status: "available", checkpoint: checkpoint({ escalation }) } })
  expect(patrol()).toContain(next)
  // Older hosts can omit the resolution timestamp.
  update({ patrolStatus: { status: "stale", checkpoint: staleCheckpoint({ escalation, phase: "resolved" }) } })
  expect(patrol()).not.toContain(next)
  expect(patrol()).toContain(uiText("patrol_status_escalation_unconfirmed"))
  expect(patrol()).toContain(uiText("patrol_escalation_uncertain"))
})

it("translates a historical escalation reason when the language changes", async () => {
  update({ patrolStatus: { status: "stale", checkpoint: staleCheckpoint({ escalation: {
    reason: "uncertain", deliveries: 0, queued: false, nextDelivery: now,
  } }) } })
  for (const [locale, label, heading] of [
    ["zh-CN", "诊断结论不确定", "升级原因"],
    ["zh-TW", "診斷結論不確定", "升級原因"],
    ["fr-FR", "Diagnostic non concluant", "Motif de l’escalade"],
    ["ja-JP", "診断結果が不確か", "エスカレーションの理由"],
    ["hi-IN", "निदान अनिर्णायक है", "मामला आगे भेजने का कारण"],
  ] as const) {
    await changeLocale(locale, { persist: false })
    flush()
    expect(content("assignment-patrol")).toContain(label)
    expect(content("assignment-patrol")).toContain(heading)
    expect(content("assignment-patrol")).toContain(uiText("patrol_status_escalation_unconfirmed"))
    expect(content("assignment-patrol")).toContain(uiText("patrol_status_historical_hint", { checked: 19, current: 21 }))
  }
})

it.each([
  ["diagnosing", "Diagnosis in progress"],
  ["awaiting_provider", "Waiting for the provider to report usage"],
  ["known", "Usage recorded"],
  ["over_cap", "Usage exceeded the reserved limit"],
  ["unknown", "Usage unknown"],
] as const)("shows pending %s usage and clears the detail on an older snapshot", (pendingDiagnosticUsage, label) => {
  const pending = "Patrol usage settlement pending"
  update({ patrolStatus: { status: "stale", checkpoint: staleCheckpoint({
    phase: pendingDiagnosticUsage === "diagnosing" ? "diagnosing" : "open",
    attempts: 1, accountingPending: true, pendingDiagnosticUsage,
  }) } })
  expect(content("assignment-patrol")).toContain(pending)
  expect(content("assignment-patrol")).toContain(label)
  update({ patrolStatus: { status: "available", checkpoint: checkpoint({ attempts: 1, accountingPending: true }) } })
  expect(content("assignment-patrol")).toContain(pending)
  expect(content("assignment-patrol")).not.toContain(label)
  update({ patrolStatus: { status: "available", checkpoint: checkpoint({ attempts: 1 }) } })
  expect(content("assignment-patrol")).not.toContain(pending)
})

it("compares live progress with the incident opening independently of queue delivery and resolution", () => {
  const label = "Progress since the incident opened"
  const localized = makeAssignmentHealthCopy(uiText)
  const incident = {
    opened: { at: now - 2000, cursor: 8, revision: 18 },
    escalation: { reason: "uncertain", deliveries: 1, queued: true, nextDelivery: now },
  }
  const saved = checkpoint(incident)
  const available = { status: "available", checkpoint: saved } as const
  const runtime = (sequence: number, at: number) => sample({
    startedAt: now - 4000, heartbeatAt: now, progress: { sequence, at },
  })
  update({ copy: localized, patrolStatus: available, runtimeObservation: sample({ startedAt: now - 4000, heartbeatAt: now }) })
  expect(content("assignment-patrol")).toContain(uiText("assignment_health_open"))
  expect(content("assignment-patrol")).toContain(uiText("patrol_status_escalation_queued"))
  expect(metric(localized.progress)?.textContent).toBe(localized.unknown)
  expect(metric(label)?.textContent).toBe("No new progress confirmed")
  for (const observation of [runtime(8, now), runtime(9, now - 2001)]) {
    update({ copy: localized, patrolStatus: available, runtimeObservation: observation })
    expect(metric(label)?.textContent).toBe("No new progress confirmed")
  }
  update({ copy: localized, patrolStatus: { status: "stale", checkpoint: staleCheckpoint(incident) },
    runtimeObservation: runtime(9, now - 2000) })
  expect(metric(localized.progressSequence)?.textContent).toBe("9")
  expect(metric(label)?.textContent).toBe(localized.progress_observed)
  expect(content("assignment-patrol")).toContain(uiText("assignment_health_open"))
  expect(content("assignment-patrol")).not.toContain(uiText("patrol_status_resolved"))
  for (const observation of [sample(), sample({ outcomeUnknown: true }), runtime(9, now + 1), { status: "unavailable" } as const]) {
    update({ copy: localized, patrolStatus: available, runtimeObservation: observation })
    expect(metric(label)?.textContent).toBe(localized.unknown)
  }
  update({ copy: localized, patrolStatus: { status: "available", checkpoint: checkpoint() }, runtimeObservation: runtime(9, now) })
  expect(metric(label)?.textContent).toBe(localized.unknown)
  for (const change of [{ generation: 1 }, { assignmentId: "earlier" }, { workId: "another" }, { phase: "resolved" }] as const) {
    update({ copy: localized, patrolStatus: { status: "available", checkpoint: checkpoint({ ...incident, ...change }) },
      runtimeObservation: runtime(9, now) })
    expect(metric(label)).toBeUndefined()
  }
})

it("shows the millisecond differences used for progress and wait decisions", async () => {
  const diagnosis = now - 2800
  const checked = now - 900
  for (const locale of ["en-US", "zh-CN", "zh-TW", "fr-FR", "ja-JP", "hi-IN"] as const) {
    await changeLocale(locale, { persist: false })
    const localized = makeAssignmentHealthCopy(uiText)
    update({
      locale, copy: localized,
      patrolStatus: { status: "available", checkpoint: { ...checkpoint({
        opened: { at: now - 8000, cursor: 8, revision: 16 },
        attempts: 1, lastDiagnosis: diagnosis,
        diagnosis: { cursor: 12, revision: 18, advice: "observe", uncertain: true },
      }), lastCheck: checked } },
      runtimeObservation: sample({
        startedAt: now - 9000, progress: { sequence: 13, at: diagnosis + 1 },
        wait: { kind: "running_tool", issuedAt: now - 2000, allowanceUntil: checked + 1 },
      }),
    })
    expect(metric(localized.diagnosisProgress)?.textContent).toBe(localized.progress_observed)
    expect(metric(localized.allowanceAtCheck)?.textContent).toBe(localized.withinAllowance)
    const displayed = (at: number) => host.querySelector(`time[datetime="${new Date(at).toISOString()}"]`)!.textContent
    const fraction = new Intl.NumberFormat(locale, { minimumFractionDigits: 3 })
    for (const at of [diagnosis, diagnosis + 1, checked, checked + 1]) {
      expect(displayed(at)).toContain(fraction.format((at % 1000) / 1000).slice(1))
    }
  }
})

it("distinguishes progress before the recorded diagnosis from progress after it", () => {
  const localized = makeAssignmentHealthCopy(uiText)
  const label = "Progress after the recorded diagnosis"
  const incident = {
    opened: { at: now - 8000, cursor: 8, revision: 16 },
    attempts: 1, lastDiagnosis: now - 3000,
    diagnosis: { cursor: 12, revision: 18, advice: "observe" as const, uncertain: true },
    escalation: { reason: "uncertain", deliveries: 1, queued: true, nextDelivery: now },
  }
  const show = (progress: RuntimeFacts["progress"], status: "available" | "stale" = "available") =>
    update({
      copy: localized,
      patrolStatus: { status, checkpoint: status === "available" ? checkpoint(incident) : staleCheckpoint(incident) },
      runtimeObservation: sample({ startedAt: now - 9000, heartbeatAt: now, progress }),
    })
  show(null)
  expect(metric(label)?.textContent).toBe(localized.noNewProgress)
  show({ sequence: 12, at: now - 4000 })
  expect(metric(localized.incidentProgress)?.textContent).toBe(localized.progress_observed)
  expect(metric(label)?.textContent).toBe(localized.noNewProgress)
  show({ sequence: 13, at: incident.lastDiagnosis })
  expect(metric(label)?.textContent).toBe(localized.noNewProgress)
  show({ sequence: 13, at: incident.lastDiagnosis + 1 }, "stale")
  expect(metric(label)?.textContent).toBe(localized.progress_observed)
  expect(content("assignment-patrol")).not.toContain(uiText("patrol_status_resolved"))
  show({ sequence: 12, at: now })
  expect(metric(label)?.textContent).toBe(localized.unknown)
  show({ sequence: 14, at: now + 1 })
  expect(metric(label)?.textContent).toBe(localized.unknown)
})

it("keeps missing diagnosis evidence unknown and drops the comparison on refresh", () => {
  const localized = makeAssignmentHealthCopy(uiText)
  const label = "Progress after the recorded diagnosis"
  const incident = {
    opened: { at: now - 8000, cursor: 8, revision: 16 },
    attempts: 1, lastDiagnosis: now - 3000,
    diagnosis: { cursor: 12, revision: 18, advice: "observe" as const, uncertain: false },
  }
  const runtimeObservation = sample({ startedAt: now - 9000, progress: { sequence: 13, at: now - 1000 } })
  const show = (change: Parameters<typeof checkpoint>[0], observation = runtimeObservation) =>
    update({ copy: localized, patrolStatus: { status: "available", checkpoint: checkpoint({ ...incident, ...change }) }, runtimeObservation: observation })
  show({})
  expect(metric(label)?.textContent).toBe(localized.progress_observed)
  for (const change of [{ diagnosis: null }, { lastDiagnosis: now + 1 }, { opened: null }]) {
    show(change)
    expect(metric(label)?.textContent).toBe(localized.unknown)
  }
  for (const observation of [sample(), sample({ startedAt: now + 1 }), sample({ outcomeUnknown: true }),
    { status: "unavailable" } as const]) {
    show({}, observation)
    expect(metric(label)?.textContent).toBe(localized.unknown)
  }
  for (const change of [{ lastDiagnosis: null, diagnosis: null }, { generation: 1 }, { assignmentId: "other" },
    { workId: "another" }, { phase: "resolved" }] as const) {
    show(change)
    expect(metric(label)).toBeUndefined()
  }
})

it("shows the saved event position without an incident and clears it on refresh", async () => {
  const position = () => host.querySelector('[data-testid="patrol-checkpoint-cursor"]')?.textContent
  const saved = { ...checkpoint(), incident: null }
  update({ patrolStatus: { status: "available", checkpoint: saved } })
  expect(position()).toBe("Event position 20")
  update({ patrolStatus: { status: "stale", checkpoint: { ...saved, cursor: 0, checkedRevision: 0 } } })
  for (const [locale, expected] of [
    ["en-US", "Event position 0"], ["zh-CN", "事件位置 0"], ["zh-TW", "事件位置 0"],
    ["fr-FR", "Position dans le journal 0"], ["ja-JP", "イベント位置 0"], ["hi-IN", "इवेंट की स्थिति 0"],
  ] as const) {
    await changeLocale(locale, { persist: false })
    flush()
    expect(position()).toBe(expected)
  }
  update({ patrolStatus: { status: "busy" } })
  expect(position()).toBeUndefined()
})

it("shows the two execution revisions on stale checks without incidents and clears them on refresh", async () => {
  const sample = { ...checkpoint(), checkedRevision: 0, currentRevision: 21, incident: null }
  update({ patrolStatus: { status: "stale", checkpoint: sample } })
  for (const [locale, expected] of [
    ["en-US", "version 0 of the execution record. The current version is 21"],
    ["zh-CN", "第 0 版，当前为第 21 版"],
    ["zh-TW", "第 0 版，目前為第 21 版"],
    ["fr-FR", "version 0 du journal d’exécution. La version actuelle est la 21"],
    ["ja-JP", "バージョン 0 です。現在はバージョン 21"],
    ["hi-IN", "संस्करण 0 इस्तेमाल हुआ था। मौजूदा संस्करण 21"],
  ] as const) {
    await changeLocale(locale, { persist: false })
    flush()
    expect(content("patrol-execution-revision")).toContain(expected)
  }
  update({ patrolStatus: { status: "available", checkpoint: { ...sample, checkedRevision: 21 } } })
  expect(content("patrol-execution-revision")).toBe(uiText("patrol_status_current_hint", { checked: 21 }))
  update({ patrolStatus: { status: "busy" } })
  expect(host.querySelector('[data-testid="patrol-execution-revision"]')).toBeNull()
})

it("shows stale Patrol checkpoints as historical and distinguishes unknown from an empty saved record", () => {
  update({ patrolStatus: { status: "stale", checkpoint: staleCheckpoint({ phase: "resolved" }) } })
  expect(content("patrol-checkpoint-state")).toBe(uiText("patrol_status_stale"))
  expect(content("assignment-patrol")).toContain(uiText("patrol_status_historical_hint", { checked: 19, current: 21 }))
  expect(content("assignment-patrol")).toContain(target.assignmentId)
  update({ patrolStatus: { status: "unknown" } })
  expect(content("assignment-patrol")).not.toContain(target.assignmentId)
  expect(content("assignment-patrol")).not.toContain(uiText("assignment_health_no_incidents"))
})

it("renders the same saved attempt identity on remount without transport, timers or recovery actions", () => {
  const transport = vi.spyOn(apiClient, "postOnce")
  const fetch = vi.spyOn(globalThis, "fetch")
  const interval = vi.spyOn(window, "setInterval")
  const status: PatrolStatusRead = { status: "available", checkpoint: checkpoint() }
  update({ patrolStatus: status })
  const before = content("assignment-patrol")
  dispose()
  mount()
  update({ patrolStatus: status })
  expect(before).toContain(target.assignmentId)
  expect(content("assignment-patrol")).toBe(before)
  expect(transport).not.toHaveBeenCalled()
  expect(fetch).not.toHaveBeenCalled()
  expect(interval).not.toHaveBeenCalled()
  expect(openSession).not.toHaveBeenCalled()
  expect(host.querySelector("button")).toBeNull()
})
