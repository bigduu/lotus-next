import { flush } from "solid-js"
import { render, type ComponentProps } from "@solidjs/web"
import { afterEach, expect, it, vi } from "vitest"
import { appStore } from "@shared/store/appStore/state"
import { ComposerPanel, type ComposerDraftEditor } from "./ComposerPanel"
import { createGuidanceQueue } from "./guidance/createGuidanceQueue"
import { createRootModeAuthority } from "./model/createRootModeAuthority"
import { createTicketIngress } from "./createTicketIngress"
import type { SendSubmissionResult } from "./createChat"

vi.mock("@kobalte/core/select", async () => (await import("../test/compiledKobalte")).compiledKobalte("select"))
vi.mock("@kobalte/core/dialog", async () => (await import("../test/compiledKobalte")).compiledKobalte("dialog"))
vi.mock("@kobalte/core/popover", async () => (await import("../test/compiledKobalte")).compiledKobalte("popover"))
vi.mock("@kobalte/core/dropdown-menu", async () => (await import("../test/compiledKobalte")).compiledKobalte("dropdown-menu"))
vi.mock("@services/chat/liveBootstrapRetry", async (original) => ({
  ...await original<typeof import("@services/chat/liveBootstrapRetry")>(),
  readLiveBootstrapCapability: async () => null,
}))
vi.mock("@lucide/solid", () => {
  const Icon = () => <svg aria-hidden="true" />
  return {
    AlertCircle: Icon, ArrowUp: Icon, BookText: Icon, Check: Icon, ChevronDown: Icon, ChevronLeft: Icon,
    ChevronRight: Icon, Circle: Icon, Ellipsis: Icon, FolderClosed: Icon, FolderOpen: Icon, FolderGit2: Icon, GitBranch: Icon,
    History: Icon, LayoutGrid: Icon, Lightbulb: Icon, Plus: Icon, Info: Icon, LoaderCircle: Icon, Paperclip: Icon, Play: Icon, RefreshCw: Icon, RotateCcw: Icon, Search: Icon,
    ShieldAlert: Icon, Sparkles: Icon, Square: Icon, X: Icon,
  }
})

const draft = ""
const splitDraft = "__new_chat_pane2__"
const newSession = "new-root"
let dispose: (() => void) | undefined

afterEach(() => {
  dispose?.()
  dispose = undefined
  document.body.replaceChildren()
  appStore.setState(appStore.getInitialState(), true)
  localStorage.clear()
  vi.unstubAllGlobals()
})

function mountComposer(observeResize?: (element: Element, deliver: () => void) => void) {
  vi.stubGlobal("ResizeObserver", class {
    constructor(private readonly deliver: () => void) {}
    observe(element: Element) { observeResize?.(element, this.deliver) }
    disconnect() {}
  })
  const host = document.body.appendChild(document.createElement("div"))
  let acknowledge!: (result: SendSubmissionResult) => void
  const response = new Promise<SendSubmissionResult>((resolve) => { acknowledge = resolve })
  type Chat = ComponentProps<typeof ComposerPanel>["chat"]
  const send = vi.fn<Chat["send"]>().mockReturnValue(response)
  const port: Partial<Chat> = {
    booted: true, currentSessionId: null, currentChat: null, messages: [], sending: false, streaming: null,
    pendingApproval: null, pendingQuestion: null, submissionPending: false, contextCompression: null,
    executionCompatibility: {
      blocked: false, observed: false, legacy: false, loading: false, readError: false, report: null, refresh: async () => {},
    },
    send,
  }
  let editor: ComposerDraftEditor | null = null
  // The lazy editor can still be loading when the rest of the composer mounts.
  let editorMounted!: () => void
  const editorReady = new Promise<void>(resolve => { editorMounted = resolve })
  dispose = render(() => {
    const rootAuthority = createRootModeAuthority(() => null, () => undefined)
    const ingress = createTicketIngress(() => null, () => false)
    const guidanceQueue = createGuidanceQueue(() => null, () => false)
    return <ComposerPanel chat={port as Chat} running={false} guidanceQueue={guidanceQueue}
      onEditorChange={next => {
        editor = next
        if (next) editorMounted()
      }} rootAuthority={rootAuthority} ingress={ingress}
      workspacePath={null} projectId={null} selectedWorktreePath={null} draftEpoch={0}
      navigationVersion={() => 0} semantic={false} draftRecoveryMode="ordinary" reference={null} canSendIngress={false}
      onSelectProject={() => {}} captureSessionCreated={() => () => {}} onOpenWorkspacePicker={() => {}}
      onOpenGoal={() => {}} onOpenUsage={() => {}} onOpenWorkflowRuns={() => {}} onClearReference={() => {}} onPreviewImage={() => {}} />
  }, host)
  flush()
  return {
    host,
    send,
    editorReady,
    get draft() { return editor?.skillDraft },
    async submit() {
      const button = host.querySelector<HTMLButtonElement>('button[aria-label="发送消息"]')
      expect(button?.disabled).toBe(false)
      button!.click()
      flush()
      await vi.waitFor(() => expect(send).toHaveBeenCalledOnce())
    },
    async accept() {
      acknowledge({ kind: "accepted", operationId: 1, sessionId: newSession, navigated: true })
      await response
      flush()
      await vi.waitFor(() => expect(host.querySelector('[aria-label="发送中"]')).toBeNull())
    },
  }
}

