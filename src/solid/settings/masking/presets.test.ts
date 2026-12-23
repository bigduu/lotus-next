import { expect, it } from "vitest"
import { blank, parsePresets, policyPayload, readPolicy, samePresets } from "./presets"
import { readPresetPreview } from "./preview"

const section = {
  revision: 17, status: "healthy",
  data: { keyword_masking: { entries: [{ pattern: "manual", match_type: "exact", enabled: true }] }, patrol_model: "retain" },
}
const presets = { ...blank(), strict: true, actions: { path: "mask", china_resident_id: "warn" } } as const
it("upgrades an explicit draft without changing other model policy settings or the original list", () => {
  const policy = readPolicy(section)
  expect(policy.presets).toEqual(blank())
  const payload = policyPayload(policy, policy.rules, presets)
  expect(payload).toEqual({ expected_revision: 17, data: {
    patrol_model: "retain", keyword_masking: { ...section.data.keyword_masking, presets_v2: presets },
  } })
  expect(samePresets(readPolicy({ ...section, data: payload.data }).presets, presets)).toBe(true)
  expect(samePresets(policy.presets, presets)).toBe(false)
  expect(samePresets({ ...presets, folder_names: ["demo"] }, presets)).toBe(false)
})

it("uses policy metadata for credential actions and configured folder names", () => {
  const policy = readPolicy(section)
  const draft = { ...blank(), actions: { credential_mode: "block", path: "mask" } as const, folder_names: ["demo"] }
  const payload = policyPayload(policy, policy.rules, draft)
  expect(payload.data.keyword_masking.presets_v2).toEqual(draft)
  expect(readPolicy({ ...section, data: payload.data }).presets).toEqual(draft)
})

it("allows the initial default section only when the Host has never saved or recovered it", () => {
  const initial = { status: "missing", source_kind: "default", revision: 0, last_error: null,
    data: { keyword_masking: { entries: [] } } }
  expect(readPolicy(initial)).toMatchObject({ revision: 0, rules: [], presets: blank() })
  for (const change of [{ revision: 1 }, { status: "degraded" }, { last_error: "read failure" }, { source_kind: "backup" }]) {
    expect(() => readPolicy({ ...initial, ...change })).toThrow()
  }
})

it("rejects an unavailable, unsafe or newer policy instead of losing unsupported settings", () => {
  for (const change of [{ status: "invalid" }, { revision: -1 }, { revision: 1e20 }, { data: {} },
    { data: { keyword_masking: { entries: [], future: true } } }]) {
    expect(() => readPolicy({ ...section, ...change })).toThrow()
  }
  for (const change of [{ actions: { email: "upload" } }, { actions: { username: "mask" } },
    { actions: { future: "mask" } }, { future: true }, { folder_names: ["../user"] },
    { accounts: ["界".repeat(43)] }, { accounts: Array(33).fill("demo") }, { strict: null }]) {
    expect(() => parsePresets({ ...presets, ...change })).toThrow()
  }
})

const sample = "/Users/demo/file.rs"
const preview = {
  version: 2, source: "draft", matches_published: false, enabled_rules: 0,
  strict: true, placeholder_scope: "preview", replacements: 1, hold: null,
  categories: { path: { action: "mask", count: 1 }, china_resident_id: { action: "warn", count: 0 } },
  coverage: { scope: "outbound_text", text: "checked", image_pixels: "not_checked", file_bytes: "not_checked",
    external_tools: "not_checked", protocol_fields: "not_checked" },
}
it("keeps unchecked text separate from zero matches, and never assumes a Vision destination", () => {
  const data = { ...preview, strict: false, replacements: 0, categories: {}, text: sample,
    configured_roles: { chat: { provider: "fixture", model: "chat" }, vision: { provider: "fixture", model: "https://other.invalid" } } }
  expect(readPresetPreview(data, [], sample, blank(), false)).toBeNull()
  const unchecked = { ...data, coverage: { ...preview.coverage, text: "not_checked" } }
  expect(readPresetPreview(unchecked, [], sample, blank(), false)).toMatchObject({
    checks: [], roles: { chat: "fixture / chat", vision: null },
  })
  expect(readPresetPreview({ ...unchecked, replacements: 1 }, [], sample, blank(), false)).toBeNull()
})

it("requires every selected check and never presents an outgoing sample for a hold", () => {
  const parse = (extra: object, media = false) => readPresetPreview({ ...preview, ...extra }, [], sample, presets, media)
  const text = "/Users/[PATH_1234]/file.rs"
  expect(parse({ text })).toMatchObject({ text, matches: false, runtime: { state: "unknown" } })
  expect(parse({ text })?.checks).toHaveLength(2)
  for (const change of [{ text: sample }, { replacements: 0 }, { categories: {} },
    { categories: { ...preview.categories, path: { action: "warn", count: 1 } } },
    { strict: false }, { hold: "sensitive_value" }, { coverage: { ...preview.coverage, image_pixels: "checked" } }]) {
    expect(parse({ text, ...change })).toBeNull()
  }
  expect(parse({ text }, true)).toBeNull()
  expect(parse({ hold: "unchecked_media", text }, true)).toBeNull()
  expect(parse({ hold: "unchecked_media" }, true)).toMatchObject({ text: "", hold: "unchecked_media" })
  expect(parse({ hold: "unchecked_media" })).toBeNull()
})

it("keeps restoration opt-ins independent and omits both fields for legacy policies", () => {
  const policy = readPolicy(section)
  for (const options of [{ restore_replies: true }, { restore_file_paths: true }, { restore_replies: true, restore_file_paths: true }]) {
    const draft = { ...blank(), ...options }
    expect(samePresets(draft, blank())).toBe(false)
    const payload = policyPayload(policy, policy.rules, draft)
    expect(payload.data.keyword_masking.presets_v2).toEqual(draft)
    expect(readPolicy({ ...section, data: payload.data }).presets).toEqual(draft)
  }
  const disabled = { ...blank(), restore_replies: false, restore_file_paths: false }
  expect(samePresets(disabled, blank())).toBe(true)
  expect(policyPayload(policy, policy.rules, disabled).data.keyword_masking.presets_v2).toEqual(blank())
  for (const change of [{ restore_replies: "true" }, { restore_file_paths: 0 }, { restore_file_paths: null }]) {
    expect(() => parsePresets({ ...blank(), ...change })).toThrow()
  }
})
