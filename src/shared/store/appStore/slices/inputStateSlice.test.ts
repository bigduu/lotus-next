import { beforeEach, describe, expect, it, vi } from "vitest"
import { createSliceHarness } from "./__tests__/sliceHarness"

vi.mock("@services/storage/StorageManager", () => ({
  INPUT_THINKING_MODE_BY_DRAFT_STORAGE_KEY: "chat_input_thinking_mode_by_draft_v1",
  StorageManager: {
    getInstance: () => ({
      saveInputReasoning: vi.fn().mockResolvedValue(undefined),
      saveInputThinkingMode: vi.fn().mockResolvedValue(undefined),
      saveLastUsedReasoningEffort: vi.fn().mockResolvedValue(undefined),
    }),
  },
}))

import {
  createInputStateSlice,
  type InputStateSlice,
} from "./inputStateSlice"

const createHarness = () =>
  createSliceHarness(
    createInputStateSlice as unknown as (
      set: (partial: unknown) => void,
      get: () => InputStateSlice,
      api: unknown,
    ) => InputStateSlice,
  )

describe("independent thinking-mode drafts", () => {
  beforeEach(() => { localStorage.clear() })

  it("restores isolated pane modes while ordinary reasoning stays independent", () => {
    const store = createHarness()
    expect(store.getState().setInputThinkingMode("", "ultra")).toBe(true)
    expect(store.getState().setInputThinkingMode("__new_chat_pane2__", "standard")).toBe(true)
    store.getState().setInputReasoningEffort("", "max")
    expect(store.getState().inputStates[""].thinkingMode).toBe("ultra")
    const restored = createHarness()
    restored.getState().setInputContent("", "new primary draft")
    restored.getState().setInputContent("__new_chat_pane2__", "secondary draft")
    expect(restored.getState().inputStates[""].thinkingMode).toBe("ultra")
    expect(restored.getState().inputStates.__new_chat_pane2__.thinkingMode).toBe("standard")
    expect(restored.getState().inputStates[""].reasoningEffort).toBeUndefined()
  })

  it("rejects stale same-value ACKs and clears only the captured field", () => {
    const store = createHarness()
    store.getState().setInputThinkingMode("", "ultra")
    const submitted = store.getState().inputStates[""].thinkingModeRevision!
    store.getState().setInputThinkingMode("", "ultra")
    store.getState().setInputReasoningEffort("", "none")
    store.getState().setInputContent("", "keep this draft")
    store.getState().setInputThinkingMode("__new_chat_pane2__", "ultra")
    expect(store.getState().clearInputThinkingModeIfRevision("", submitted)).toBe(false)
    expect(store.getState().clearInputThinkingModeIfRevision("", store.getState().inputStates[""].thinkingModeRevision!)).toBe(true)
    expect(store.getState().inputStates[""].thinkingMode).toBeUndefined()
    expect(store.getState().inputStates[""].reasoningEffort).toBe("none")
    expect(store.getState().inputStates[""].content).toBe("keep this draft")
    const restored = createHarness()
    expect(restored.getState().getInputState("").thinkingMode).toBeUndefined()
    expect(restored.getState().getInputState("__new_chat_pane2__").thinkingMode).toBe("ultra")
  })

  it.each(["max", "Ultra", null, true])("rejects malformed stored/input mode %s", (mode) => {
    localStorage.setItem("chat_input_thinking_mode_by_draft_v1", JSON.stringify({ "": mode }))
    expect(createHarness().getState().getInputState("").thinkingMode).toBeUndefined()
    const store = createHarness()
    expect(store.getState().setInputThinkingMode("", mode as never)).toBe(false)
    expect(store.getState().inputStates[""]).toBeUndefined()
  })

  it("does not report a saved mode when storage rejects the write", () => {
    vi.spyOn(localStorage, "setItem").mockImplementationOnce(() => { throw new Error("quota") })
    const store = createHarness()
    expect(store.getState().setInputThinkingMode("", "ultra")).toBe(false)
    expect(store.getState().inputStates[""]).toBeUndefined()
  })
})

