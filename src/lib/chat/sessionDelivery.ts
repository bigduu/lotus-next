import type { SessionDelivery } from "@shared/types/chatMessages"

const record = (value: unknown) => value && typeof value === "object" && !Array.isArray(value)
  ? value as Record<string, unknown> : undefined
const label = (value: unknown) => typeof value === "string" && value.trim() ? value : undefined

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

function discussionDelivery(body: Record<string, unknown>, proactive: boolean): SessionDelivery {
  // Stored discussion mentions put the attributed post on the second line of
  // their provider presentation. Validate its identity against the envelope.
  const data = record(body.data)
  const content = record(body.content)?.text
  if (typeof content === "string" && content.includes("\n") && data) {
    try {
      const post = record(JSON.parse(content.slice(content.indexOf("\n") + 1)))
      if (post && label(data.group_id) && post.group_id === data.group_id) {
        const groupTitle = label(post.group_title)
        if (proactive && data.sequence === null && post.sequence === undefined) {
          return { kind: "discussion", groupTitle, participation: "joined" }
        }
        if (Number.isSafeInteger(data.sequence) && post.sequence === data.sequence && typeof post.text === "string") {
          return {
            kind: "discussion",
            groupTitle,
            agentName: post.author_kind === "agent" ? label(record(post.author)?.name) : undefined,
            displayText: post.text,
            ...(proactive ? { participation: "message" as const } : {}),
          }
        }
      }
    } catch {
      // Retain the original message if a stored presentation cannot be decoded.
    }
  }
  return { kind: "discussion" }
}

/** Only the durable Inbox envelope identifies an incoming delivery. */
export function sessionDeliveryFromHistory(id: string, metadata?: Record<string, unknown>): SessionDelivery | undefined {
  const envelope = record(metadata?.session_message)
  if (envelope?.id !== id) return
  const source = record(envelope.source)
  const body = record(envelope.body)
  if (!body || !source) return

  const sessionId = label(source.session_id)
  if (envelope.kind === "peer_message" && source.type === "session" && sessionId && body.type === "content") {
    const text = label(body.text)
    const parts = Array.isArray(body.parts) ? body.parts : []
    const moreText = parts.flatMap(value => {
      const part = record(value)
      const textPart = label(part?.text)
      return part?.type === "text" && textPart && textPart !== text ? [textPart] : []
    })
    const displayText = typeof body.text === "string" || moreText.length
      ? [text, ...moreText].filter(Boolean).join("\n") : undefined
    return { kind: "session", sessionId, displayText }
  }
  if (envelope.kind === "child_outcome" && body.type === "child_outcome") {
    const childId = label(body.child_session_id)
    if (childId && (source.type === "session" || source.type === "runtime")) {
      return { kind: "child", sessionId: childId }
    }
  }
  if (envelope.kind !== "runtime_instruction" || source.type !== "runtime" || body.type !== "runtime_instruction") return
  if (source.subsystem === "chat" && body.instruction === "root_chat_turn_v1") return
  if (source.subsystem === "discussion") {
    if (body.instruction === "discussion_mention_v1") return discussionDelivery(body, false)
    if (body.instruction === "discussion_participation_v1") return discussionDelivery(body, true)
  }
  return { kind: "runtime" }
}
