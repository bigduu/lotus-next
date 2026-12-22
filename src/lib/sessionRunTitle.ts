// Bamboo's session_factory appends chrono::Utc::now().to_rfc3339() in parentheses.
// Match only the terminal UTC stamp. A renamed title need not have one.
const stamp = / \((\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.(?:\d{3}){1,3})?\+00:00)\)$/

function formats(locale: string) {
  const clock = { hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" } as const
  return {
    locale,
    clock: new Intl.DateTimeFormat(locale, clock),
    full: new Intl.DateTimeFormat(locale, { ...clock, year: "numeric", month: "short", day: "numeric", timeZoneName: "short" }),
  }
}

// Share the two formatters across repeated runs without maintaining a timer per row.
let current: ReturnType<typeof formats> | undefined

export function sessionRunTitle(title: string, locale: string, lastActivityAt?: string) {
  const match = stamp.exec(title)
  if (!match) {
    // Shared schedule sessions carry a stable name without a run suffix.
    if (!lastActivityAt || !title.trim()) return
    const activity = new Date(lastActivityAt)
    if (!Number.isFinite(activity.getTime())) return
    return formatRun(title, lastActivityAt, activity, locale)
  }
  const name = title.slice(0, match.index)
  if (!name.trim()) return
  // Parse whole seconds portably and reject rollover dates such as Feb 30.
  const seconds = match[1]!.slice(0, 19)
  const instant = new Date(`${seconds}Z`)
  if (!Number.isFinite(instant.getTime()) || instant.toISOString().slice(0, 19) !== seconds) return
  return formatRun(name, match[1]!, instant, locale)
}

function formatRun(name: string, datetime: string, instant: Date, locale: string) {
  if (current?.locale !== locale) current = formats(locale)
  const full = current.full.format(instant)
  return { name, datetime, clock: current.clock.format(instant), full, label: `${name} · ${full}` }
}
