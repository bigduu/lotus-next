import { Storage } from "nsh"
import { loopback } from "./LocalChat"

export interface Saved<T> {
  origin: string
  resource: string
  actor: string
  value: T
  at: number
}
export type RecoveryScope = Omit<Saved<never>, "at" | "value">
const queues = new Map<string, Promise<void>>()

export function forProfile(profile?: string) {
  return (actor: string) => profile
    ? actor === profile || actor.startsWith(profile + ":")
    : /^[a-f\d]{64}$/i.test(actor)
}

// Keep read-modify-write operations ordered across mounted views.
export function localRecords<T>(
  key: string,
  limit: number,
  ttl: number,
  valid: (value: unknown) => value is T,
  maximumBytes = 256 * 1024,
) {
  const same = (a: RecoveryScope, b: RecoveryScope) =>
    a.origin === b.origin && a.resource === b.resource && a.actor === b.actor
  function accepted(entry: Saved<T>, now: number) {
    return (
      !!entry &&
      typeof entry.origin === "string" &&
      entry.origin.length <= 256 &&
      loopback(entry.origin) &&
      typeof entry.resource === "string" &&
      entry.resource.length > 0 &&
      entry.resource.length <= 256 &&
      typeof entry.actor === "string" &&
      entry.actor.length > 0 &&
      entry.actor.length <= 256 &&
      Number.isSafeInteger(entry.at) &&
      entry.at <= now &&
      entry.at > now - ttl &&
      valid(entry.value)
    )
  }
  async function transact<R>(
    op: (rows: Saved<T>[], now: number) => R,
    preserve = false,
    inspect?: (row: Saved<T>) => boolean,
  ): Promise<R | undefined> {
    const next = (queues.get(key) ?? Promise.resolve())
      .then(async () => {
        const raw = await Storage.getItem(key)
        const now = Date.now()
        let entries: unknown
        try {
          if (preserve && raw !== null && (!raw || raw.length > maximumBytes)) return undefined
          entries = raw && raw.length <= maximumBytes ? JSON.parse(raw) : []
        } catch {
          if (preserve) return undefined
          entries = []
        }
        if (preserve && (!Array.isArray(entries) || entries.length > limit)) return undefined
        // Return review shares the writer queue but must never compact, repair or
        // remove unrelated records. Do not interpret an unreadable draft as empty.
        const rows: Saved<T>[] = []
        if (preserve && Array.isArray(entries)) {
          for (const row of entries) {
            if (!row || typeof row.origin !== "string" || typeof row.actor !== "string") return undefined
            if (inspect && !inspect(row)) continue
            if (Number.isSafeInteger(row.at) && row.at <= now - ttl) continue
            if (!accepted(row, now)) return undefined
            rows.push(row)
          }
          if (inspect) return op(rows, now)
        } else if (Array.isArray(entries)) {
          for (const row of entries.slice(0, limit)) if (accepted(row, now)) rows.push(row)
        }
        const result = op(rows, now)
        const encoded = rows.length ? JSON.stringify(rows.slice(0, limit)) : null
        if (raw !== encoded) {
          if (preserve && encoded && new TextEncoder().encode(encoded).length > maximumBytes) return undefined
          if (encoded && encoded.length <= maximumBytes) await Storage.setItem(key, encoded)
          else await Storage.removeItem(key)
        }
        return result
      })
      .catch(() => undefined)
    queues.set(
      key,
      next.then(() => {}),
    )
    return next
  }
  return {
    get: (scope: RecoveryScope) => transact((rows) => rows.find((row) => same(scope, row))?.value, true),
    list: (origin: string) => transact((rows) => rows.filter((row) => row.origin === origin), true),
    inspect: (origin: string, include: (actor: string) => boolean = () => true) =>
      transact((rows) => rows, true, (row) => row.origin === origin && include(row.actor)),
    // An explicit save must fit in full without evicting another room or origin.
    retain(changes: { scope: RecoveryScope; value?: T }[], allow?: (rows: readonly Saved<T>[]) => boolean) {
      return transact((rows, now) => {
        if (allow && !allow(rows)) return "stale" as const
        const next = rows.filter((row) => !changes.some(({ scope }) => same(scope, row)))
        for (const { scope, value } of changes) {
          if (value === undefined) continue
          const { origin, resource, actor } = scope
          const entry = { origin, resource, actor, value, at: now }
          if (!accepted(entry, now)) return "invalid" as const
          next.unshift(entry)
        }
        if (next.length > limit) return "full" as const
        if (new TextEncoder().encode(JSON.stringify(next)).length > maximumBytes) return "full" as const
        rows.splice(0, rows.length, ...next)
        return "saved" as const
      }, true)
    },
    async put(scope: RecoveryScope, value: T | undefined) {
      const at = Date.now()
      await transact((rows, now) => {
        const index = rows.findIndex((row) => same(scope, row))
        if (index >= 0) rows.splice(index, 1)
        if (value !== undefined) {
          const entry = { ...scope, value, at }
          if (accepted(entry, now)) rows.unshift(entry)
        }
      })
    },
    async remove(origin: string, resource?: string, include?: (actor: string) => boolean) {
      await transact((rows) => {
        for (let i = rows.length - 1; i >= 0; i--)
          if (rows[i].origin === origin && (!resource || rows[i].resource === resource) &&
            (!include || include(rows[i].actor))) rows.splice(i, 1)
      }, !!include)
    },
  }
}

export const drafts = localRecords(
  "lotus.composer.recovery.v1",
  4,
  8 * 60 * 60 * 1000,
  (value): value is string => typeof value === "string" && value.length > 0 && value.length <= 8192,
)
