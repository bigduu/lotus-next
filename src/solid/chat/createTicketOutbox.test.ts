import { createRoot, createSignal, flush } from "solid-js"
import { afterEach, beforeEach, expect, it, onTestFinished, vi } from "vitest"
import { apiClient, ApiError } from "@services/api"
import type { ChatRequest, ChatResponse } from "@services/chat/AgentService"
import { appStore } from "@shared/store/appStore/state"
import type { Message } from "@shared/types/chatMessages"
import { createStoreSelector } from "../state/createStoreSelector"
import { createTicketIngress } from "./createTicketIngress"
import { protectTransientDrafts } from "./createComposerDraftRecovery"

const id = "ticket-supervisor"
const owner = "origin/A/1"
const image = { id: "image", name: "report.png", size: 3, type: "image/png", base64: "YWJj" }
const request: ChatRequest = { session_id: id, model: "fixture", message: "Report", thread_id: "thread", in_reply_to: "reply",
  images: [{ name: image.name, size: image.size, type: image.type, base64: image.base64 }] }
const state = () => appStore.getState()
const draft = () => state().getInputState(id)
const receipt = "lotus-next.ticket-human." + id

beforeEach(() => {
  sessionStorage.clear()
  state().setInputContent(id, request.message)
  state().setAttachments(id, [image])
  vi.spyOn(state(), "loadChatHistory").mockResolvedValue(undefined)
  const randomUUID = crypto.randomUUID.bind(crypto)
  vi.stubGlobal("crypto", { randomUUID, subtle: { digest: async () => new Uint8Array(32).buffer } })
})
afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  state().clearInputState(id)
  sessionStorage.clear()
})

function fixture() {
  const post = vi.spyOn(apiClient, "postOnce")
  let resolve!: (response: ChatResponse) => void
  let reject!: (error: Error) => void
  post.mockImplementation(() => new Promise<ChatResponse>((yes, no) => { resolve = yes; reject = no }))
  const view = createRoot(dispose => {
    const [scope, select] = createSignal(owner)
    const [messages, history] = createSignal<Message[]>([])
    const { outbox } = createTicketIngress(() => id, () => false, {
      owner: scope, messages, draft: createStoreSelector(appStore, state => state.inputStates[id]),
    })
    return { dispose, outbox, select, history }
  })
  onTestFinished(view.dispose)
  flush()
  const onRestore = vi.fn()
  const submit = () => view.outbox.submit(request, draft(), () => true, onRestore)
  const sent = () => post.mock.calls.at(-1)?.[1] as ChatRequest
  const accept = () => resolve({ session_id: id, message_id: sent().message_id, status: "queued", ingress_seq: 1 } as ChatResponse)
  const posted = async (count = 1) => {
    await vi.waitFor(() => expect(post).toHaveBeenCalledTimes(count))
    flush()
  }
  return { ...view, submit, onRestore, post, sent, posted, reject: (error: Error) => reject(error), accept }
}

it("swaps only the exact user row to history, even if it is paged out before the acknowledgement", async () => {
  const f = fixture()
  const sending = f.submit()
  await f.posted()
  expect(draft()).toMatchObject({ content: "", attachments: [] })
  const outgoing = f.outbox.visible()[0]
  expect(outgoing).toMatchObject({ state: "sending", message: { content: request.message, images: [image], id: f.sent().message_id } })
  expect(await f.submit()).toMatchObject({ kind: "busy" })
  f.history([{ ...outgoing.message, id: "other" }, { id: outgoing.message.id, role: "assistant", type: "text", content: "Reply", createdAt: "" }])
  flush()
  expect(f.outbox.visible()).toHaveLength(1)
  f.history([outgoing.message])
  expectUnloadProtection(true)
  expect(f.outbox.visible()).toEqual([])
  f.history([])
  flush()
  expect(f.outbox.visible()).toEqual([])
  f.accept()
  await sending
  expectUnloadProtection(false)
  expect(f.outbox.visible()).toEqual([])
  expect(f.post).toHaveBeenCalledTimes(1)
})

