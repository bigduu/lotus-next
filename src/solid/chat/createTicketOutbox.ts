import { createEffect, createMemo, createSignal, type Accessor } from "solid-js"
import type { ChatRequest } from "@services/chat/AgentService"
import type { createTicketIngressOperations } from "@services/tickets/ingress"
import { appStore } from "@shared/store/appStore/state"
import type { InputState } from "@shared/store/appStore/slices/inputStateSlice"
import type { Message, UserMessage } from "@shared/types/chatMessages"
import { createDraftUnloadGuard } from "./createComposerDraftRecovery"

type Send = ReturnType<typeof createTicketIngressOperations>["send"]
export type TicketOutboxScope = {
  owner: Accessor<string | undefined>
  messages: Accessor<readonly Message[]>
  draft: Accessor<InputState | undefined>
}
export type TicketOutgoingMessage = {
  message: UserMessage
  state: "sending" | "saved" | "unconfirmed" | "rejected"
}
type Outgoing = TicketOutgoingMessage & {
  owner: string
  request: ChatRequest
  seen?: boolean
  restored?: InputState
}

function matches(current: InputState | undefined, expected: InputState) {
  return current?.contentRevision === expected.contentRevision && current.attachments === expected.attachments &&
    current.referenceText === expected.referenceText
}

// Keep payloads in this shell only. The transport owns durable, content-free
// receipts and admission. Never inject a provisional message into chat history.
export function createTicketOutbox(send: Send, scope: TicketOutboxScope | undefined, clearError: () => void) {
  const [rows, setRows] = createSignal<Outgoing[]>([])
  const protect = createDraftUnloadGuard()
  // Unseen sessions and rows already in history can still need an exact retry.
  // A rejected row can still hold the only copy of an image that could not be restored.
  createEffect(rows, entries => protect(entries.some(row => row.state === "sending" || row.state === "unconfirmed" ||
    (row.state === "rejected" && !!row.request.images?.length))))
  const activeOwner = createMemo(() => scope?.owner())
  const current = createMemo(() => rows().filter(row => row.owner === activeOwner()))
  const hydrated = createMemo(() => {
    const ids = new Set(current().filter(row => !row.seen).map(row => row.message.id))
    const found = new Set<string>()
    if (ids.size) for (const message of scope?.messages() ?? []) {
      if (message.role === "user" && ids.has(message.id)) found.add(message.id)
    }
    return found
  })
  // Remember a match even if pagination evicts the row before the ACK.
  createEffect(() => ({ owner: activeOwner(), found: hydrated() }), ({ owner, found }) => {
    if (!found.size) return
    setRows(previous => previous.flatMap(row => {
      if (row.owner !== owner || !found.has(row.message.id)) return [row]
      return row.state === "saved" ? [] : [{ ...row, seen: true }]
    }))
  })
  const inEditor = (row: Outgoing) => row.restored && matches(scope?.draft(), row.restored)
  const visible = createMemo<TicketOutgoingMessage[]>(() => current().filter(row => !row.seen && !hydrated().has(row.message.id) && !inEditor(row)))
  const recovery = createMemo(() => current().find(row =>
    (row.state === "unconfirmed" || row.state === "rejected") && !inEditor(row)))

  const dispatch = async (request: ChatRequest, canSend: () => boolean, options: {
    draft?: InputState
    retry?: Outgoing
    onRestore?: (revision: number) => void
  }) => {
    const { draft, retry } = options
    const id = request.session_id
    const owner = scope?.owner()
    if (!owner || !id || (retry && owner !== retry.owner)) return { kind: "blocked" } as const
    let postingId: string | undefined
    let released: InputState | undefined
    const result = await send(request, () => scope?.owner() === owner && canSend() &&
      (!draft || matches(appStore.getState().getInputState(id), draft)), {
      retryId: retry?.state === "unconfirmed" ? retry.message.id : undefined,
      onPosting(messageId, restored) {
        // Cover the handoff synchronously, before clearing the editor.
        protect(true)
        postingId = messageId
        const message: UserMessage = {
          id: messageId, role: "user", content: restored.message, createdAt: "",
          images: retry?.message.images ?? draft?.attachments,
          threadId: restored.thread_id, inReplyTo: restored.in_reply_to, correlationId: restored.correlation_id ?? messageId,
        }
        setRows(previous => [...previous.filter(row => row.owner !== owner ||
          (row.message.id !== retry?.message.id && row.message.id !== messageId)), {
          owner, message, request: restored, state: "sending", seen: retry?.message.id === messageId && retry.seen,
        }])
        if (draft) released = appStore.getState().takeSubmittedDraft(id, draft)
      },
    })
    if (!postingId) return result
    const state = result.kind === "accepted" ? "saved" : result.rejected ? "rejected" : "unconfirmed"
    // Only return a failed draft to the untouched editor of the original chat.
    // If a newer writer won, offer an exact retry without touching their draft.
    let restored: InputState | undefined
    if (state !== "saved" && released && draft && scope?.owner() === owner &&
      !hydrated().has(postingId) && !current().some(row => row.message.id === postingId && row.seen) &&
      appStore.getState().fillEmptyDraft(id, released, draft)) {
      const current = appStore.getState().getInputState(id)
      if (current.content === draft.content && current.attachments === draft.attachments) {
        restored = current
        options.onRestore?.(current.contentRevision)
      }
    }
    setRows(previous => previous.flatMap(row => {
      if (row.owner !== owner || row.message.id !== postingId) return [row]
      if ((row.seen && state === "saved") || (restored && state === "rejected")) return []
      return [{ ...row, state, restored }]
    }))
    return result
  }
  return {
    visible, recovery,
    submit: (request: ChatRequest, draft: InputState, canSend: () => boolean, onRestore?: (revision: number) => void) =>
      dispatch(request, () => !recovery() && canSend(), {
        draft, onRestore, retry: current().find(row => row.state === "unconfirmed"),
      }),
    retry: (canSend: () => boolean) => {
      const row = recovery()
      if (row) return dispatch(row.request, canSend, { retry: row })
    },
    dismissRejected: () => {
      const row = recovery()
      if (row?.state !== "rejected") return
      setRows(previous => previous.filter(item => item !== row))
      clearError()
    },
  }
}
