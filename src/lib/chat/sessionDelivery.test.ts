import { expect, it } from "vitest"
import { sessionDeliveryFromHistory } from "./sessionDelivery"

it("uses the authenticated sender and message body for a peer delivery", () => {
  const session_message = {
    id: "peer-delivery",
    kind: "peer_message",
    source: { type: "session", session_id: "implementer-session" },
    body: { type: "content", text: "Ready for review.",
      parts: [{ type: "text", text: "Check the final page." }] },
  }
  expect(sessionDeliveryFromHistory("peer-delivery", { session_message })).toEqual({
    kind: "session", sessionId: "implementer-session", displayText: "Ready for review.\nCheck the final page.",
  })
  expect(sessionDeliveryFromHistory("different-message", { session_message })).toBeUndefined()
})

it("presents the persisted discussion post and its group instead of the runtime instruction", () => {
  const session_message = {
    id: "discussion-delivery",
    kind: "runtime_instruction",
    source: { type: "runtime", subsystem: "discussion" },
    body: {
      type: "runtime_instruction",
      instruction: "discussion_mention_v1",
      data: { group_id: "pagination", sequence: 2 },
      content: { text: "You were mentioned in your discussion.\n" + JSON.stringify({
        group_id: "pagination", group_title: "Pagination review", sequence: 2,
        author: { name: "Implementation Agent" }, author_kind: "agent", text: "Review the duplicate cursor.",
      }) },
    },
  }
  expect(sessionDeliveryFromHistory("discussion-delivery", { session_message })).toEqual({
    kind: "discussion", groupTitle: "Pagination review", agentName: "Implementation Agent",
    displayText: "Review the duplicate cursor.",
  })
  session_message.body.data.sequence = 3
  expect(sessionDeliveryFromHistory("discussion-delivery", { session_message })).toEqual({ kind: "discussion" })
})

it("keeps actual chat input in the human message layout even when it carries a root prompt", () => {
  const user = { id: "human-input", kind: "user_input", source: { type: "user" } }
  expect(sessionDeliveryFromHistory(user.id, { session_message: user })).toBeUndefined()
  expect(sessionDeliveryFromHistory(user.id, { session_message: {
    id: user.id, kind: "runtime_instruction", source: { type: "runtime", subsystem: "chat" },
    body: { type: "runtime_instruction", instruction: "root_chat_turn_v1" },
  } })).toBeUndefined()
})

it("attributes proactive participation and an owner post to their discussion", () => {
  const original = {
    id: "auto-delivery",
    kind: "runtime_instruction",
    source: { type: "runtime", subsystem: "discussion" },
  }
  const body = { type: "runtime_instruction", instruction: "discussion_participation_v1" }
  const room = { group_id: "pagination", group_title: "Pagination review" }
  const join = { ...original, body: { ...body, data: { group_id: room.group_id, sequence: null },
    content: { text: "Participation instruction\n" + JSON.stringify(room) } } }
  expect(sessionDeliveryFromHistory(join.id, { session_message: join })).toEqual({
    kind: "discussion", groupTitle: room.group_title, participation: "joined",
  })
  const update = { ...original, body: { ...body, data: { group_id: room.group_id, sequence: 5 },
    content: { text: "Participation instruction\n" + JSON.stringify({ ...room, sequence: 5, text: "Check the pagination." }) } } }
  expect(sessionDeliveryFromHistory(update.id, { session_message: update })).toEqual({
    kind: "discussion", groupTitle: room.group_title, participation: "message", displayText: "Check the pagination.",
  })
})