it("retains a saved row until the matching snapshot and leaves the next text and images untouched", async () => {
  const f = fixture()
  const sending = f.submit()
  await f.posted()
  state().setInputContent(id, "Next request")
  state().setAttachments(id, [{ ...image, id: "next" }])
  const newer = draft()
  f.accept()
  await sending
  flush()
  const [saved] = f.outbox.visible()
  expect(saved.state).toBe("saved")
  expect(draft()).toBe(newer)
  f.history([saved.message])
  flush()
  expect(f.outbox.visible()).toEqual([])
})

it("scopes failures to one backend and session birth and retries only the captured payload", async () => {
  const f = fixture()
  const sending = f.submit()
  await f.posted()
  state().setInputContent(id, "Newer")
  const newer = draft()
  const original = f.sent()
  f.select("origin/A/2")
  flush()
  expect(f.outbox.visible()).toEqual([])
  f.reject(new Error("ACK lost"))
  await sending
  flush()
  expect(f.outbox.recovery()).toBeUndefined()
  expect(f.onRestore).not.toHaveBeenCalled()
  expect(draft()).toBe(newer)
  f.select(owner)
  flush()
  expect(f.outbox.recovery()?.state).toBe("unconfirmed")
  expect(sessionStorage.getItem(receipt)).not.toContain(image.base64)
  expect((await f.outbox.retry(() => false))?.kind).toBe("blocked")
  const retry = f.outbox.retry(() => true)
  await f.posted(2)
  expect(f.sent()).toEqual(original)
  f.accept()
  await retry
  flush()
  expect(f.outbox.recovery()).toBeUndefined()
  expect(draft()).toBe(newer)
})

it("restores an untouched editor and keeps an exact retry available if it is subsequently edited", async () => {
  const f = fixture()
  const sending = f.submit()
  await f.posted()
  f.reject(new Error("ACK lost"))
  await sending
  flush()
  expect(draft()).toMatchObject({ content: request.message, attachments: [image] })
  expect(f.onRestore).toHaveBeenCalledExactlyOnceWith(draft().contentRevision)
  expect(f.outbox.visible()).toEqual([])
  state().setInputContent(id, "New")
  flush()
  expect(f.outbox.recovery()?.state).toBe("unconfirmed")
  sessionStorage.removeItem(receipt)
  expect((await f.outbox.retry(() => true))?.kind).toBe("blocked")
  expect(f.post).toHaveBeenCalledTimes(1)
  expect(draft().content).toBe("New")
})

it("does not overwrite an edited-then-emptied draft after a definite rejection", async () => {
  const f = fixture()
  const sending = f.submit()
  await f.posted()
  state().setInputContent(id, "New")
  state().setInputContent(id, "")
  const newer = draft()
  f.reject(new ApiError("bad request", 400, "Bad Request"))
  await sending
  flush()
  expect(f.outbox.recovery()?.state).toBe("rejected")
  expect(f.onRestore).not.toHaveBeenCalled()
  expect(draft()).toBe(newer)
  expectUnloadProtection(true)
  f.outbox.dismissRejected()
  expectUnloadProtection(false)
  expect(f.outbox.visible()).toEqual([])
  expect(sessionStorage.getItem(receipt)).toBeNull()
})

it("aborts admission if the attachment changes during hashing", async () => {
  const f = fixture()
  const sending = f.submit()
  state().setAttachments(id, [])
  expect((await sending).kind).toBe("blocked")
  flush()
  expect(f.post).not.toHaveBeenCalled()
  expect(draft().content).toBe(request.message)
  expect(f.outbox.visible()).toEqual([])
})

it("never creates a new delivery when an unknown operation loses its receipt", async () => {
  const f = fixture()
  const sending = f.submit()
  await f.posted()
  sessionStorage.removeItem(receipt)
  f.reject(new Error("ACK lost"))
  await sending
  flush()
  expect(draft()).toMatchObject({ content: request.message, attachments: [image] })
  expect((await f.submit()).kind).toBe("blocked")
  expect(f.post).toHaveBeenCalledTimes(1)
})

