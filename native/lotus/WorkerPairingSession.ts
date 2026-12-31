import { cleanup, Clipboard, computed, effect, lifecycle, signal, untracked } from "nsh"
import type { PairingCommand } from "../../src/services/config/workerPairing"
import {
  readDiscovery, readPairing, type NearbyHost, type PairingStatus,
} from "../../src/solid/settings/clusters/pairingSnapshot"
import { BambooResponseError, request } from "./BambooSession"
import { loopback } from "./LocalChat"
import { checkOwner } from "./settingsCatalog"
import type { LabelKey } from "./preferences"

export type WorkerProps = {
  base: string; owner: boolean; disabled: boolean; service?: object; reload?: number; writing?: (busy: boolean) => void
}
type Action = PairingCommand | "copy" | "discover"
const valid = (s: PairingStatus) => !!s.invitation && Date.parse(s.invitation.expires_at) > Date.now()
function sameInvitation(before: PairingStatus | undefined, after: PairingStatus) {
  const a = before?.invitation, b = after.invitation
  return a?.link === b?.link && a?.fingerprint === b?.fingerprint && a?.expires_at === b?.expires_at &&
    a?.advertised === b?.advertised
}
function snapshot(input: unknown) {
  const status = readPairing(input)
  const unique = (items: { id: string }[]) => new Set(items.map(x => x.id)).size === items.length
  if (status && unique(status.host?.members ?? []) && unique(status.invitation?.pending ?? [])) return status
}

function sameTarget(action: Action, old: PairingStatus, latest: PairingStatus) {
  if (old.revision !== latest.revision) return false
  if (action === "discover") return !latest.worker
  if (action === "copy") return valid(latest) && sameInvitation(old, latest)
  if (action.action === "join") return !latest.worker
  if (!sameHost(old.host, latest.host) || !sameMembers(old.host?.members ?? [], latest.host?.members ?? [])) return false
  switch (action.action) {
    case "invite": return !latest.invitation && latest.addresses.includes(action.address)
    case "cancel": return !!latest.invitation && sameInvitation(old, latest)
    case "approve": return valid(latest) && sameInvitation(old, latest) &&
      !!latest.invitation?.pending.some(m => m.id === action.id && old.invitation?.pending.some(
        prev => prev.id === m.id && prev.mode === m.mode && prev.label === m.label))
    case "revoke": return !!latest.host?.members.some(m => m.id === action.id)
    case "leave": return !!latest.worker
    case "stop": return !!latest.host
  }
}

type Host = NonNullable<PairingStatus["host"]>
type Member = Pick<Host["members"][number], "id" | "label" | "mode">
function sameHost(a?: Host, b?: Host) {
  return a?.address === b?.address && a?.cluster === b?.cluster
}
function sameMembers(expected: Member[], actual: Member[]) {
  if (expected.length !== actual.length) return false
  const members = new Map(actual.map(row => [row.id, row]))
  return expected.every(row => {
    const member = members.get(row.id)
    return member?.label === row.label && member.mode === row.mode
  })
}

// A confirmed Admission keeps its request ID. Online presence, pending requests
// and connection phases may change during the operation, membership may not.
function changedAsExpected(before: PairingStatus, next: PairingStatus, action: PairingCommand) {
  if (before.revision === next.revision) return false
  const previous = before.host?.members ?? [], members = next.host?.members ?? []
  const unchanged = sameHost(before.host, next.host)
  switch (action.action) {
    case "invite": return valid(next) && next.host?.address === action.address &&
      next.host.cluster === action.cluster && next.invitation?.advertised === action.advertise &&
      sameMembers(previous, members)
    case "join": return next.worker?.mode === action.mode
    case "stop": return !next.host
    case "leave": return !next.worker
    case "cancel": return unchanged && !next.invitation && sameMembers(previous, members)
    case "revoke": return unchanged && sameMembers(previous.filter(m => m.id !== action.id), members)
    case "approve": {
      const row = before.invitation?.pending.find(m => m.id === action.id)
      return unchanged && !next.invitation && !!row && !previous.some(m => m.id === action.id) &&
        sameMembers([...previous, row], members)
    }
  }
}

