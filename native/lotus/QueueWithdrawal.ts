import { BambooResponseError, readSession, validRevision, type Connection, type SessionSnapshot } from "./BambooSession"
import { checkOwner } from "./settingsCatalog"
import type { Guidance } from "./SessionActions"

export function sameGuidance(a: Guidance, b: Guidance) {
  return a.id === b.id && a.text === b.text && a.mode === b.mode &&
    a.created === b.created && a.revision === b.revision &&
    !a.incomplete && !b.incomplete && JSON.stringify(a.images) === JSON.stringify(b.images)
}

// An optimistic send has no server timestamp. Keep its original single-item
// affordance, but never infer identity for a bulk withdrawal.
export function canClear(item: Guidance) {
  return item.mode === "after_run" && !!item.created && !item.incomplete &&
    !!(item.text.trim() || item.images.length) && item.images.length <= 8 &&
    !item.images.some(src => src.startsWith("data:"))
}

// A running turn can advance the session ETag before a DELETE returns. Keep
// confirmed copies for the same authorized actor, but never issue a new wave
// against a different revision.
export function withdrawalSubject(info?: SessionSnapshot | null) {
  if (!info?.birth || !info.expectedRootMode || !info.permission || !info.mode || !info.created ||
    !Number.isFinite(Date.parse(info.created)) || !info.executionAllowed || info.localText) return
  return JSON.stringify([info.created, info.birth, info.expectedRootMode, info.permission, info.projectId,
    info.workspace, info.mode])
}

export function withdrawalScope(info?: SessionSnapshot | null) {
  const subject = withdrawalSubject(info)
  if (subject && info && validRevision(info.etag)) return JSON.stringify([subject, info.etag])
}

type Batch = {
  target: Connection
  scope: string
  current(): boolean
  receiving(): boolean
  queue(): Promise<Guidance[]>
  cancel(id: string): Promise<unknown>
  confirmed(item: Guidance): void
}

// Match the four-request bound of Web's createGuidanceQueue. A wave always
// rechecks owner, Root and exact server rows. Later arrivals never enter it.
export async function clearGuidance(snapshot: readonly Guidance[], input: Batch) {
  const rows = snapshot.filter(canClear)
  let removed = 0, uncertain = 0, denied = false, changed = false
  for (let offset = 0; offset < rows.length && !denied && input.current(); offset += 4) {
    let latest: Guidance[]
    try {
      if (!await checkOwner(input.target.base) || !input.current()) break
      const [info, queue] = await Promise.all([readSession(input.target), input.queue()])
      if (!input.current()) break
      if (withdrawalScope(info) !== input.scope) {
        changed = true
        break
      }
      latest = queue
    } catch {
      break
    }
    const wave = rows.slice(offset, offset + 4).filter(row => latest.some(other => sameGuidance(row, other)))
    await Promise.all(wave.map(async row => {
      if (!input.current()) return
      try {
        await input.cancel(row.id)
      } catch (error) {
        const code = error instanceof BambooResponseError ? error.status : undefined
        if (code === 401 || code === 403) denied = true
        else if (code !== 409) uncertain++
        return
      }
      if (input.receiving()) {
        input.confirmed(row)
        removed++
      }
    }))
  }
  return { remaining: rows.length - removed, uncertain, changed }
}
