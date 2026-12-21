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

function readCommand(pair: Pair, id: string, budget: number, running: boolean): Command | undefined {
  const { call, result } = pair
  const command = call.toolName === "exec_command" ? call.parameters?.cmd
    : /^bash$/i.test(call.toolName) ? call.parameters?.command : undefined
  if (typeof command !== "string" || !command.trim()) return
  const raw = result ? result.result.result : call.streamingOutput ?? ""
  if (typeof raw !== "string") return
  let output = raw
  let truncated = !!result?.isCompressed || command.length > 4096
  let state: State = running ? "running" : result ? "unknown" : "pending"
  let exitCode: number | undefined
  // Live history uses tool_result to stream partial stdout too. It must
  // never be interpreted as a Bamboo completion envelope.
  if (result && !running && raw.length <= maxPayload && raw.trimStart().startsWith("{")) {
    try {
      const payload = JSON.parse(raw)
      if (typeof payload?.output === "string") {
        output = payload.output || (typeof payload.error === "string" ? payload.error : "")
        if (Number.isSafeInteger(payload.exit_code)) exitCode = payload.exit_code
        truncated ||= !!(payload.output_omitted_bytes || payload.truncated || payload.output_log?.next_offset ||
          payload.output_log?.start_offset)
        if (payload.status === "running") state = "running"
        else if (exitCode === 0 && (payload.status === "completed" || payload.status === undefined)) state = "completed"
        else if (payload.status === "failed" || payload.status === "error") state = "error"
      }
    } catch {
      // Non-JSON and partial output are plain text, never a successful exit.
    }
  }
  if (result?.isError || (exitCode !== undefined && exitCode !== 0)) state = "error"
  const limit = Math.min(maxOutput, budget)
  return { id, state, exitCode, command: command.slice(0, 4096),
    output: output.slice(0, limit), truncated: truncated || output.length > limit }
}

export function turnActivity(sources: Message[][], runningCallIds?: readonly (ReadonlySet<string> | undefined)[]) {
  const events: ToolEvent[] = []
  const commands: Command[] = []
  let budget = 512 * 1024
  for (const [index, source] of sources.entries()) {
    for (const pair of pairs(source).values()) {
      if (!pair) continue
      if (events.length === maxEvents) return { events, commands, limited: true }
      const { start, call, result } = pair
      const id = index + "/" + call.toolCallId
      const running = !!runningCallIds?.[index]?.has(call.toolCallId)
      const shell = readCommand(pair, id, budget, running)
      if (shell) {
        commands.push(shell)
        budget -= shell.output.length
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
