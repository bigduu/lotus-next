import { type Attachment, fileLimit } from "./attachments"
import { validFiles, type ReviewedFile } from "./fileDraft"
import { safeLabel } from "./zipText"
import { localRecords, sameRecoveryScope, type RecoveryScope, type Saved } from "./LocalRecovery"
import type { SessionLifetime } from "./BambooSession"
import { loopback } from "./LocalChat"
import { nativeProfileScope } from "./ProfileIdentity"
import { isBundledEngine } from "./Transport"
import { ORDINARY_EFFORTS } from "./modelEffort"
import type { SendOptions } from "./BambooChat"
import type { Timing } from "./SessionActions"

export type DraftContent = { text: string; images: Attachment[]; files: ReviewedFile[] }
export type FirstTarget = Pick<SendOptions, "model" | "permission" | "inheritPermission" | "effort" | "ultra">
export type Delivery = { id: string; first?: FirstTarget; guidance?: Timing; guidanceTarget?: string }
export type Copy = { revision: string; content: DraftContent; delivery?: Delivery }
export type Retained = Saved<Copy>
export const retentionKey = "lotus.composer.local.v1"
export const lifetime = 24 * 60 * 60 * 1000
const capacity = 3 * 1024 * 1024

// A new conversation has no Actor yet. Only the verified desktop supervisor can
// disambiguate two user profiles served at the same loopback origin.
export function draftScope(
  origin: string, session: string, seen: SessionLifetime | null, project: string, workspace: string,
): RecoveryScope | undefined {
  if (!loopback(origin)) return
  const profile = nativeProfileScope(origin)
  if (profile && !/^[a-f0-9]{32}$/.test(profile)) return
  if (!profile && isBundledEngine(origin)) return
  if (session) {
    const birth = seen?.birth
    if (!birth || !/^[a-f0-9]{64}$/i.test(birth) || session.includes("\0")) return
    return { origin, resource: session, actor: profile ? profile + ":" + birth : birth, created: seen.created }
  }
  if (profile) return { origin, resource: "\0" + JSON.stringify([project, workspace]), actor: profile }
}

// A confirmed draft always has a birth. Missing timestamps on old engines
// match only other undated observations, never a session with a known date.
export function sameDraftLifetime(seen: SessionLifetime | null, next: SessionLifetime | null) {
  return !!seen?.birth && next?.birth === seen.birth && next.created === seen.created
}

export function firstTarget(options: SendOptions): FirstTarget {
  return {
    model: options.model ? { provider: options.model.provider, model: options.model.model } : undefined,
    permission: options.permission,
    inheritPermission: options.inheritPermission,
    effort: options.effort,
    ultra: options.ultra,
  }
}

function validImages(items: Attachment[]) {
  if (!Array.isArray(items) || items.length > 8) return false
  const ids = new Set<string>()
  let total = 0
  for (const item of items) {
    if (!item || !item.id || typeof item.id !== "string" || item.id.length > 256 || ids.has(item.id) ||
      typeof item.name !== "string" || !safeLabel(item.name) || item.name.includes("/") ||
      typeof item.type !== "string" || !/^image\/(png|jpe?g|gif|webp)$/i.test(item.type) ||
      !Number.isSafeInteger(item.size) || item.size <= 0 || item.size > fileLimit ||
      typeof item.base64 !== "string" || item.base64.length !== Math.ceil(item.size / 3) * 4) return false
    ids.add(item.id)
    total += item.size
    if (total > 20 * 1024 * 1024) return false
    const bytes = globalThis.Buffer.from(item.base64, "base64")
    if (bytes.length !== item.size || bytes.toString("base64") !== item.base64) return false
  }
  return true
}

export function validContent(content: DraftContent) {
  return !!content && typeof content.text === "string" && validFiles(content.files) && validImages(content.images)
}

export function hasContent(content: DraftContent) {
  return !!(content.text || content.images.length || content.files.length)
}

// The chooser, output destination, ticket references, tools and other session
// authority are deliberately absent. Restored files require destination review.
export function copyContent(content: DraftContent): DraftContent {
  return {
    text: content.text,
    images: content.images.map(({ id, name, type, size, base64 }) => ({ id, name, type, size, base64 })),
    files: content.files.map(({ name, parts }) => ({ name, parts: parts.map(({ path, text }) => ({ path, text })) })),
  }
}

function validCopy(value: unknown): value is Copy {
  const copy = value as Copy
  if (!copy || typeof copy.revision !== "string" || !validContent(copy.content) || !hasContent(copy.content)) return false
  const delivery = copy.delivery
  if (!delivery) return true
  if (typeof delivery.id !== "string" || !/^[a-f\d-]{36}$/i.test(delivery.id)) return false
  const first = delivery.first
  if (delivery.guidance !== undefined)
    return !first && (delivery.guidance === "after_round" || delivery.guidance === "after_run") && !copy.content.files.length &&
      (delivery.guidanceTarget === undefined || (typeof delivery.guidanceTarget === "string" && /^[a-f0-9]{64}$/.test(delivery.guidanceTarget)))
  if (delivery.guidanceTarget !== undefined) return false
  return !first || (
    typeof first.ultra === "boolean" && ORDINARY_EFFORTS.includes(first.effort) &&
    ["auto", "bypass", "default"].includes(first.permission) &&
    (first.inheritPermission === undefined || typeof first.inheritPermission === "boolean") &&
    (!first.model || (typeof first.model.model === "string" && typeof first.model.provider === "string"))
  )
}

const store = localRecords(retentionKey, 4, lifetime, validCopy, capacity)
export const retainedDrafts = {
  list: store.list,
  change(scope: RecoveryScope, before: Copy | undefined, value: Copy | undefined, current: () => boolean) {
    return store.retain([{ scope, value }], (rows) =>
      current() && rows.find((row) => sameRecoveryScope(row, scope))?.value.revision === before?.revision,
    )
  },
  remove: store.remove,
  removeCopy: (scope: RecoveryScope) => store.retain([{ scope }]),
}
