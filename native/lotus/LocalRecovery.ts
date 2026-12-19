import { Storage } from "nsh"
import { loopback } from "./LocalChat"

interface Saved<T> {
  origin: string
  resource: string
  actor: string
  value: T
  at: number
}
export type RecoveryScope = Omit<Saved<never>, "at" | "value">
const queues = new Map<string, Promise<void>>()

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
  async function transact<R>(op: (rows: Saved<T>[], now: number) => R, preserve = false): Promise<R | undefined> {
    const next = (queues.get(key) ?? Promise.resolve())
      .then(async () => {
        const raw = await Storage.getItem(key)
        const now = Date.now()
        let entries: unknown
        try {
          entries = raw && raw.length <= maximumBytes ? JSON.parse(raw) : []
        } catch {
          entries = []
        }
        const rows: Saved<T>[] = Array.isArray(entries)
          ? entries.slice(0, limit).filter((entry) => accepted(entry, now))
          : []
        const result = op(rows, now)
        const encoded = rows.length ? JSON.stringify(rows.slice(0, limit)) : null
        if (raw !== encoded) {
          if (preserve && encoded && new TextEncoder().encode(encoded).length > maximumBytes) return undefined
          if (encoded && encoded.length <= maximumBytes) await Storage.setItem(key, encoded)
          else await Storage.removeItem(key)
        }
        return result
      })
      .catch(async () => {
        if (!preserve) await Storage.removeItem(key).catch(() => {})
        return undefined
      })
    queues.set(
      key,
      next.then(() => {}),
    )
    return next
  }
  return {
    get: (scope: RecoveryScope) => transact((rows) => rows.find((row) => same(scope, row))?.value),
    list: (origin: string) => transact((rows) => rows.filter((row) => row.origin === origin)),
    // An explicit save must fit in full without evicting another room or origin.
    retain(changes: { scope: RecoveryScope; value?: T }[]) {
      return transact((rows, now) => {
        const next = rows.filter((row) => !changes.some(({ scope }) => same(scope, row)))
        for (const { scope, value } of changes) {
          if (value === undefined) continue
          const entry = { ...scope, value, at: now }
          if (!accepted(entry, now)) return "invalid" as const
          next.unshift(entry)
        }
        if (next.length > limit) return "full" as const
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
    async remove(origin: string, resource?: string) {
      await transact((rows) => {
        for (let i = rows.length - 1; i >= 0; i--)
          if (rows[i].origin === origin && (!resource || rows[i].resource === resource)) rows.splice(i, 1)
      })
    },
  }
}

export const drafts = localRecords(
  "lotus.composer.recovery.v1",
  4,
  8 * 60 * 60 * 1000,
  (value): value is string => typeof value === "string" && value.length > 0 && value.length <= 8192,
)
