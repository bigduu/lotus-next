import { spawn } from "process"

export type Direction = "import" | "return"
export type Profile =
  | { state: "legacy" | "empty" }
  | { state: "imported" | "returned" | "local"; profileId: string }
export type Preview = {
  state: "preview"
  direction: Direction
  token: string
  version: string
  sessions: number
  projects: number
  attachments: number
  sideChats?: number
  excludedSideChats?: number
  excludedSessions: number
  excludedProjects: number
  excludedAttachments: number
  bytes: number
  componentBytes: number
}
const failures = ["busy", "version", "conflict", "pending", "unsupported", "unsafe", "io"] as const
export type HandoffReason = (typeof failures)[number] | "invalid" | "shutdown" | "draftsChanged" | "sideActive"
export class HandoffError extends Error {
  constructor(readonly reason: HandoffReason) {
    super(reason)
  }
}
function requireReply(ok: unknown): asserts ok {
  if (!ok) throw new HandoffError("invalid")
}

type Result = { code: number | null; lines: string[] }
export type Invoke = (args: string[]) => Promise<Result>

// The fixed bundled executable owns both roots and all locks. Never accept a
// user-supplied path, program, environment, profile ID or destination.
const invokeHost: Invoke = (args) =>
  new Promise((resolve, reject) => {
    const quick = args[1] === "status" || args[1] === "check-return"
    const child = spawn("asset:/@bodhi/host", args, {
      lines: true,
      // Never kill a committing process from a UI timeout. It publishes
      // atomically and the next launch re-reads the authoritative receipt.
      ...(quick ? { timeoutMs: 15000 } : args[1].startsWith("inspect") ? { timeoutMs: 300000 } : {}),
    })
    const lines: string[] = []
    child.on("stdout", (line) => {
      if (lines.length || line.length > 2048) reject(new HandoffError("invalid"))
      else lines.push(line)
    })
    child.on("exit", (result) => resolve({ lines, code: result.code ?? null }))
  })

export function serveArgs(value: Profile | undefined) {
  if (!value) throw new HandoffError("invalid")
  if (value.state === "legacy") return ["serve"]
  if (value.state === "empty") return ["serve", "new"]
  if (value.state === "local" || value.state === "imported") return ["serve", value.profileId]
  throw new HandoffError("conflict")
}

// The snapshot and working tree are independent. Public release files
// are staged only once, by the host, for a compatible offline return.
export function requiredBytes(plan: Pick<Preview, "bytes" | "componentBytes">) {
  return 2 * plan.bytes + plan.componentBytes
}

export function partial(plan: Preview) {
  return plan.excludedSessions > 0 || plan.excludedProjects > 0 || plan.excludedAttachments > 0 ||
    (plan.excludedSideChats ?? 0) > 0
}

export function profileProtocol(invoke: Invoke = invokeHost) {
  async function request(args: string[]) {
    const { code, lines } = await invoke(["handoff", ...args])
    // Old hosts reject unknown subcommands with EX_USAGE and no output.
    if (args[0] === "status" && code === 64 && !lines.length) return null
    requireReply(lines.length === 1 && lines[0].length <= 2048)
    let value
    try {
      value = JSON.parse(lines[0])
    } catch {
      throw new HandoffError("invalid")
    }
    requireReply(value && typeof value === "object" && !Array.isArray(value) && value.v === 1)
    if (code !== 0) {
      requireReply((code === 65 || code === 75) && failures.includes(value.error) && Object.keys(value).length === 2)
      throw new HandoffError(value.error)
    }
    requireReply(!("error" in value))
    return value
  }

  async function status(args = ["status"]): Promise<Profile> {
    const value = await request(args)
    if (value === null) return { state: "legacy" }
    if (value.state === "empty" && Object.keys(value).length === 2) return { state: "empty" }
    requireReply(
      Object.keys(value).length === 3 &&
        ["local", "imported", "returned"].includes(value.state) &&
        typeof value.profileId === "string" && /^[0-9a-f]{32}$/.test(value.profileId),
    )
    return { state: value.state, profileId: value.profileId }
  }

  // The live service still owns the database. Only ask the supervisor about
  // active side writers here. Full inspection remains an offline operation.
  async function checkReturn(profileId: string) {
    requireReply(typeof profileId === "string" && /^[0-9a-f]{32}$/.test(profileId))
    try {
      const value = await request(["check-return", profileId])
      requireReply(value.state === "idle" && value.profileId === profileId && Object.keys(value).length === 3)
    } catch (error) {
      if (error instanceof HandoffError && error.reason === "busy") throw new HandoffError("sideActive")
      throw error
    }
  }

  async function inspect(direction: Direction): Promise<Preview> {
    const value = await request([direction === "return" ? "inspect-return" : "inspect"])
    const fields = [
      "sessions", "projects", "attachments", "excludedSessions", "excludedProjects", "excludedAttachments", "bytes", "componentBytes",
    ]
    // A host with no side records omits both counters, as do older hosts.
    // Each session can account for at most one side record, kept or excluded.
    const hasSides = "sideChats" in value || "excludedSideChats" in value
    if (hasSides) fields.push("sideChats", "excludedSideChats")
    requireReply(
      value.state === "preview" && value.direction === direction && Object.keys(value).length === 5 + fields.length &&
        typeof value.token === "string" && /^[0-9a-f]{64}$/.test(value.token) &&
        typeof value.version === "string" && /^\d+\.\d+\.\d+$/.test(value.version) &&
        fields.every((key) => Number.isSafeInteger(value[key]) && value[key] >= 0) &&
        (direction === "return" ? value.componentBytes > 0 : value.componentBytes === 0) &&
        Number.isSafeInteger(requiredBytes(value)),
    )
    if (hasSides) {
      const total = value.sideChats + value.excludedSideChats
      const sessions = value.sessions + value.excludedSessions
      requireReply(
        Number.isSafeInteger(total) && Number.isSafeInteger(sessions) && total > 0 &&
          value.sideChats <= value.sessions && total <= sessions,
      )
    }
    return value
  }

  async function commit(plan: Preview, draftsSaved: boolean, exclusionsAccepted: boolean) {
    requireReply(draftsSaved && (!partial(plan) || exclusionsAccepted))
    requireReply((plan.direction === "import" || plan.direction === "return") && /^[0-9a-f]{64}$/.test(plan.token))
    const result = await status([
      plan.direction, plan.token, "drafts-saved", ...(partial(plan) ? ["accept-partial"] : []),
    ])
    requireReply(result.state === (plan.direction === "import" ? "imported" : "returned"))
    return result
  }

  return { status: () => status(), checkReturn, inspect, commit }
}
export type ProfileProtocol = ReturnType<typeof profileProtocol>
