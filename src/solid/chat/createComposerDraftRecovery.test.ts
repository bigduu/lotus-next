import { createRoot, createSignal, flush } from "solid-js"
import { afterEach, expect, it } from "vitest"
import { appStore } from "@shared/store/appStore/state"
import { appendSideAnswer } from "@services/chat/sideChatProtocol"
import { discardComposerDrafts, readComposerDraft, saveComposerDraft } from "@/lib/composer/recoverableDrafts"
import { createStoreSelector } from "../state/createStoreSelector"
import { createComposerDraftRecovery, createDraftLifetime, protectTransientDrafts, type ComposerDraftMode } from "./createComposerDraftRecovery"

const a = { origin: "http://127.0.0.1:9562", sessionId: "root-a", birthToken: "a".repeat(64) }
const b = { ...a, sessionId: "root-b", birthToken: "b".repeat(64) }
let unmount: (() => void) | undefined

afterEach(() => {
  unmount?.()
  unmount = undefined
  discardComposerDrafts()
  appStore.setState(appStore.getInitialState(), true)
})

function mount(initialMode: ComposerDraftMode = "ordinary") {
  const draft = createRoot((dispose) => {
    unmount = dispose
    const [scope, select] = createSignal(a)
    const [mode, setMode] = createSignal(initialMode)
    const recovery = createComposerDraftRecovery(() => scope().origin, () => scope().sessionId, () => scope().birthToken, mode)
    return {
      move(next: typeof a, nextMode: ComposerDraftMode = "ordinary") {
        select(next)
        setMode(nextMode)
        flush()
      },
      type(content: string) {
        const id = scope().sessionId
        recovery.noteEditorInput(id, content)
        appStore.getState().setInputContent(id, content)
      },
      submit() {
        return recovery.captureSubmission()(appStore.getState().getInputState(scope().sessionId).contentRevision)
      },
    }
  })
  flush()
  return draft
}

const hidePage = () => window.dispatchEvent(new Event("pagehide"))

it("only replaces the side view when a previously known birth changes", () => {
  const [birth, setBirth] = createSignal<string>()
  const lifetime = createRoot(dispose => {
    unmount = dispose
    return createDraftLifetime(() => a.sessionId, birth)
  })
  expect(lifetime()).toBe(0)
  for (const value of [a.birthToken, undefined, a.birthToken]) {
    setBirth(value)
    flush()
    expect(lifetime()).toBe(0)
  }
  setBirth(b.birthToken)
  flush()
  expect(lifetime()).toBe(1)
})

it.each([null, a.origin])("isolates an actor replacement with and without automatic recovery (%s)", origin => {
  const [birth, setBirth] = createSignal<string | undefined>(a.birthToken)
  createRoot(dispose => {
    unmount = dispose
    createComposerDraftRecovery(() => origin, () => a.sessionId, birth, () => "ordinary")
  })
  flush()
  const store = appStore.getState()
  const image = { id: "one", name: "one.png", type: "image/png", size: 1, base64: "AA==" }
  store.fillEmptyDraft(a.sessionId, store.getInputState(a.sessionId), { content: "> private", attachments: [image] })
  store.setReferenceText(a.sessionId, "earlier reference")
  store.setInputContent(b.sessionId, "unrelated draft")
  setBirth(undefined)
  flush()
  expect(store.getInputState(a.sessionId).content).toBe("> private")
  setBirth(b.birthToken)
  flush()
  expect(store.getInputState(a.sessionId)).toMatchObject({ content: "", attachments: [], referenceText: null })
  expect(store.getInputState(b.sessionId).content).toBe("unrelated draft")
})

it("waits for ordinary admission and discards a receipt when the composer starts a Work reply", () => {
  saveComposerDraft(a, "ordinary draft")
  saveComposerDraft(b, "other session")
  const draft = mount("unresolved")
  expect(appStore.getState().getInputState(a.sessionId).content).toBe("")
  expect(readComposerDraft(a)).toBe("ordinary draft")

  draft.move(a)
  expect(appStore.getState().getInputState(a.sessionId).content).toBe("ordinary draft")
  draft.move(a, "work")
  expect(readComposerDraft(a)).toBeUndefined()
  expect(readComposerDraft(b)).toBe("other session")
  draft.type("answer to a Work question")
  hidePage()
  expect(readComposerDraft(a)).toBeUndefined()

  draft.move(a)
  hidePage()
  expect(appStore.getState().getInputState(a.sessionId).content).toBe("answer to a Work question")
  expect(readComposerDraft(a)).toBeUndefined()
  draft.type("new ordinary edit")
  hidePage()
  expect(readComposerDraft(a)).toBe("new ordinary edit")
})

