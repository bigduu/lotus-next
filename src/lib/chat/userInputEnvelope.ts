const record = (value: unknown) => value && typeof value === "object" && !Array.isArray(value)
  ? value as Record<string, unknown> : undefined

/** A durable input envelope distinguishes a submission from a generated User row. */
export function hasUserInputEnvelope(id: string, sessionId: string, metadata?: Record<string, unknown>): boolean {
  const envelope = record(metadata?.session_message)
  if (envelope?.id !== id || envelope.target_session_id !== sessionId) return false
  const source = record(envelope.source)
  const body = record(envelope.body)
  return (source?.type === "user" && envelope.kind === "user_input" && body?.type === "content")
    || (source?.type === "runtime" && source.subsystem === "chat" && envelope.kind === "runtime_instruction"
      && body?.type === "runtime_instruction" && body.instruction === "root_chat_turn_v1")
}
