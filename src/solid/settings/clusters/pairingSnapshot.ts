import type { PairingMode } from "../../../services/config/workerPairing"

export const modeLabels = {
  plan: "pairing_plan",
  default: "default_844b8cc8",
  acceptEdits: "pairing_accept_edits",
  bypassPermissions: "bypass_approvals_f7b5dd0d",
} as const satisfies Record<PairingMode, string>

export const workerPhases = {
  joining: "pairing_joining",
  confirm: "pairing_confirm",
  connecting: "pairing_connecting",
  connected: "pairing_connected",
  error: "pairing_failed",
} as const

export const workerErrors = {
  invalid_invite: "pairing_invalid",
  connection_failed: "pairing_unreachable",
  not_approved: "pairing_declined",
  model_missing: "pairing_missing_model",
  worker_failed: "pairing_worker_failed",
  disconnected: "pairing_disconnected",
  expired: "pairing_expired",
} as const

export type NearbyHost = { address: string; link: string }

export const validCluster = (name: string) => /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/.test(name)
export const validLabel = (label: string) => !!label.trim() && /^[\p{Alphabetic}\p{N} _-]{1,48}$/u.test(label)
export const validFingerprint = (value: string) => /^[0-9a-f]{16}$/.test(value)
export const validCode = (value: string) => /^[0-9]{6}$/.test(value)

function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value)
}
function identifier(value: unknown): value is string {
  return typeof value === "string" && /^[A-Za-z0-9._-]{1,128}$/.test(value)
}
function key<T extends object>(labels: T, value: unknown): value is keyof T {
  return typeof value === "string" && Object.hasOwn(labels, value)
}
function ip(value: unknown): value is string {
  return typeof value === "string" && /^(?:\d{1,3}\.){3}\d{1,3}$/.test(value)
    && value.split(".").every(part => Number(part) <= 255 && String(Number(part)) === part)
}
function endpoint(link: string) {
  const match = /^bamboo:\/\/join\/([\d.]+):([1-9]\d{0,4})$/.exec(link)
  if (match && ip(match[1]) && Number(match[2]) <= 65535) return match[1] + ":" + match[2]
}

export function invitationAddress(link: string) {
  if (/#[0-9a-f]{64}$/.test(link)) return endpoint(link.slice(0, -65))
}

// The discovery channel is untrusted. Display exactly the endpoint that will
// receive the request and never accept a discovery-provided trust token.
export function readDiscovery(value: unknown) {
  if (!record(value) || !Array.isArray(value.hosts)) return
  const hosts = new Map<string, NearbyHost>()
  for (const entry of value.hosts) {
    if (!record(entry) || typeof entry.link !== "string") continue
    const address = endpoint(entry.link)
    if (address && (entry.address === address || entry.address === address.split(":")[0])) {
      hosts.set(address, { address, link: entry.link })
    }
  }
  return [...hosts.values()]
}

function readMember(value: unknown) {
  if (!record(value)) return
  const { id, label, mode } = value
  if (identifier(id) && typeof label === "string" && validLabel(label) && key(modeLabels, mode)) {
    return { id, label, mode }
  }
}
function readHost(value: unknown) {
  if (!record(value)) return
  const { address, cluster, roles, members } = value
  if (!ip(address) || typeof cluster !== "string" || !validCluster(cluster)
    || !Array.isArray(roles) || !roles.every(identifier) || !Array.isArray(members)) return
  const entries = []
  for (const member of members) {
    const entry = readMember(member)
    if (!entry || !record(member) || typeof member.online !== "boolean") return
    entries.push({ ...entry, online: member.online })
  }
  return { address, cluster, roles, members: entries }
}
function readInvitation(value: unknown, address?: string) {
  if (!record(value) || !address) return
  const { link, fingerprint, expires_at, advertised, pending } = value
  if (typeof link !== "string" || invitationAddress(link)?.split(":")[0] !== address
    || typeof fingerprint !== "string" || !validFingerprint(fingerprint)
    || typeof expires_at !== "string" || !Number.isFinite(Date.parse(expires_at))
    || typeof advertised !== "boolean" || !Array.isArray(pending)) return
  const entries = []
  for (const request of pending) {
    const entry = readMember(request)
    if (!entry) return
    entries.push(entry)
  }
  return { link, fingerprint, expires_at, advertised, pending: entries }
}
function readWorker(value: unknown) {
  if (!record(value)) return
  const { phase, code, cluster, model, mode, error } = value
  if (!key(workerPhases, phase) || !key(modeLabels, mode)) return
  const verification = phase === "confirm" && typeof code === "string" && validCode(code) ? code : undefined
  if (phase === "confirm" && !verification) return
  return {
    phase, mode, code: verification,
    cluster: typeof cluster === "string" && validCluster(cluster) ? cluster : undefined,
    model: typeof model === "string" && model.length <= 256 && !/bamboo:\/\//i.test(model) ? model : undefined,
    error: key(workerErrors, error) ? error : undefined,
  }
}

export function readPairing(value: unknown) {
  if (!record(value)) return
  const { revision, addresses } = value
  if (!identifier(revision) || !Array.isArray(addresses) || !addresses.every(ip)) return
  const host = readHost(value.host)
  const invitation = readInvitation(value.invitation, host?.address)
  const worker = readWorker(value.worker)
  if ((value.host != null && !host) || (value.invitation != null && !invitation) || (value.worker != null && !worker)) return
  return { revision, addresses, host, invitation, worker }
}

export type PairingStatus = NonNullable<ReturnType<typeof readPairing>>
