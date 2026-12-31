import {
  actionBody, checked, checkedStatus, followupRoot, type FollowupAction,
  type FollowupSnapshot, type BriefSettings, type Watch,
} from "../../../src/lib/followups/protocol"
import { OwnerCheckUnavailable, ownerFeature } from "../OwnerFeature"
import { sendRequest } from "../Transport"

export const feature = "supervisor.personal_followups.v1"
export class AccessLost extends Error {}
export class ActionRejected extends Error {
  constructor(readonly status: number) { super(String(status)) }
}

function sameSettings(a: BriefSettings | null, b: BriefSettings) {
  return a && (Object.keys(b) as (keyof BriefSettings)[]).every((key) => a[key] === b[key])
}

// A valid snapshot is not by itself a receipt for this particular command.
// Compare the visible postcondition before acknowledging or clearing an edit.
export function confirms(before: FollowupSnapshot, after: FollowupSnapshot, command: FollowupAction): boolean {
  if (before.revision === after.revision) return false
  if (command.action !== "pause_all" && command.action !== "resume_all" && before.paused !== after.paused) return false
  if ((command.action === "start" || command.action === "resume") && !before.settings) {
    const s = after.settings
    if (!s || s.timezone !== command.timezone || s.language !== command.language ||
        s.morning || s.evening || s.quiet_from || s.quiet_until) return false
  }
  const watch = (id: string) => {
    const old = before.watches.find((w) => w.id === id)
    return old && after.watches.find((w) => w.id === id && w.goal === old.goal &&
      w.source.kind === old.source.kind && (w.source.kind !== "ticket" ||
        (old.source.kind === "ticket" && w.source.ticket_id === old.source.ticket_id)))
  }
  switch (command.action) {
    case "start": {
      const source = command.source
      const matches = (item: Watch) => item.source.kind === source.kind &&
        (source.kind !== "ticket" || (item.source.kind === "ticket" && item.source.ticket_id === source.ticket_id))
      return after.watches.some((w) => w.status === "active" && matches(w) && w.goal === command.goal &&
        !before.watches.some((old) => old.id === w.id))
    }
    case "configure": return !!sameSettings(after.settings, command.settings)
    case "pause": return watch(command.id)?.status === "paused"
    case "resume": return watch(command.id)?.status === "active"
    case "remove": return !after.watches.some((item) => item.id === command.id) &&
      !after.reports.some((item) => item.watch_id === command.id)
    case "pause_all": return after.paused
    case "resume_all": return !after.paused
    case "ack": return command.ids.every((id) => after.reports.some((r) => r.id === id && r.read))
    case "signal": {
      // The server deliberately omits the private signal text from snapshots.
      const item = watch(command.id)
      return item?.status === "active" && item.source.kind === "inbox" && !after.paused &&
        !!item.next_check_at && item.reason === null
    }
  }
}

export function followupService(base: string, current: () => boolean, verified: () => boolean) {
  const check = () => { if (!current()) throw new AccessLost() }
  async function call(path: string, signal: AbortSignal, body?: object) {
    check()
    if (body && !await ownerFeature(base, feature)) throw new AccessLost()
    check()
    if (body && (signal.aborted || !verified())) throw new OwnerCheckUnavailable()
    if (signal.aborted) throw new Error("cancelled")
    const result = await sendRequest(base + "/api/v1/" + followupRoot + path, {
      method: body ? "POST" : "GET",
      signal,
      headers: body ? { "Content-Type": "application/json" } : { "Cache-Control": "no-store" },
      body: body && JSON.stringify(body),
    })
    check()
    if (result.status === 401 || (!body && result.status === 403)) throw new AccessLost()
    if (!result.ok) throw new ActionRejected(result.status)
    const data = await result.json()
    check()
    return data
  }
  return {
    status: async (signal: AbortSignal) => checkedStatus(await call("/status", signal)),
    load: async (signal: AbortSignal) => checked(await call("", signal)),
    async apply(command: FollowupAction, source: FollowupSnapshot, signal: AbortSignal) {
      const result = checked(await call("/actions", signal, actionBody(command, source.revision)))
      if (!confirms(source, result, command)) throw new Error("unconfirmed")
      return result
    },
  }
}
