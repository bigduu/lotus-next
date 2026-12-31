import { request, BambooResponseError } from "./BambooSession"
import { sameAuthorization } from "./Transport"
import { ownerGuard } from "./settingsCatalog"
import { readRules, sameRules, type MaskRule } from "../../src/services/masking/rules"
import { blank, object, policyPayload, readPolicy, samePresets, type Policy, type Presets } from "../../src/services/masking/presets"
import { receipt } from "../../src/services/masking/preview"
import { readActivity } from "../../src/services/masking/activity"

const rulesPath = "bamboo/keyword-masking"
const sectionPath = "bamboo/config/sections/model-policy"

export class MaskFailure extends Error {
  constructor(readonly reason: "denied" | "invalid" | "changed" | "uncertain" | "unavailable") {
    super(reason)
  }
}
export type MaskDraft = { rules: MaskRule[]; presets: Presets }
export type MaskSnapshot = MaskDraft & { policy?: Policy }
export type Observation = { runtime: ReturnType<typeof receipt>; activity: ReturnType<typeof readActivity> }
export const unknownObservation = (): Observation => ({ runtime: receipt(null), activity: null })
export const sameDraft = (a: MaskDraft, b: MaskDraft) => sameRules(a.rules, b.rules) && samePresets(a.presets, b.presets)

function summary(value: unknown) {
  if (!object(value) || (value.policy_version !== undefined && value.policy_version !== 1 && value.policy_version !== 2))
    throw new MaskFailure("unavailable")
  return {
    version: value.policy_version === 2 ? 2 : 1,
    rules: readRules(value),
    runtime: receipt(value.provider_runtime),
    activity: readActivity(value.activity),
  }
}

function observation(stored: MaskSnapshot, info: ReturnType<typeof summary>): Observation {
  const applied = stored.policy && info.version === 2 && sameRules(info.rules, stored.rules) &&
    info.runtime.published_revision === stored.policy.revision
  return { runtime: applied ? info.runtime : receipt(null), activity: info.activity }
}

export function maskingHost(base: string, visible: () => boolean) {
  const sameAccount = sameAuthorization(base)
  const current = () => !!base && visible() && sameAccount()
  const owner = ownerGuard(base, current)
  function guard(signal?: AbortSignal) {
    if (!current()) throw new MaskFailure("denied")
    if (signal?.aborted) throw new MaskFailure("unavailable")
  }
  function classify(error: unknown): never {
    if (!current() || error instanceof BambooResponseError && [401, 403].includes(error.status))
      throw new MaskFailure("denied")
    if (error instanceof BambooResponseError && [409, 412].includes(error.status))
      throw new MaskFailure("changed")
    throw error
  }
  async function verify(signal?: AbortSignal) {
    guard(signal)
    if (!await owner().catch(classify)) throw new MaskFailure("denied")
    guard(signal)
  }
  async function call(path: string, method = "GET", body?: unknown, signal?: AbortSignal): Promise<unknown> {
    guard(signal)
    const response = await request(base + "/api/v1/" + path, {
      method, cache: "no-store", referrerPolicy: "no-referrer",
      ...(signal ? { signal: AbortSignal.any([signal, AbortSignal.timeout(10000)]) } : {}),
      ...(body === undefined ? {} : { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }),
    }).catch(classify)
    const result = await response.json()
    guard(signal)
    return result
  }
  async function load() {
    await verify()
    const info = summary(await call(rulesPath))
    const policy = info.version === 2 ? readPolicy(await call(sectionPath)) : undefined
    await verify()
    const stored = { policy, rules: policy?.rules ?? info.rules, presets: policy?.presets ?? blank() }
    return { stored, observed: observation(stored, info) }
  }
  async function observe(stored: MaskSnapshot) {
    await verify()
    const info = summary(await call(rulesPath))
    await verify()
    return observation(stored, info)
  }
  async function preview(input: { text: string; has_media?: boolean; version?: 2; entries?: MaskRule[]; presets_v2?: Presets },
    signal: AbortSignal) {
    if (new TextEncoder().encode(input.text).length > 4096) throw new MaskFailure("invalid")
    await verify(signal)
    const result = await call(rulesPath + "/preview", "POST", input, signal)
    await verify(signal)
    return result
  }
  async function save(before: MaskSnapshot, draft: MaskDraft) {
    await verify()
    const checked = await call(rulesPath + "/validate", "POST", draft.rules)
    if (!object(checked) || checked.valid !== true) throw new MaskFailure("invalid")
    const { stored: fresh } = await load()
    if (fresh.policy?.revision !== before.policy?.revision || !sameDraft(before, fresh))
      throw new MaskFailure("changed")
    // A write may have reached Bamboo even if the receipt is lost. Never
    // reissue it in response to a read failure or downgrade a v2 policy.
    try {
      if (!fresh.policy) {
        const reply = await call(rulesPath, "POST", draft.rules)
        if (!sameRules(readRules(reply), draft.rules)) throw new MaskFailure("uncertain")
        const confirmed = await load()
        if (confirmed.stored.policy || !sameDraft(confirmed.stored, draft)) throw new MaskFailure("uncertain")
        return confirmed
      }
      const payload = policyPayload(fresh.policy, draft.rules, draft.presets)
      const policy = readPolicy(await call(sectionPath, "PUT", payload))
      if (policy.revision <= fresh.policy.revision || policy.legacy || !sameDraft(policy, draft))
        throw new MaskFailure("uncertain")
      await verify()
      const stored = { policy, rules: policy.rules, presets: policy.presets }
      // A verified policy receipt and a published provider revision are separate facts.
      const observed = await observe(stored).catch(error => {
        if (error instanceof MaskFailure && error.reason === "denied") throw error
        return unknownObservation()
      })
      return { stored, observed }
    } catch (error) {
      if (error instanceof MaskFailure && (error.reason === "denied" || error.reason === "changed")) throw error
      throw new MaskFailure("uncertain")
    }
  }
  return { current, load, observe, preview, save }
}
