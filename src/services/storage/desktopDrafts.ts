import Dexie from "dexie"
import type { Attachment } from "@shared/store/appStore/slices/inputStateSlice"
import type { FirstImageRequest } from "@services/chat/firstImageReceipt"

export type DesktopDraft = {
  scope: string
  key: string
  revision: string
  content: string
  attachments: Attachment[]
  updatedAt: number
  // No request body is required to keep an ambiguous delivery out of a new chat.
  unconfirmed?: true
  attempt?: FirstImageRequest & { revision: string; startedAt: number }
}

export const draftLifetime = 24 * 60 * 60 * 1000
const maxDrafts = 4
const maxLength = 32 * 1024 * 1024
const database = new Dexie("lotus-next.desktop-drafts")
database.version(1).stores({ drafts: "scope, updatedAt" })
const drafts = database.table<DesktopDraft, string>("drafts")
const admittedKey = "lotus-next.desktop-drafts.admitted"

export function validDesktopDraft(row: DesktopDraft, now: number) {
  if (!row || typeof row.scope !== "string" || typeof row.key !== "string" || typeof row.revision !== "string"
    || typeof row.content !== "string" || !(row.updatedAt <= now && row.updatedAt > now - draftLifetime)
    || !Array.isArray(row.attachments) || row.attachments.length > 128) return false
  let length = row.content.length
  for (const image of row.attachments) {
    if (!image || typeof image.id !== "string" || typeof image.name !== "string" || !Number.isFinite(image.size)
      || typeof image.type !== "string" || !/^image\/[\w.+-]+$/i.test(image.type)
      || typeof image.base64 !== "string" || !image.base64.length) return false
    length += image.base64.length + image.name.length + image.id.length
  }
  const attempt = row.attempt
  if (row.unconfirmed !== undefined && (row.unconfirmed !== true || attempt)) return false
  return length <= maxLength && (!attempt || (
    typeof attempt.id === "string" && /^[a-f\d-]{36}$/i.test(attempt.id) && typeof attempt.revision === "string"
    && typeof attempt.body === "string" && attempt.body.length <= maxLength
    && attempt.startedAt <= now && attempt.startedAt > now - draftLifetime
  ))
}

export function expireAttempt(row: DesktopDraft, now: number) {
  if (!row.attempt || row.attempt.startedAt > now - draftLifetime) return row
  if (row.revision === row.attempt.revision || row.updatedAt <= now - draftLifetime) return
  return { ...row, attempt: undefined }
}

export async function readDesktopDrafts() {
  // The synchronous marker survives an interrupted or failed IndexedDB clear.
  if (localStorage.getItem(admittedKey) !== "1") {
    await drafts.clear()
    localStorage.setItem(admittedKey, "1")
  }
  return database.transaction("rw", drafts, async () => {
    const rows = await drafts.toArray()
    const now = Date.now()
    const current: DesktopDraft[] = []
    for (const row of rows) {
      const retained = expireAttempt(row, now)
      if (!retained || !validDesktopDraft(retained, now)) {
        await drafts.delete(row.scope)
        continue
      }
      if (retained !== row) await drafts.put(retained)
      current.push(retained)
    }
    return current
  })
}

export async function writeDesktopDraft(row: DesktopDraft) {
  await database.transaction("rw", drafts, async () => {
    if (!validDesktopDraft(row, Date.now())) throw new Error("Invalid desktop draft")
    if (await drafts.count() >= maxDrafts && !await drafts.get(row.scope)) throw new Error("Desktop draft limit")
    await drafts.put(row)
  })
}

export const removeDesktopDraft = (scope: string): Promise<void> => drafts.delete(scope)
export async function clearDesktopDrafts() {
  try { localStorage.removeItem(admittedKey) }
  finally { await drafts.clear() }
}