it("applies composer width changes after resize delivery and cancels a pending frame on unmount", () => {
  const frames = new Map<number, FrameRequestCallback>()
  let frameId = 0
  vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
    frames.set(++frameId, callback)
    return frameId
  })
  vi.stubGlobal("cancelAnimationFrame", (id: number) => { frames.delete(id) })
  const advanceFrame = () => {
    const callbacks = [...frames.values()]
    frames.clear()
    for (const callback of callbacks) callback(0)
    flush()
  }
  const observeResize = vi.fn<(element: Element, deliver: () => void) => void>()
  const { host } = mountComposer(observeResize)
  const column = host.querySelector<HTMLDivElement>("[data-composer-column]")!
  const deliver = observeResize.mock.calls.find(([element]) => element === column)![1]
  const compact = () => column.dataset.composerCompact
  let width = 900
  Object.defineProperty(column, "clientWidth", { get: () => width })

  deliver()
  width = 440
  deliver()
  flush()
  expect(compact()).toBe("false")
  expect(frames.size).toBe(1)
  advanceFrame()
  expect(compact()).toBe("true")

  width = 900
  deliver()
  flush()
  expect(compact()).toBe("true")
  advanceFrame()
  expect(compact()).toBe("false")

  width = 440
  deliver()
  expect(frames.size).toBe(1)
  dispose?.()
  dispose = undefined
  expect(frames.size).toBe(0)
})

it.each(["standard", "ultra"] as const)(
  "freezes a new %s Root choice and clears only its acknowledged draft revision",
  async (thinkingMode) => {
    const { setInputContent, setInputThinkingMode, setInputReasoningEffort, getInputState } = appStore.getState()
    setInputContent(draft, "new root")
    setInputThinkingMode(draft, thinkingMode)
    setInputReasoningEffort(draft, "max")
    setInputContent(splitDraft, "keep split")
    setInputThinkingMode(splitDraft, "ultra")
    const split = getInputState(splitDraft)
    const composer = mountComposer()
    await composer.submit()
    expect(composer.send).toHaveBeenCalledExactlyOnceWith("new root", expect.objectContaining({
      thinkingMode, rootOrchestrationOnly: thinkingMode === "ultra", reasoningSelection: "max",
    }))

    await composer.accept()
    expect(getInputState(draft)).toMatchObject({ content: "" })
    expect(getInputState(draft).thinkingMode).toBeUndefined()
    expect(getInputState(draft).reasoningEffort).toBeUndefined()
    expect(getInputState(splitDraft)).toBe(split)
    expect(getInputState(newSession).thinkingMode).toBeUndefined()
  },
)

it.each(["standard", "ultra"] as const)("preserves a newer %s choice through a late Root ACK", async (newMode) => {
  const { setInputContent, setInputThinkingMode, getInputState } = appStore.getState()
  setInputContent(draft, "submitted")
  setInputThinkingMode(draft, "ultra")
  const submitted = getInputState(draft).thinkingModeRevision
  const composer = mountComposer()
  await composer.submit()

  setInputThinkingMode(draft, newMode)
  setInputContent(draft, "newer draft")
  const latest = getInputState(draft).thinkingModeRevision
  expect(latest).not.toBe(submitted)
  await composer.accept()
  expect(getInputState(draft).thinkingMode).toBe(newMode)
  expect(getInputState(draft).thinkingModeRevision).toBe(latest)
  expect(getInputState(newSession).content).toBe("newer draft")
  expect(getInputState(newSession).thinkingMode).toBeUndefined()
})

it("stages a skill in an existing new-chat draft and sends it only on explicit submit", async () => {
  const { setInputContent, getInputState } = appStore.getState()
  setInputContent(draft, "  review the changes  ")
  const composer = mountComposer()
  await composer.editorReady
  expect(composer.draft?.current()).toBeNull()
  const skill = { id: "review", name: "Review", description: "", prompt: "", tool_refs: [] }
  expect(composer.draft!.apply(skill)).toBe(true)
  flush()
  expect(composer.host.textContent).toContain("/Review")
  expect(getInputState(draft).content).toBe("  review the changes  ")
  expect(composer.send).not.toHaveBeenCalled()
  composer.draft!.clear("other")
  expect(composer.draft!.current()?.id).toBe("review")
  composer.draft!.clear("review")
  flush()
  expect(composer.draft!.current()).toBeNull()
  expect(getInputState(draft).content).toBe("  review the changes  ")
  expect(composer.draft!.apply(skill)).toBe(true)
  flush()
  await composer.submit()
  expect(composer.send).toHaveBeenCalledExactlyOnceWith("  review the changes  ", expect.objectContaining({ skillIds: ["review"] }))
  await composer.accept()
  expect(composer.draft!.current()).toBeNull()
  expect(composer.host.textContent).not.toContain("/Review")
})

it("rejects a pending skill selection once the active session has changed", async () => {
  const store = appStore.getState()
  store.setInputContent(draft, "keep this draft")
  store.setInputContent(newSession, "keep the other draft")
  const composer = mountComposer()
  await composer.editorReady
  expect(composer.draft?.current()).toBeNull()
  appStore.setState({ currentSessionId: newSession })
  expect(composer.draft!.current()).toBeUndefined()
  expect(composer.draft!.apply({ id: "review", name: "Review", description: "", prompt: "", tool_refs: [] })).toBe(false)
  expect(store.getInputState(draft).content).toBe("keep this draft")
  expect(store.getInputState(newSession).content).toBe("keep the other draft")
  expect(composer.send).not.toHaveBeenCalled()
})
