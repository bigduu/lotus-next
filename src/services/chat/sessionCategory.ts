import { apiClient } from "../api"
import { isApiError } from "../api/errors"
import { sessionPermissionRevision } from "./AgentService"

export type CategoryTarget = { id: string; projectId: string | null; createdAt: string }
export type CategorySnapshot = CategoryTarget & {
  category: string | null
  updatedAt: string
  revision: number
  etag: string
}

export function normalizeCategory(value: string): string | null {
  // Match the Host's Unicode White_Space trim and rejection of controls before trimming.
  if (/[\p{Cc}\p{Cs}]/u.test(value)) return null
  const name = value.replace(/^\p{White_Space}+|\p{White_Space}+$/gu, "")
  return name && [...name].length <= 80 ? name : null
}

export class CategoryConflict extends Error {}

async function snapshot(target: CategoryTarget, response: Response): Promise<CategorySnapshot> {
  const { session } = await response.json()
  const etag = response.headers.get("ETag")
  const revision = sessionPermissionRevision(etag)
  if (!etag || revision === null || !Number.isSafeInteger(Number(revision)) ||
    session?.id !== target.id || session.kind !== "root" || session.project_id !== target.projectId ||
    session.created_at !== target.createdAt || !Number.isFinite(Date.parse(session.updated_at)) ||
    (session.category !== null && (typeof session.category !== "string" || normalizeCategory(session.category) !== session.category))) {
    throw new Error("Unconfirmed session category")
  }
  return { ...target, category: session.category, etag, revision: Number(revision), updatedAt: session.updated_at }
}

export async function readCategory(target: CategoryTarget, signal?: AbortSignal) {
  return snapshot(target, await apiClient.fetchRaw(`sessions/${encodeURIComponent(target.id)}`, { cache: "no-store", signal }))
}

export async function writeCategory(previous: CategorySnapshot, category: string | null) {
  if (category === previous.category || (category !== null && normalizeCategory(category) !== category)
    || sessionPermissionRevision(previous.etag) !== BigInt(previous.revision)) throw new Error("Invalid category change")
  try {
    const next = await snapshot(previous, await apiClient.fetchRaw(`sessions/${encodeURIComponent(previous.id)}`, {
      method: "PATCH", cache: "no-store", headers: { "If-Match": previous.etag }, body: JSON.stringify({ category }),
    }))
    // Bamboo reads detail again after committing. A concurrent writer can win that read.
    if (next.revision !== previous.revision + 1 || next.category !== category) throw new CategoryConflict()
    return next
  } catch (error) {
    if (isApiError(error) && error.status === 412) throw new CategoryConflict()
    throw error
  }
}
