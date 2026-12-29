import { describe, expect, it } from "vitest"
import { readScheduling, snapshotLifetime } from "./schedulingSnapshot"

const observed_at = "2026-08-12T12:00:00.123456Z"
const delivered = {
  role: "reviewer", pool: "build", candidates: 2, eligible: 1,
  observed_at, dispatched: true, worker_label: "Worker B",
  blockers: ["missing_tools"], missing_tools: ["session_message.send"],
}
const snapshot = { observed_at, pool_bindings: { reviewer: "build" }, last_decision: delivered }

describe("operator scheduling snapshot", () => {
  it("explains excluded members even when no worker was eligible", () => {
    const blockers = ["paused", "cluster_membership", "permission_mode"]
    const rejected = { ...delivered, candidates: 4, eligible: 0, dispatched: false, blockers, missing_tools: [] }
    expect(readScheduling({ ...snapshot, last_decision: rejected }, 0)?.decision).toMatchObject({
      candidates: 4, eligible: 0, blockers, dispatched: false,
    })
  })

  it("keeps role mappings separate from a missing or obsolete decision", () => {
    expect(readScheduling(undefined, 0)).toBeUndefined()
    expect(readScheduling({ observed_at }, 0)?.bindings).toBeUndefined()
    expect(readScheduling({ observed_at, pool_bindings: {} }, 0)?.bindings?.size).toBe(0)
    const remapped = readScheduling({ ...snapshot, pool_bindings: { reviewer: "new" } }, 0)
    expect(remapped?.bindings?.get("reviewer")).toBe("new")
    expect(remapped?.decision).toBeUndefined()
    expect(readScheduling({ ...snapshot, pool_bindings: {} }, 0)?.decision).toBeUndefined()
  })

  it("compares host timestamps and deducts transport time from the remaining lifetime", () => {
    const older = { ...snapshot, observed_at: "2026-08-12T12:00:45.123Z" }
    expect(readScheduling(older, 7_000)?.decision?.remaining).toBe(8_000)
    expect(readScheduling(older, 15_000)?.decision).toBeUndefined()
    expect(readScheduling({ ...snapshot, observed_at: "2026-08-11T12:00:00Z" }, 0)?.decision).toBeUndefined()
    expect(readScheduling(snapshot, snapshotLifetime)).toBeUndefined()
  })

  it("allows a mixed outcome and never promotes a rejected or unlabelled worker", () => {
    const read = (fields: object) => readScheduling({ ...snapshot, last_decision: { ...delivered, ...fields } }, 0)?.decision
    expect(read({})).toMatchObject({ worker: "Worker B", tools: ["session_message.send"], dispatched: true })
    expect(read({ dispatched: false })?.worker).toBeUndefined()
    expect(read({ worker_label: undefined })).toMatchObject({ dispatched: true, worker: undefined })
    expect(read({ worker_label: "wss://private.invalid" })?.worker).toBeUndefined()
    expect(read({ eligible: 0 })).toBeUndefined()
    expect(read({ eligible: 3 })).toBeUndefined()
  })

  it("drops malformed fields and excludes diagnostics outside the operator vocabulary", () => {
    for (const fields of [
      { missing_tools: ["private@host"] }, { blockers: ["raw diagnostic"] }, { blockers: ["toString"] },
      { role: "x".repeat(129) }, { missing_tools: Array(17).fill("tool") }, { dispatched: "true" },
    ]) {
      expect(readScheduling({ ...snapshot, last_decision: { ...delivered, ...fields } }, 0)?.decision).toBeUndefined()
    }
    expect(readScheduling({ ...snapshot, pool_bindings: { reviewer: "host:port" } }, 0)).toBeUndefined()
    const result = readScheduling({ ...snapshot, last_decision: { ...delivered, token: "fixture-secret" } }, 0)
    expect(JSON.stringify(result)).not.toContain("fixture-secret")
  })
})
