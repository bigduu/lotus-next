import {
  createRecord, editRecord, LEDGER_FEATURE, listPath,
  type Alert, type Edit, type Item, type Snapshot, type Version,
} from "../../../src/lib/ledger/protocol"
import { keyOf, tabOf } from "../../../src/lib/ledger/model"
import { BambooResponseError } from "../BambooSession"
import { safeId } from "../ProjectService"
import { checkOwner } from "../settingsCatalog"
import { sendRequest } from "../Transport"

export class LedgerFailure extends Error {
  constructor(readonly kind: "access" | "conflict" | "invalid" | "unknown") {
    super(kind)
  }
}

function check(value: unknown): asserts value {
  if (!value) throw new LedgerFailure("invalid")
}

const zoned = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.(\d{1,9}))?(?:Z|[+-]\d\d:\d\d)$/i
const timestamp = (value: unknown) =>
  typeof value === "string" && zoned.test(value) && Number.isFinite(Date.parse(value))

// Bamboo uses RFC3339 instants with sub-millisecond precision. Two changes
// within one millisecond can have distinct revisions, while Z and +00:00 agree.
function sameInstant(a: string | undefined, b: string, difference = 0) {
  if (!a || Date.parse(a) !== Date.parse(b) + difference) return false
  const fraction = (s: string) => (zoned.exec(s)?.[1] ?? "").padEnd(9, "0")
  return fraction(a) === fraction(b)
}
const project = (value: unknown) => value == null || (safeId(value) && value !== "*")
const validVersion = (v: Version) => safeId(v?.id) && timestamp(v.updated_at) && project(v.project_key)
const text = (value: unknown) => typeof value === "string"
const optional = (value: unknown) => value == null || text(value)

function validItem(item: Item): boolean {
  const r = item?.record
  if (!validVersion(r) || !text(item.body) || typeof item.synced !== "boolean") return false
  const src = r.source, t = r.time
  return (
    r.scope === (r.project_key ? "project" : "global") &&
    text(r.title) && !!r.title.trim() &&
    ["low", "medium", "high", "critical"].includes(r.priority) &&
    ["open", "in_progress", "blocked", "done", "cancelled", "expired"].includes(r.status) &&
    (src == null || (text(src.created_by) && (src.session_id == null || safeId(src.session_id)) && optional(src.excerpt))) &&
    (r.tags == null || (Array.isArray(r.tags) && r.tags.every(text))) &&
    (t == null || (
      typeof t === "object" && !Array.isArray(t) &&
      (t.due_at == null || timestamp(t.due_at)) &&
      (t.remind_at == null || (Array.isArray(t.remind_at) && t.remind_at.every(timestamp))) &&
      (t.reminder_lead_minutes == null || (Number.isSafeInteger(t.reminder_lead_minutes) && t.reminder_lead_minutes >= 0))
    ))
  )
}

export function readSnapshot(data: Snapshot, summary: boolean): Snapshot {
  check(Number.isSafeInteger(data?.pending) && data.pending >= 0)
  check(Array.isArray(data.alerts) && data.alerts.every((a: Alert) =>
    validVersion(a) && text(a.title) && timestamp(a.at) && (a.due_at == null || timestamp(a.due_at)),
  ))
  check(Array.isArray(data.items) && data.items.every(validItem))
  check(!summary || !data.items.length)
  check(new Set(data.items.map((item) => keyOf(item.record))).size === data.items.length)
  return data
}

function verifyChange(saved: Item, fields: Edit) {
  const r = saved.record, timing = r.time
  const reminders = timing?.remind_at ?? []
  check(fields.status == null || r.status === fields.status)
  check(!fields.confirm || (!r.tags?.includes("suggested") && tabOf(r) === "active"))
  check(fields.title == null || r.title === fields.title)
  check(fields.body == null || saved.body === fields.body)
  check(fields.priority == null || r.priority === fields.priority)
  check(!fields.clear_due_at || !timing?.due_at)
  check(!fields.due_at || sameInstant(timing?.due_at, fields.due_at))
  if (fields.remind_at) {
    check(timing?.reminder_lead_minutes == null && reminders.length === fields.remind_at.length)
    check(fields.remind_at.every((at) => reminders.some((value) => sameInstant(value, at))))
  }
  if (fields.reminder_lead_minutes != null) {
    check(timing?.reminder_lead_minutes === fields.reminder_lead_minutes && timing.due_at)
    check(reminders.length === 1 && sameInstant(reminders[0], timing.due_at, -60000 * fields.reminder_lead_minutes))
  }
  if (fields.snooze_at) {
    const at = fields.snooze_at
    check(timing?.reminder_lead_minutes == null && !reminders.some((stamp) => sameInstant(stamp, at)))
    check(reminders.some((stamp) => Date.parse(stamp) > Date.parse(at)))
  }
}

// Bind every request to a single admitted connection. A late response cannot
// re-enter a different account, including another login on the same origin.
export function ledgerService(base: string, current: () => boolean) {
  async function call(path: string, method = "GET", body?: object) {
    if (!current()) throw new LedgerFailure("access")
    const response = await sendRequest(base + "/api/v1/" + path, {
      method,
      headers: body ? { "Content-Type": "application/json" } : { "Cache-Control": "no-cache" },
      body: body ? JSON.stringify(body) : undefined,
    }, 18000)
    if (!current() || response.status === 401 || response.status === 403) throw new LedgerFailure("access")
    if (response.status === 409 || response.status === 412) throw new LedgerFailure("conflict")
    if (!response.ok) throw new LedgerFailure("unknown")
    const value = await response.json()
    if (!current()) throw new LedgerFailure("access")
    return value
  }
  async function write(original: Version | undefined, fields: Edit, scope = ""): Promise<Item> {
    check(original ? validVersion(original) : !scope || project(scope))
    let offered = false
    try {
      const owner = current() && await checkOwner(base, (caps) => { offered = caps.includes(LEDGER_FEATURE) })
      if (!owner || !offered) throw new LedgerFailure("access")
    } catch (error) {
      if (error instanceof BambooResponseError && [401, 403].includes(error.status))
        throw new LedgerFailure("access")
      throw error
    }
    const { path, body } = original
      ? editRecord(original, fields)
      : { path: "ledger/records", body: createRecord(scope, fields) }
    const value = await call(path, original ? "PATCH" : "POST", body)
    check(value?.success === true && value.result === (original ? "update" : "create") && validItem(value))
    const result: Item = value, r = result.record
    if (original) {
      check(keyOf(r) === keyOf(original) && !sameInstant(r.updated_at, original.updated_at))
    } else check((r.project_key ?? "") === scope && r.status === "open")
    verifyChange(result, fields)
    return result
  }
  return {
    list: async (summary: boolean) => readSnapshot(await call(listPath(summary)), summary),
    write,
  }
}
