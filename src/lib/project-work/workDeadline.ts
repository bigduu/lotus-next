import type { WorkState } from "../../services/tickets/types"

/** A known offset is required. In RFC3339, -00:00 means the offset is unknown. */
export function deadlineInstant(value: string | null | undefined): bigint | null {
  if (typeof value !== "string" || value.length > 64) return null
  const match = /^(\d{4})-(\d{2})-(\d{2})[Tt](\d{2}):(\d{2}):(\d{2})(?:\.(\d+))?([Zz]|[+-]\d{2}:\d{2})$/.exec(value)
  if (!match || match[8] === "-00:00") return null
  const [, yearText, monthText, dayText, hourText, minuteText, secondText, fraction, offset] = match
  const [year, month, day, hour, minute, second] = [yearText, monthText, dayText, hourText, minuteText, secondText].map(Number)
  const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0)
  const days = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31]
  if (month < 1 || month > 12 || day < 1 || day > days[month - 1]
    || hour > 23 || minute > 59 || second > 60
    || (offset.toUpperCase() !== "Z" && (Number(offset.slice(1, 3)) > 23 || Number(offset.slice(4, 6)) > 59))) return null
  const leapSecond = second === 60
  const baseSecond = leapSecond ? "59" : secondText
  const instant = Date.parse(`${yearText}-${monthText}-${dayText}T${hourText}:${minuteText}:${baseSecond}${offset.toUpperCase()}`)
  if (!Number.isFinite(instant)) return null
  // Chrono truncates to nanoseconds and orders a leap second before the next UTC second.
  const nanoseconds = BigInt((fraction ?? "").slice(0, 9).padEnd(9, "0"))
  return BigInt(instant) * 2_000_000n + (leapSecond ? 1_000_000_000n : 0n) + nanoseconds
}
export type DeadlineStatus = "unknown" | "unset" | "invalid" | "as_of_unknown" | "overdue" | "within_deadline" | "terminal"
export function workDeadlineStatus(value: string | null | undefined, asOf: string | null, state: WorkState): DeadlineStatus {
  if (value === undefined) return "unknown"
  if (value === null) return "unset"
  const instant = deadlineInstant(value)
  if (instant === null) return "invalid"
  if (state === "accepted" || state === "cancelled") return "terminal"
  const reference = deadlineInstant(asOf)
  if (reference === null) return "as_of_unknown"
  return instant < reference ? "overdue" : "within_deadline"
}