it("does not dispatch after the backend changes during request validation", async () => {
  const f = fixture()
  const previous = draft()
  const sending = f.submit()
  f.select("other-backend/A/1")
  flush()
  expect((await sending).kind).toBe("blocked")
  expect(draft()).toBe(previous)
  expect(f.post).not.toHaveBeenCalled()
  expect(sessionStorage.getItem(receipt)).toBeNull()
})

function expectUnloadProtection(expected: boolean) {
  flush()
  const event = new Event("beforeunload", { cancelable: true })
  const prevent = vi.spyOn(event, "preventDefault")
  expect(window.dispatchEvent(event)).toBe(!expected)
  expect(prevent).toHaveBeenCalledTimes(expected ? 1 : 0)
}

function mountImageEditor() {
  const disposeEditor = createRoot(dispose => {
    const images = createStoreSelector(appStore, state => state.inputStates[id]?.attachments.length)
    protectTransientDrafts(() => images() ? id : null, () => !!images())
    return dispose
  })
  onTestFinished(disposeEditor)
  return disposeEditor
}

it("protects an image across background delivery, uncertainty and retry without writing the payload to storage", async () => {
  const f = fixture()
  expectUnloadProtection(false)
  const closeEditor = mountImageEditor()
  expectUnloadProtection(true)
  const sending = f.submit()
  await f.posted()
  expect(draft().attachments).toEqual([])
  closeEditor()
  expectUnloadProtection(true)
  state().setInputContent(id, "Next")
  f.select("other-backend/B/1")
  expectUnloadProtection(true)
  f.reject(new Error("Lost acknowledgement"))
  await sending
  expectUnloadProtection(true)
  const stored = JSON.stringify([localStorage, sessionStorage])
  expect(stored).not.toContain(image.name)
  expect(stored).not.toContain(image.base64)
  f.select(owner)
  expectUnloadProtection(true)
  const retry = f.outbox.retry(() => true)
  await f.posted(2)
  expectUnloadProtection(true)
  f.accept()
  await retry
  expectUnloadProtection(false)
  expect(draft().content).toBe("Next")
})

it.each(["accepted", "rejected"] as const)("shares one warning with editor drafts and releases only its own guard after %s", async outcome => {
  const f = fixture()
  mountImageEditor()
  expectUnloadProtection(true)
  const sending = f.submit()
  await f.posted()
  expectUnloadProtection(true)
  state().setAttachments(id, [{ ...image, id: "new" }])
  expectUnloadProtection(true)
  if (outcome === "accepted") f.accept()
  else f.reject(new ApiError("Invalid request", 400, "Bad Request"))
  await sending
  expectUnloadProtection(true)
  state().setAttachments(id, [])
  if (outcome === "rejected") {
    expectUnloadProtection(true)
    f.outbox.dismissRejected()
  }
  expectUnloadProtection(false)
})

it("keeps a rejected image protected after navigation until the retry succeeds", async () => {
  const f = fixture()
  const sending = f.submit()
  await f.posted()
  f.select("origin/B/1")
  flush()
  f.reject(new ApiError("Invalid request", 400, "Bad Request"))
  await sending
  expectUnloadProtection(true)
  f.select(owner)
  flush()
  expect(f.outbox.recovery()?.state).toBe("rejected")
  const retry = f.outbox.retry(() => true)
  await f.posted(2)
  expect(f.sent().images).toEqual(request.images)
  expectUnloadProtection(true)
  f.accept()
  await retry
  expectUnloadProtection(false)
})

it("removes the warning on shell disposal even if the receipt is still unknown", async () => {
  const f = fixture()
  const sending = f.submit()
  await f.posted()
  f.reject(new Error("Lost acknowledgement"))
  await sending
  expectUnloadProtection(true)
  f.dispose()
  expectUnloadProtection(false)
})
