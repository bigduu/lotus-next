import { expect, it, vi } from "vitest"
import { createPreviewRequest, readPreview } from "./preview"

const rules = [{ pattern: "\\p{Han}+", match_type: "regex", enabled: true }] as const
const checked = {
  version: 1, source: "draft", matches_published: true, enabled_rules: 1, text: "[MASKED]", replacements: 1,
  coverage: {
    scope: "manual_text", image_pixels: "not_checked", file_bytes: "not_checked",
    external_tools: "not_checked", protocol_fields: "not_checked",
  },
  provider_runtime: { state: "applied", applied_revision: 4, published_revision: 4 },
}

it("checks the scope and rule count independently of application evidence", () => {
  const parse = (overrides: object) => readPreview({ ...checked, ...overrides }, [...rules], "青熊")
  expect(parse({})).toEqual({ text: "[MASKED]", replacements: 1, matches: true, runtime: checked.provider_runtime })
  for (const bad of [
    { version: 2 }, { source: "published" }, { coverage: { ...checked.coverage, file_bytes: "checked" } },
    { enabled_rules: 0 }, { replacements: -1 }, { replacements: 0 }, { text: "界".repeat(6000) },
  ]) expect(parse(bad)).toBeNull()
  for (const runtime of [null, {}, { state: "applied" }, { ...checked.provider_runtime, applied_revision: 3 },
    { ...checked.provider_runtime, published_revision: Number.MAX_SAFE_INTEGER + 1 }]) {
    expect(parse({ provider_runtime: runtime })?.runtime.state).toBe("unknown")
  }
  expect(parse({ text: "青熊", replacements: 0 })?.replacements).toBe(0)
  expect(parse({ provider_runtime: { ...checked.provider_runtime, state: "failed" } })?.runtime.state).toBe("failed")
})

it("ignores late samples across cancellation, replacement and Host changes", async () => {
  let host = "one"
  const request = createPreviewRequest(() => host)
  const receive = vi.fn()
  let pending: AbortSignal | undefined
  const original = request.run(async (signal) => {
    pending = signal
    return "first"
  }, receive)
  await request.run(async () => "second", receive)
  expect(pending?.aborted).toBe(true)
  await original
  expect(receive.mock.calls).toEqual([["second"]])
  const switched = request.run(async () => "old-host", receive)
  host = "two"
  await switched
  const send = vi.fn()
  await request.run(send, receive)
  expect(send).not.toHaveBeenCalled()
  expect(receive.mock.calls).toEqual([["second"], [null], [null]])
})

it("drops a stale error and returns no private Host details for a current error", async () => {
  const request = createPreviewRequest(() => "one")
  const receive = vi.fn()
  const reject = async () => { throw new Error("synthetic-private-detail") }
  const first = request.run(reject, receive)
  request.reset()
  await first
  expect(receive).not.toHaveBeenCalled()
  await request.run(reject, receive)
  expect(receive.mock.calls).toEqual([[null]])
})