it("publishes a side answer only as protected text and never saves it during recovery", () => {
  const draft = mount()
  draft.type("existing text")
  hidePage()
  expect(readComposerDraft(a)).toBe("existing text")
  const store = appStore.getState()
  const before = store.getInputState(a.sessionId)
  const seen: (boolean | undefined)[] = []
  const unsubscribe = appStore.subscribe(s => s.inputStates[a.sessionId], value => seen.push(value.protectedDraft))
  try {
    const content = appendSideAnswer(before.content, "private answer")
    expect(store.setInputContentIfRevision(a.sessionId, before.contentRevision, content, { protect: before })).toBe(true)
    expect(seen).toEqual([true])
    hidePage()
    expect(readComposerDraft(a)).toBeUndefined()
    draft.type(content + " edited")
    draft.move(b)
    expect(readComposerDraft(a)).toBeUndefined()
    expect(store.getInputState(a.sessionId).content).toBe("existing text\n\n> private answer edited")
  } finally {
    unsubscribe()
  }
})

it.each([false, true])("keeps an imported draft private through edits, navigation and a rejected send, image=%s", image => {
  const draft = mount()
  const store = appStore.getState()
  const attachments = image ? [{ id: "image", name: "item.png", type: "image/png", size: 1, base64: "YQ==" }] : []
  expect(store.fillEmptyDraft(a.sessionId, store.getInputState(a.sessionId), {
    content: image ? "private caption" : "private body", attachments,
  })).toBe(true)
  hidePage()
  expect(readComposerDraft(a)).toBeUndefined()
  draft.type("[File] private notes")
  draft.type("marked text removed")
  const finish = draft.submit()
  draft.move(b)
  finish(true)
  expect(readComposerDraft(a)).toBeUndefined()
  draft.move(a)
  draft.type("")
  if (image) {
    draft.type("caption restored")
    hidePage()
    expect(readComposerDraft(a)).toBeUndefined()
    store.setAttachments(a.sessionId, [])
    draft.type("")
  }
  draft.type("ordinary edit")
  hidePage()
  expect(readComposerDraft(a)).toBe("ordinary edit")
})

it("restores a definitively rejected unchanged revision after navigation", () => {
  const draft = mount()
  draft.type("ordinary draft")
  hidePage()
  expect(readComposerDraft(a)).toBe("ordinary draft")
  const finish = draft.submit()
  expect(readComposerDraft(a)).toBeUndefined()
  draft.move(b)
  finish(true)
  expect(readComposerDraft(a)).toBe("ordinary draft")
})

it("does not re-save a rejected revision after its composer became semantically referenced", () => {
  const draft = mount()
  draft.type("ordinary draft")
  const finish = draft.submit()
  draft.move(a, "work")
  draft.move(b)
  finish(true)
  expect(readComposerDraft(a)).toBeUndefined()
})

it("protects multiple in-memory drafts until the last one clears and removes the guard on disposal", () => {
  const select = createRoot(dispose => {
    unmount = dispose
    const [key, setKey] = createSignal("")
    const inputs = createStoreSelector(appStore, state => state.inputStates)
    protectTransientDrafts(() => inputs()[key()]?.content.trim() ? key() : null, id => !!inputs()[id]?.content.trim())
    return setKey
  })
  const guard = () => {
    flush()
    return !window.dispatchEvent(new Event("beforeunload", { cancelable: true }))
  }
  const store = appStore.getState()
  expect(guard()).toBe(false)
  store.setInputContent("", "First")
  expect(guard()).toBe(true)
  select("local")
  store.setInputContent("local", "Second")
  expect(guard()).toBe(true)
  const prior = appStore.getState().getInputState("local").contentRevision
  store.setInputContent("local", "")
  store.setInputContent("local", "Newer edit")
  store.setInputContentIfRevision("local", prior, "")
  store.clearInputState("")
  expect(guard()).toBe(true)
  select("empty")
  expect(guard()).toBe(true)
  store.clearInputState("local")
  expect(guard()).toBe(false)
  store.setInputContent("empty", "Pending")
  expect(guard()).toBe(true)
  unmount?.()
  unmount = undefined
  expect(guard()).toBe(false)
})