export function workerPairing(p: WorkerProps) {
  const binding = computed(() => ({ owner: p.owner, base: p.base, service: p.service }))
  const available = signal(false), opened = signal(false), busy = signal(false), stale = signal(true)
  const state = signal<PairingStatus | undefined>(undefined), error = signal<LabelKey | undefined>(undefined)
  const copied = signal(false), expired = signal(false), invitationNumber = signal(0)
  let reading: AbortController | undefined, timer: ReturnType<typeof setTimeout> | undefined
  let expiry: ReturnType<typeof setTimeout> | undefined
  const blocked = () => p.disabled || busy() || stale() || lifecycle() === "background"
  function stop() {
    reading?.abort()
    clearTimeout(timer)
    if (busy()) {
      busy.set(false)
      p.writing?.(false)
    }
  }
  function close() {
    stop()
    clearTimeout(expiry)
    opened.set(false)
    state.set(undefined)
    stale.set(true)
    error.set(undefined)
    copied.set(false)
    expired.set(false)
  }
  function receive(s: PairingStatus) {
    available.set(true)
    if (!opened()) return // Capability probe does not keep invitation links.
    if (!sameInvitation(state(), s)) {
      copied.set(false)
      // Keep private links out of native view IDs, including keyed rows.
      invitationNumber.update(n => n + 1)
    }
    state.set(s)
    stale.set(false)
    clearTimeout(expiry)
    expired.set(!!s.invitation && !valid(s))
    if (valid(s)) expiry = setTimeout(() => expired.set(true),
      Math.min(0x7fff_ffff, Date.parse(s.invitation!.expires_at) - Date.now()))
    const pending = s.invitation || (s.worker && ["joining", "confirm", "connecting"].includes(s.worker.phase))
    if (pending || s.host || s.worker) timer = setTimeout(() => void refresh(), pending ? 2000 : 5000)
  }

  // GETs can replace one another. Every decision has a single in-flight
  // request and an owner + current revision check immediately before dispatch.
  async function run(action?: Action, revision = state()?.revision) {
    if (busy() || !p.owner || !loopback(p.base) || lifecycle() === "background") return
    if (action && (!opened() || blocked() || !revision || revision !== state()?.revision)) return
    stop()
    const visit = binding(), origin = visit.base, controller = new AbortController()
    reading = controller
    const current = () => !controller.signal.aborted && binding() === visit
    const url = origin + "/api/v1/bamboo/settings/pairing"
    const hide = () => { close(); available.set(false) }
    const read = async (path = "", body?: unknown) => {
      const result = await request(url + path, {
        method: body ? "POST" : "GET",
        headers: { "Cache-Control": "no-store", ...(body ? { "Content-Type": "application/json" } : {}) },
        body: body ? JSON.stringify(body) : undefined,
        signal: AbortSignal.any([controller.signal, AbortSignal.timeout(15000)]),
      })
      return result.json()
    }
    if (action) {
      busy.set(true)
      p.writing?.(true)
      error.set(undefined)
    }
    // Do not display a late decision from an owner session that has since
    // been revoked, including a successful POST on the same loopback port.
    let serviceVersion: string | undefined
    const authorized = async () => {
      if (!current()) return false
      let version = ""
      const owner = await checkOwner(origin, undefined, value => { version = value })
      if (!current()) return false
      // Development builds also use 0.0.0. Require the actual server snapshot.
      serviceVersion ??= version
      if (owner && serviceVersion === version && !/^v?2026\.12\.41(?:$|[-+])/.test(version)) return true
      hide()
      return false
    }
    let uncertain = false
    try {
      if (!(await authorized()) || !current()) return
      const latest = snapshot(await read())
      if (!current()) return
      if (!latest) return hide()
      // A delayed GET can outlive the owner who requested it. Recheck before
      // exposing a code, copying an invitation or using this revision to act.
      if (!(await authorized()) || !current()) return
      if (!action) {
        if (error() === "pairing_load_failed") error.set(undefined)
        receive(latest)
        return
      }
      if (!sameTarget(action, state()!, latest)) {
        error.set("pairing_changed")
        receive(latest)
        return
      }
      if (action === "copy") {
        const result = await Clipboard.writeText(latest.invitation!.link)
        if (current()) {
          receive(latest)
          copied.set(result !== "failed" && valid(latest))
          if (!copied()) error.set("answer_data_copy_failed")
        }
        return
      }
      if (action === "discover") {
        const hosts = readDiscovery(await read("/discover", {}))
        if (!(await authorized()) || !current()) return
        receive(latest)
        if (!hosts) error.set("pairing_search_failed")
        return hosts
      }
      const { action: name, ...args } = action
      const next = snapshot(await read("/" + name, { ...args, expected_revision: revision }))
      if (!current()) return
      if (!next || !changedAsExpected(latest, next, action)) throw Error()
      if (!(await authorized()) || !current()) return
      receive(next)
      return true
    } catch (cause) {
      if (!current()) return
      const code = cause instanceof BambooResponseError ? cause.status : undefined
      if (code && [401, 403, 404, 405, 501].includes(code)) return hide()
      stale.set(true)
      uncertain = !!action
      error.set(code === 409 ? "pairing_changed" : action === "discover" ? "pairing_search_failed"
        : action ? "pairing_action_failed" : "pairing_load_failed")
    } finally {
      if (current() && action) {
        busy.set(false)
        p.writing?.(false)
        if (uncertain) void refresh()
      }
    }
  }
  const refresh = (): Promise<unknown> => run()
  function open() {
    if (p.disabled || !available() || opened()) return
    opened.set(true)
    void refresh()
  }
  let previous: ReturnType<typeof binding> | undefined
  effect(() => {
    const visit = binding(), reload = p.reload
    untracked(() => {
      if (visit !== previous) {
        previous = visit
        close()
        available.set(false)
      }
      // A list refresh only probes the entry. The dialog owns its own polling,
      // including any review and unsent form state.
      if (reload !== 0 && !opened() && visit.owner && loopback(visit.base)) void refresh()
    })
  })
  effect(() => {
    const active = lifecycle() !== "background"
    untracked(() => {
      if (!active) {
        stop()
        stale.set(true)
      } else if (!reading || reading.signal.aborted) void refresh()
    })
  })
  cleanup(close)
  return {
    available, opened, open, close, busy, blocked, stale, expired, copied, error, state, refresh, invitationNumber,
    act: async (command: PairingCommand, revision?: string) => await run(command, revision) === true,
    discover: async (): Promise<NearbyHost[] | undefined> => {
      const result = await run("discover")
      if (Array.isArray(result)) return result
    },
    copy: () => void run("copy"),
  }
}

export type WorkerPairing = ReturnType<typeof workerPairing>
