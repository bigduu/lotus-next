import type { AssistantToolCallMessage, AssistantToolResultMessage, Message } from "@shared/types/chatMessages"

type State = "pending" | "running" | "completed" | "error" | "unknown"

export type Command = {
  id: string
  command: string
  output: string
  state: State
  exitCode?: number
  truncated: boolean
}

export type ToolEvent = {
  id: string
  tool: string
  time: string
  elapsedMs?: number
  state: State
  shell?: Command
}

type Pair = {
  start: AssistantToolCallMessage
  call: AssistantToolCallMessage["toolCalls"][number]
  result?: AssistantToolResultMessage
}

const maxEvents = 128
const maxOutput = 64 * 1024
const maxPayload = 256 * 1024

/** Each mounted tool activity is an independent ID namespace. A later duplicate
 * invalidates the whole pair, even when only a subset of rows will be shown. */
function pairs(source: Message[]) {
  const byId = new Map<string, Pair | null>()
  for (const message of source) {
    if (message.role !== "assistant") continue
    if (message.type === "tool_call") {
      for (const call of message.toolCalls) {
        const id = call.toolCallId
        byId.set(id, !id || byId.has(id) ? null : { start: message, call })
      }
    } else if (message.type === "tool_result") {
      const id = message.toolCallId
      const pair = byId.get(id)
      if (!pair || pair.result || message.toolName !== pair.call.toolName ||
        message.result?.tool_name !== pair.call.toolName || message.result.display_preference === "Hidden") {
        byId.set(id, null)
      } else pair.result = message
    }
  }
  return byId
}

function receipt(pair: Pair, running: boolean) {
  // Live history also emits tool_result for partial stdout. Only a finished
  // tool call can supply a Bamboo command receipt.
  const raw = pair.result?.result.result
  if (running || typeof raw !== "string" || raw.length > maxPayload || !raw.trimStart().startsWith("{")) return
  try {
    const data = JSON.parse(raw)
    if (typeof data?.output === "string") return {
      handle: typeof data.session_id === "string" ? data.session_id : undefined,
      commandId: Number.isSafeInteger(data.command_id) ? Number(data.command_id) : undefined,
      status: typeof data.status === "string" ? data.status : undefined,
      output: String(data.output || (typeof data.error === "string" ? data.error : "")),
      exitCode: Number.isSafeInteger(data.exit_code) ? Number(data.exit_code) : undefined,
      truncated: !!(data.output_omitted_bytes || data.truncated || data.output_log?.next_offset || data.output_log?.start_offset),
      logHandle: typeof data.output_log?.session_id === "string" ? data.output_log.session_id : undefined,
    }
  } catch {
    // Non-JSON output is plain text.
  }
}

type Receipt = ReturnType<typeof receipt>

function readCommand(pair: Pair, id: string, budget: number, running: boolean, data: Receipt, prior?: Command): Command | undefined {
  const { call, result } = pair
  const command = prior?.command ?? (call.toolName === "exec_command" ? call.parameters?.cmd
    : /^bash$/i.test(call.toolName) ? call.parameters?.command : undefined)
  if (typeof command !== "string" || !command.trim()) return
  const output = data?.output ?? (result ? result.result.result : call.streamingOutput ?? "")
  if (typeof output !== "string") return
  let state: State = running ? "running" : result ? "unknown" : "pending"
  const exitCode = data?.exitCode
  if (result?.isError || (exitCode !== undefined && exitCode !== 0) || data?.status === "failed" || data?.status === "error") state = "error"
  else if (data?.status === "running") state = "running"
  else if (exitCode === 0 && (data?.status === "completed" || data?.status === undefined)) state = "completed"
  const prefix = prior?.output ?? ""
  const limit = Math.min(maxOutput - prefix.length, budget)
  return { id, state, exitCode, command: command.slice(0, 4096), output: prefix + output.slice(0, limit),
    truncated: !!(prior?.truncated || data?.truncated || result?.isCompressed || command.length > 4096 || output.length > limit) }
}

// Only join passive readouts with a unique handle and matching command identity
// within this one answer. Offset reads may repeat old bytes and are never appended.
function continuation(pair: Pair, data: Receipt, active: Map<string, { slot: number; commandId: number } | null>) {
  if (pair.call.toolName !== "write_stdin") return
  const args = pair.call.parameters
  const handle = args?.session_id
  if (typeof handle !== "string" || args?.output_offset != null) return
  const match = active.get(handle)
  if (!match) return
  if (!data || data.commandId !== match.commandId || args.chars || args.eof ||
      (args.command_id != null && args.command_id !== match.commandId) ||
      (data.logHandle && data.logHandle !== handle) || (data.handle && data.handle !== handle)) {
    active.set(handle, null)
    return
  }
  if (data.status !== "running") active.set(handle, null)
  return match.slot
}

export function turnActivity(sources: Message[][], runningCallIds?: readonly (ReadonlySet<string> | undefined)[]) {
  const events: ToolEvent[] = []
  const commands: Command[] = []
  const active = new Map<string, { slot: number; commandId: number } | null>()
  let budget = 512 * 1024
  for (const [index, source] of sources.entries()) {
    for (const pair of pairs(source).values()) {
      if (!pair) continue
      if (events.length === maxEvents) return { events, commands, limited: true }
      const { start, call, result } = pair
      const id = index + "/" + call.toolCallId
      const running = !!runningCallIds?.[index]?.has(call.toolCallId)
      const data = call.toolName === "exec_command" || call.toolName === "write_stdin" || /^bash$/i.test(call.toolName)
        ? receipt(pair, running) : undefined
      const slot = continuation(pair, data, active)
      const prior = slot === undefined ? undefined : commands[slot]
      const shell = readCommand(pair, prior?.id ?? id, budget, running, data, prior)
      if (shell) {
        if (slot !== undefined) commands[slot] = shell
        else {
          if (call.toolName === "exec_command" && shell.state === "running" && data?.handle && data.commandId !== undefined) {
            active.set(data.handle, active.has(data.handle) ? null : { slot: commands.length, commandId: data.commandId })
          }
          commands.push(shell)
        }
        budget -= shell.output.length - (prior?.output.length ?? 0)
      }
      const elapsed = start.toolCalls.length === 1 ? start.metadata?.elapsed_ms : undefined
      events.push({ id, shell, tool: call.toolName.slice(0, 120), time: start.createdAt,
        elapsedMs: Number.isFinite(elapsed) && elapsed! >= 0 ? elapsed : undefined,
        state: shell?.state ?? (running ? "running" : result ? result.isError ? "error" : "completed" : "pending") })
    }
  }
  return { events, commands, limited: false }
}

export const turnCommands = (sources: Message[][]) => turnActivity(sources).commands
