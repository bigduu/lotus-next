import { apiClient } from "@services/api"
import { compareRfc3339Instants } from "@shared/utils/compareRfc3339Instants"
import { backgroundCommandSummary, type BackgroundCommandSummary } from "@/lib/chat/runtimeNotices"

export type BackgroundCommandRef = {
  sessionId: string
  createdAt: string
  runId: string
  commandId: string
}

const statuses = ["running", "finishing", "completed", "failed", "stopped", "unconfirmed"] as const
export type BackgroundCommandStatus = typeof statuses[number]

export type BackgroundCommandInvocation = {
  summary: BackgroundCommandSummary
  command: string
  script: { path: string | null; content: string; truncated: boolean } | null
}

export type BackgroundCommandSnapshot = {
  status: BackgroundCommandStatus
  observedAt: string
  lastOutputAt: string | null
  finishedAt: string | null
  exitCode: number | null
  output: string
  outputTruncated: boolean
  error: string | null
  invocation: BackgroundCommandInvocation | null
}

const validInstant = (value: unknown): value is string =>
  typeof value === "string" && /^\d{4}-\d{2}-\d{2}T.*(?:Z|[+-]\d{2}:\d{2})$/.test(value) && Number.isFinite(Date.parse(value))
const nullableInstant = (value: unknown): value is string | null => value === null || validInstant(value)
const record = (value: unknown): Record<string, unknown> => value && typeof value === "object" && !Array.isArray(value)
  ? value as Record<string, unknown> : {}
const maxSourceLength = 65536

function readInvocation(value: unknown): BackgroundCommandInvocation | null {
  const invocation = record(value)
  const summary = backgroundCommandSummary(invocation.summary)
  if (!summary || typeof invocation.command !== "string" || !invocation.command.trim()
    || invocation.command.length > maxSourceLength) return null
  const { path, content, truncated } = record(invocation.script)
  const script = (path === null || typeof path === "string" && path.length <= maxSourceLength)
    && typeof content === "string" && content.length <= maxSourceLength && typeof truncated === "boolean"
    ? { path, content, truncated } : null
  return { summary, command: invocation.command, script }
}

export function validBackgroundCommandIdentity(commandId: string | undefined, runId: string | undefined): boolean {
  return !!commandId && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(commandId)
    && !!runId && /^[!-~]{1,128}$/.test(runId)
}

export function readBackgroundCommandSnapshot(value: unknown, expected: BackgroundCommandRef): BackgroundCommandSnapshot {
  const envelope = record(value)
  const body = record(envelope.observation)
  const status = statuses.find((item) => item === body.status)
  if (envelope.schema_version !== 1 || envelope.session_id !== expected.sessionId
    || envelope.run_id !== expected.runId || envelope.command_id !== expected.commandId
    || !validInstant(envelope.session_created_at)
    || compareRfc3339Instants(envelope.session_created_at, expected.createdAt) !== 0
    || !validInstant(envelope.observed_at) || status === undefined
    || !nullableInstant(body.last_output_at) || !nullableInstant(body.finished_at)
    || !(body.exit_code === null || (typeof body.exit_code === "number" && Number.isInteger(body.exit_code)
      && body.exit_code >= -2147483648 && body.exit_code <= 2147483647))
    || typeof body.output !== "string" || body.output.length > 8192 || typeof body.output_truncated !== "boolean"
    || !(body.error === null || (typeof body.error === "string" && body.error.length <= 8192))) {
    throw new Error("Invalid background command observation")
  }
  return {
    status, observedAt: envelope.observed_at, lastOutputAt: body.last_output_at, finishedAt: body.finished_at,
    exitCode: body.exit_code, output: body.output, outputTruncated: body.output_truncated, error: body.error,
    invocation: readInvocation(envelope.invocation),
  }
}

export async function fetchBackgroundCommand(reference: BackgroundCommandRef, signal: AbortSignal): Promise<BackgroundCommandSnapshot> {
  const path = `sessions/${encodeURIComponent(reference.sessionId)}/runs/${encodeURIComponent(reference.runId)}/background-commands/${encodeURIComponent(reference.commandId)}`
  const response = await apiClient.fetchRaw(path, {
    signal, cache: "no-store", headers: { "Bamboo-Session-Created-At": reference.createdAt },
  })
  return readBackgroundCommandSnapshot(await response.json(), reference)
}