describe("input draft revision ownership", () => {
  it("protects a side answer in the same update that appends it, retaining text, images and references", () => {
    const store = createHarness().getState()
    const image = { id: "photo", name: "photo.png", size: 1, type: "image/png", base64: "AA==" }
    store.setInputContent("main", "my draft ")
    store.setAttachments("main", [image])
    store.setReferenceText("main", "reference")
    const before = store.getInputState("main")
    const content = before.content + "\n\n> private answer"
    expect(store.setInputContentIfRevision("main", before.contentRevision, content, { protect: before })).toBe(true)
    const quoted = store.getInputState("main")
    expect(quoted).toMatchObject({ content, protectedDraft: true, referenceText: "reference" })
    expect(quoted.attachments).toBe(before.attachments)
    expect(quoted.contentRevision).not.toBe(before.contentRevision)
    store.setInputContent("main", "edited")
    expect(store.getInputState("main").protectedDraft).toBe(true)
    store.setInputContent("main", "")
    expect(store.getInputState("main").protectedDraft).toBe(true)
    store.setAttachments("main", [])
    expect(store.getInputState("main").protectedDraft).toBeUndefined()
  })

  it.each(["text", "images", "reference"])("rejects a protected append if the %s changed", (field) => {
    const store = createHarness().getState()
    store.setInputContent("main", "draft")
    const before = store.getInputState("main")
    if (field === "text") store.setInputContent("main", "draft")
    if (field === "images") store.setAttachments("main", [{ id: "a", name: "a", size: 1, type: "image/png", base64: "AA==" }])
    if (field === "reference") store.setReferenceText("main", "new")
    const latest = store.getInputState("main")
    expect(store.setInputContentIfRevision("main", before.contentRevision, "draft\n\n> answer", { protect: before })).toBe(false)
    expect(store.getInputState("main")).toBe(latest)
  })

  it("fills text and images in one empty draft, preserving its own settings", () => {
    const store = createHarness().getState()
    const draft = { content: "import", attachments: [{ id: "x", base64: "", name: "x", type: "image/png", size: 1 }] }
    store.setInputThinkingMode("target", "ultra")
    const original = store.getInputState("target")
    store.setInputContent("target", " ")
    expect(store.fillEmptyDraft("target", store.getInputState("target"), draft)).toBe(false)
    store.setInputContent("target", "")
    expect(store.fillEmptyDraft("target", original, draft)).toBe(false)
    const empty = store.getInputState("target")
    store.setAttachments("target", draft.attachments)
    expect(store.fillEmptyDraft("target", store.getInputState("target"), draft)).toBe(false)
    store.setAttachments("target", [])
    expect(store.fillEmptyDraft("target", empty, draft)).toBe(false)
    store.setReferenceText("target", "ticket")
    expect(store.fillEmptyDraft("target", store.getInputState("target"), draft)).toBe(false)
    store.setReferenceText("target", null)
    const latest = store.getInputState("target")
    expect(store.fillEmptyDraft("target", latest, draft)).toBe(true)
    expect(store.getInputState("target")).toMatchObject({ ...draft, thinkingMode: "ultra" })
    expect(store.getInputState("target").contentRevision).not.toEqual(latest.contentRevision)
    expect(store.fillEmptyDraft("target", latest, draft)).toBe(false)
  })
  beforeEach(() => {
    localStorage.clear()
  })

  it("keeps the import privacy flag with the text and images until both clear", () => {
    const store = createHarness().getState()
    const attachments = [{ id: "x", base64: "YQ==", name: "x", type: "image/png", size: 1 }]
    store.fillEmptyDraft("source", store.getInputState("source"), { content: "", attachments })
    const source = store.getInputState("source")
    expect(source.protectedDraft).toBe(true)
    expect(store.moveInputContentIfRevision("source", source, "target")).toBe(true)
    expect(store.getInputState("source").protectedDraft).toBeUndefined()
    store.setInputContent("target", "caption")
    store.setAttachments("target", [])
    const target = store.getInputState("target")
    expect(target.protectedDraft).toBe(true)
    store.setInputContentIfRevision("target", target.contentRevision, "")
    expect(store.getInputState("target").protectedDraft).toBeUndefined()
    store.fillEmptyDraft("target", store.getInputState("target"), { content: "", attachments })
    store.setAttachments("target", [])
    expect(store.getInputState("target").protectedDraft).toBeUndefined()
  })

  it("rejects stale compare-and-clear even when another pane writes the same value", () => {
    const store = createHarness()
    store.getState().setInputContent("session", "same draft")
    const capturedRevision = store.getState().inputStates.session.contentRevision

    store.getState().setInputContent("session", "same draft")

    expect(
      store.getState().setInputContentIfRevision("session", capturedRevision, ""),
    ).toBe(false)
    expect(store.getState().inputStates.session.content).toBe("same draft")
  })

  it("clears only the exact captured revision", () => {
    const store = createHarness()
    store.getState().setInputContent("session", "submitted draft")
    const capturedRevision = store.getState().inputStates.session.contentRevision

    expect(
      store.getState().setInputContentIfRevision("session", capturedRevision, ""),
    ).toBe(true)
    expect(store.getState().inputStates.session.content).toBe("")
    expect(store.getState().inputStates.session.contentRevision).not.toBe(capturedRevision)
  })

  it("atomically moves only a revision-owned draft into an empty acknowledged session", () => {
    const store = createHarness()
    store.getState().setInputContent("new-chat", "first draft")
    const staleRevision = store.getState().inputStates["new-chat"]
    store.getState().setInputContent("new-chat", "newer draft")
    const currentRevision = store.getState().inputStates["new-chat"]

    expect(
      store
        .getState()
        .moveInputContentIfRevision("new-chat", staleRevision, "acknowledged-session"),
    ).toBe(false)
    expect(
      store
        .getState()
        .moveInputContentIfRevision("new-chat", currentRevision, "acknowledged-session"),
    ).toBe(true)
    expect(store.getState().inputStates["new-chat"].content).toBe("")
    expect(store.getState().inputStates["acknowledged-session"].content).toBe("newer draft")
  })

  it("moves a later image edit with its text and never replaces a destination image", () => {
    const store = createHarness()
    const image = { id: "photo", name: "photo.png", size: 1, type: "image/png", base64: "AA==" }
    store.getState().setInputContent("", "edited during submission")
    store.getState().setAttachments("", [image])
    const revision = store.getState().getInputState("")
    store.getState().setAttachments("target", [{ ...image, id: "other" }])
    expect(store.getState().moveInputContentIfRevision("", revision, "target")).toBe(false)
    expect(store.getState().getInputState("target").attachments[0].id).toBe("other")
    store.getState().setAttachments("target", [])
    expect(store.getState().moveInputContentIfRevision("", revision, "target")).toBe(true)
    expect(store.getState().getInputState("target")).toMatchObject({ content: "edited during submission", attachments: [image] })
    expect(store.getState().getInputState("")).toMatchObject({ content: "", attachments: [] })
  })

  it("rejects an image-only replacement even when both attachments have the same file id", () => {
    const store = createHarness().getState()
    const image = { id: "photo", name: "photo.png", size: 1, type: "image/png", base64: "AA==" }
    store.setAttachments("local", [image])
    const initial = store.getInputState("local")
    const replacement = { ...image, base64: "AQ==" }
    store.setAttachments("local", [replacement])
    expect(store.moveInputContentIfRevision("local", initial, "fresh")).toBe(false)
    expect(store.getInputState("local").attachments).toEqual([replacement])
    expect(store.getInputState("fresh").attachments).toEqual([])
  })

  it("does not reuse an old revision after the input state is cleared and recreated", () => {
    const store = createHarness()
    store.getState().setInputContent("session", "old draft")
    const oldRevision = store.getState().inputStates.session.contentRevision
    store.getState().clearInputState("session")
    store.getState().setInputContent("session", "new draft")

    expect(store.getState().setInputContentIfRevision("session", oldRevision, "")).toBe(false)
    expect(store.getState().inputStates.session.content).toBe("new draft")
  })

  it("does not let legacy new-chat or last-used reasoning shadow Provider Settings", () => {
    localStorage.setItem(
      "chat_input_reasoning_by_session_v1",
      JSON.stringify({ "": "max", __new_chat_pane2__: "max" }),
    )
    localStorage.setItem("chat_input_reasoning_last_used_v1", "max")
    const store = createHarness()

    store.getState().setInputContent("", "main draft")
    store.getState().setInputContent("__new_chat_pane2__", "split draft")

    expect(store.getState().inputStates[""].reasoningEffort).toBeUndefined()
    expect(
      store.getState().inputStates.__new_chat_pane2__.reasoningEffort,
    ).toBeUndefined()
  })

  it("keeps Auto and Off as distinct explicit picker states", () => {
    const store = createHarness()

    store.getState().setInputReasoningEffort("session", "auto")
    expect(store.getState().inputStates.session.reasoningEffort).toBe("auto")

    store.getState().setInputReasoningEffort("session", "none")
    expect(store.getState().inputStates.session.reasoningEffort).toBe("none")

    store.getState().clearInputReasoningEffort("session")
    expect(store.getState().inputStates.session.reasoningEffort).toBeUndefined()
  })
})
