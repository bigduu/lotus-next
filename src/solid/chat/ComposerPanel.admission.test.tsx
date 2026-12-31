import { createSignal, flush } from "solid-js"
import { render, type ComponentProps } from "@solidjs/web"
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest"
import { appStore } from "@shared/store/appStore/state"
import { setDraftCompletionEnabled } from "@shared/store/draftCompletionPreferenceState"
import { apiClient } from "@services/api"
import * as storage from "@services/storage/desktopDrafts"
import { FileOperationsService } from "@shared/services/FileOperationsService"
import type { Editor } from "@tiptap/core"
import { readComposerDraft } from "@/lib/composer/recoverableDrafts"
import { ComposerPanel, type ComposerDraftEditor } from "./ComposerPanel"
import { createGuidanceQueue } from "./guidance/createGuidanceQueue"
import { createRootModeAuthority } from "./model/createRootModeAuthority"
import { createTicketIngress } from "./createTicketIngress"
import { createDesktopDrafts } from "./createDesktopDrafts"
import type { SendSubmissionResult } from "./createChat"
// Transform lazy chunks with the fixture. The tests still await the
// real mounts, without charging a cold Tiptap build to the first interaction.
import "../composer/ComposerEditor"
import "./DraftExchangeDialog"
import "./ImagePrivacy"

vi.mock("@kobalte/core/select", async () => (await import("../test/compiledKobalte")).compiledKobalte("select"))
vi.mock("../bootstrap/composerDraftOrigin", () => ({ useComposerDraftOrigin: () => () => "https://draft.invalid" }))
vi.mock("./ComposerInputHistory", () => ({
  ComposerInputHistory: (p: { onSelect: (s: string) => boolean; onRestore: () => boolean; canRestore: boolean }) => <>
    <button data-recall="" onClick={() => p.onSelect("sent earlier")}>Recall</button>
    <button data-restore="" disabled={!p.canRestore} onClick={p.onRestore}>Restore</button>
  </>,
}))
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
    AlertCircle: Icon, ArrowRightLeft: Icon, ArrowUp: Icon, BookText: Icon, Check: Icon, ChevronDown: Icon, ChevronLeft: Icon,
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

const scope = { origin: "https://draft.invalid", sessionId: "ordinary", birthToken: "a".repeat(64) }
const photo = {
  id: "photo", name: "one.png", type: "image/png", size: 68,
  base64: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
}

function mountComposer(observeResize?: (element: Element, deliver: () => void) => void, session: string | null = null, local = false) {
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
  const [selected, setSelected] = createSignal(session)
  const [failure, setFailure] = createSignal<Chat["sendFailure"]>(null)
  const port: Partial<Chat> = {
    booted: true, get currentSessionId() { return selected() }, currentChat: null, messages: [], sending: false, streaming: null,
    pendingApproval: null, pendingQuestion: null, submissionPending: false, contextCompression: null,
    executionCompatibility: {
      blocked: false, observed: false, legacy: false, loading: false, readError: false, report: null, refresh: async () => {},
    },
    send, resolveFirstImage: vi.fn(), get sendFailure() { return failure()?.sessionId === selected() ? failure() : null },
  }
  let editor: ComposerDraftEditor | null = null
  let storageOwner: ReturnType<typeof createDesktopDrafts> | undefined
  const [birth, setBirth] = createSignal<string | undefined>(scope.birthToken)
  // The lazy editor can still be loading when the rest of the composer mounts.
  let editorMounted!: () => void
  const editorReady = new Promise<void>(resolve => { editorMounted = resolve })
  dispose = render(() => {
    const rootAuthority = createRootModeAuthority(() => null, () => undefined)
    if (session) Object.defineProperty(rootAuthority, "authority", { get: () => ({ sessionId: selected(), birthToken: birth() }) })
    if (local) Object.defineProperty(rootAuthority, "confirmed", { value: false })
    const ingress = createTicketIngress(() => null, () => false)
    const guidanceQueue = createGuidanceQueue(() => null, () => false)
    if (local) storageOwner = createDesktopDrafts(() => scope.origin, () => {})
    return <ComposerPanel chat={port as Chat} running={false} guidanceQueue={guidanceQueue} desktopDrafts={storageOwner}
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
  const finish = async (result: SendSubmissionResult) => {
    if (result.kind === "unconfirmed") setFailure({
      kind: "submission-unconfirmed", sessionId: session, operationId: result.operationId, rejectionCode: result.rejectionCode,
    })
    acknowledge(result)
    await response
    flush()
    await vi.waitFor(() => expect(host.querySelector('[aria-label="正在发送"]')).toBeNull())
  }
  return {
    host,
    setBirth,
    send,
    storageOwner,
    select(id: string) {
      appStore.setState({ currentSessionId: id })
      setSelected(id)
      flush()
    },
    editorReady,
    finish,
    get draft() { return editor?.skillDraft },
    get handle() { return editor },
    async submit() {
      const button = host.querySelector<HTMLButtonElement>('button[aria-label="发送消息"]')
      expect(button?.disabled).toBe(false)
      button!.click()
      flush()
      await vi.waitFor(() => expect(send).toHaveBeenCalledOnce())
    },
    accept: () => finish({ kind: "accepted", operationId: 1, sessionId: newSession, navigated: true }),
  }
}

function desktopWindow() {
  // Only the device boundary is simulated. Every open gets a new composer,
  // owner and delivery state. The explicitly saved rows survive.
  const rows = new Map<string, storage.DesktopDraft>()
  vi.spyOn(storage, "readDesktopDrafts").mockImplementation(async () => structuredClone([...rows.values()]))
  const write = vi.spyOn(storage, "writeDesktopDraft").mockImplementation(async row => {
    expect(storage.validDesktopDraft(row, Date.now())).toBe(true)
    rows.set(row.scope, structuredClone(row))
  })
  vi.spyOn(storage, "removeDesktopDraft").mockImplementation(async key => { rows.delete(key) })
  Object.defineProperty(navigator, "locks", {
    configurable: true, value: { request: (_: string, __: unknown, grant: (lock: object) => Promise<void>) => grant({}) },
  })
  onTestFinished(() => { Reflect.deleteProperty(navigator, "locks") })
  vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("offline")))
  vi.stubGlobal("Image", class {
    naturalWidth = 1
    naturalHeight = 1
    async decode() {}
  })
  const exported = vi.spyOn(FileOperationsService, "saveFile").mockResolvedValue({ success: true, filename: "draft.json" })
  const click = (label: string) => {
    const button = [...document.querySelectorAll("button")].find(element =>
      element.getAttribute("aria-label") === label || element.textContent?.trim() === label)
    expect(button?.disabled, label).toBe(false)
    button!.click()
    flush()
  }
  const open = async (id = scope.sessionId) => {
    dispose?.()
    document.body.replaceChildren()
    appStore.setState({ ...appStore.getInitialState(), currentSessionId: id || null }, true)
    const composer = mountComposer(undefined, id || null, true)
    await composer.editorReady
    flush()
    const editor = composer.host.querySelector<HTMLElement & { editor: Editor }>("[data-composer-editor]")!.editor
    editor.view.setProps({ handleScrollToSelection: () => true })
    await vi.waitFor(() => {
      flush()
      expect(composer.storageOwner?.scopeFor(id, id ? scope.birthToken : undefined)).toBeTruthy()
    })
    const store = appStore.getState()
    return {
      ...composer,
      editor,
      fill(image = false) {
        expect(store.fillEmptyDraft(id, store.getInputState(id), {
          content: "Private import", attachments: image ? [photo] : [],
        })).toBe(true)
        flush()
      },
      async save() {
        click("在本机保存此草稿 24 小时")
        await vi.waitFor(() => expect(composer.host.textContent).toContain("已在本机保存 24 小时。"))
      },
      restore() {
        click("恢复已保存的草稿")
        expect(store.getInputState(id)).toMatchObject({ content: "Private import", protectedDraft: true })
      },
      async exportedDraft() {
        if (!id) {
          click("更多")
          await vi.waitFor(() => expect(document.querySelector('button[aria-label="草稿交接"]')).not.toBeNull())
        }
        click("草稿交接")
        await vi.waitFor(() => expect(document.body.textContent).toContain("导出 JSON"))
        click("导出 JSON")
        await vi.waitFor(() => expect(exported).toHaveBeenCalledOnce())
        return JSON.parse(String(exported.mock.calls[0][0].content))
      },
    }
  }
  return { rows, open, write, click }
}

describe.each(["before sending", "after response loss", "while awaiting a response"])("manual desktop copy (%s)", when => {
  let device: ReturnType<typeof desktopWindow>
  let source: Awaited<ReturnType<typeof device.open>>
  beforeEach(async () => {
    device = desktopWindow()
    source = await device.open()
    source.fill(when === "before sending")
  })
  it("keeps unconfirmed delivery read-only on transfer after restart", async () => {
    if (when !== "after response loss") await source.save()
    await source.submit()
    if (when !== "while awaiting a response") await source.finish({ kind: "unconfirmed", operationId: 1 })
    if (when === "after response loss") {
      expect(device.write).not.toHaveBeenCalled()
      await source.save()
    }
    const target = await device.open()
    target.restore()
    expect(target.host.querySelector<HTMLButtonElement>('[aria-label="发送消息"]')?.disabled).toBe(true)
    expect(target.host.textContent).toContain("尚未确认是否送达")
    const file = await target.exportedDraft()
    expect(file).toMatchObject({ text: "Private import", status: "unconfirmed" })
    expect(file.images).toHaveLength(when === "before sending" ? 1 : 0)
    expect(target.send).not.toHaveBeenCalled()
  })
})

it("preserves the manual desktop copy without sending when recording delivery fails", async () => {
  const device = desktopWindow()
  const source = await device.open()
  source.fill()
  await source.save()
  device.write.mockRejectedValueOnce(new Error("full"))
  device.click("发送消息")
  await vi.waitFor(() => expect(source.host.textContent).toContain("本机保存失败"))
  expect(source.send).not.toHaveBeenCalled()
  expect(appStore.getState().getInputState(scope.sessionId).content).toBe("Private import")
  const target = await device.open()
  target.restore()
  expect(await target.exportedDraft()).toMatchObject({ status: "draft" })
})

it("does not dispatch a manual desktop copy after session replacement during storage", async () => {
  const device = desktopWindow()
  const source = await device.open()
  source.fill()
  await source.save()
  let release!: () => void
  device.write.mockImplementationOnce(async row => {
    await new Promise<void>(resolve => { release = resolve })
    device.rows.set(row.scope, row)
  })
  device.click("发送消息")
  await vi.waitFor(() => expect(release).toBeDefined())
  expect(source.host.querySelector('[aria-label="正在发送"]')).not.toBeNull()
  source.setBirth("b".repeat(64))
  flush()
  release()
  await vi.waitFor(() => expect(source.host.querySelector('[aria-label="正在发送"]')).toBeNull())
  expect(source.send).not.toHaveBeenCalled()
  expect(source.host.textContent).not.toContain("Private import")
  const target = await device.open()
  target.restore()
  expect(await target.exportedDraft()).toMatchObject({ status: "draft" })
})

it("leaves review of a manual desktop copy confined to its original scope", async () => {
  const device = desktopWindow()
  const source = await device.open()
  source.fill()
  await source.save()
  const original = [...device.rows.values()][0]
  await source.submit()
  await source.finish({ kind: "unconfirmed", operationId: 1 })
  expect([...device.rows.values()]).toEqual([{ ...original, unconfirmed: true }])
  const other = await device.open("other")
  expect(other.host.textContent).not.toContain("恢复已保存的草稿")
  other.fill()
  expect(await other.exportedDraft()).toMatchObject({ status: "draft" })
})

it("guards a manual desktop copy when returning after a lost acknowledgement", async () => {
  const device = desktopWindow()
  const source = await device.open()
  source.fill()
  await source.save()
  await source.submit()
  await source.finish({ kind: "unconfirmed", operationId: 1 })
  const send = () => source.host.querySelector<HTMLButtonElement>('[aria-label="发送消息"]')
  expect(send()?.disabled).toBe(false)
  source.select("other")
  expect(source.host.textContent).not.toContain("Private import")
  source.select(scope.sessionId)
  expect(send()?.disabled).toBe(true)
  expect(source.host.textContent).toContain("作为新草稿继续编辑")
  expect(source.send).toHaveBeenCalledOnce()
  device.click("作为新草稿继续编辑")
  await vi.waitFor(() => expect(send()?.disabled).toBe(false))
  expect(await source.exportedDraft()).toMatchObject({ status: "draft" })
})

it("keeps the original first-image receipt check for a manual desktop copy", async () => {
  const device = desktopWindow()
  const source = await device.open("")
  source.fill(true)
  await source.save()
  const request = { id: crypto.randomUUID(), body: JSON.stringify({ message: "Private import", images: [photo] }) }
  source.send.mockImplementationOnce(async (_, opts) => {
    await opts?.prepareFirstImage?.(request)
    return { kind: "unconfirmed", operationId: 1 }
  })
  await source.submit()
  await vi.waitFor(() => expect(source.host.textContent).toContain("核对发送结果"))
  const original = [...device.rows.values()][0]
  expect(original.attempt).toMatchObject(request)
  expect(original.unconfirmed).toBeUndefined()
  const target = await device.open("")
  const check = vi.spyOn(apiClient, "post").mockResolvedValue({ status: "not_admitted" })
  device.click("核对发送结果")
  await vi.waitFor(() => expect(target.host.textContent).toContain("恢复已保存的草稿"))
  expect(check).toHaveBeenCalledWith("chat/recover", JSON.parse(request.body), { headers: { "Idempotency-Key": request.id } })
  expect(target.send).not.toHaveBeenCalled()
  expect([...device.rows.values()][0].attempt).toBeUndefined()
})

it("unlocks a restored manual desktop copy only on an explicit new draft decision", async () => {
  const device = desktopWindow()
  const source = await device.open()
  source.fill()
  await source.save()
  await source.submit()
  await source.finish({ kind: "unconfirmed", operationId: 2 })
  const target = await device.open()
  target.restore()
  device.click("作为新草稿继续编辑")
  expect(target.send).not.toHaveBeenCalled()
  await vi.waitFor(() => expect(target.host.querySelector<HTMLButtonElement>('[aria-label="发送消息"]')?.disabled).toBe(false))
  expect(await target.exportedDraft()).toMatchObject({ status: "draft" })
})

it("keeps a manual desktop copy locked while a new-draft decision is pending or fails", async () => {
  const device = desktopWindow()
  const source = await device.open()
  source.fill()
  await source.save()
  await source.submit()
  const target = await device.open()
  target.restore()
  let reject!: (error: Error) => void
  device.write.mockImplementationOnce(() => new Promise<void>((_, fail) => { reject = fail }))
  device.click("作为新草稿继续编辑")
  const send = () => target.host.querySelector<HTMLButtonElement>('[aria-label="发送消息"]')
  expect(send()?.disabled).toBe(true)
  expect([...target.host.querySelectorAll("button")].find(b => b.textContent === "作为新草稿继续编辑")?.disabled).toBe(true)
  reject(new Error("full"))
  await vi.waitFor(() => expect(target.host.textContent).toContain("本机保存失败"))
  expect(send()?.disabled).toBe(true)
  expect(target.send).not.toHaveBeenCalled()
  expect(await target.exportedDraft()).toMatchObject({ status: "unconfirmed" })
})

describe("restoring a cleared uncertain draft with editor history", () => {
  let device: ReturnType<typeof desktopWindow>
  let target: Awaited<ReturnType<typeof device.open>>
  const send = () => target.host.querySelector<HTMLButtonElement>('[aria-label="发送消息"]')
  const content = () => appStore.getState().getInputState(scope.sessionId).content
  beforeEach(async () => {
    device = desktopWindow()
    const source = await device.open()
    source.fill()
    await source.save()
    await source.submit()
    await source.finish({ kind: "unconfirmed", operationId: 1 })
    target = await device.open()
    target.restore()
    expect(send()?.disabled).toBe(true)
    target.editor.commands.clearContent()
    flush()
    expect(content()).toBe("")
    expect(device.rows.size).toBe(0)
  })
  it.each(["undo", "new text then shortcut"])("restores review with %s without re-saving the deleted row", async action => {
    const editor = target.editor
    if (action === "undo") expect(editor.commands.undo()).toBe(true)
    else {
      editor.commands.insertContent("New text")
      flush()
      expect(content()).toBe("New text")
      expect(send()?.disabled).toBe(false)
      const shortcut = () => {
        const key = new KeyboardEvent("keydown", { key: "z", code: "KeyZ", ctrlKey: true, bubbles: true, cancelable: true })
        editor.view.dom.dispatchEvent(key)
        expect(key.defaultPrevented).toBe(true)
        flush()
      }
      shortcut()
      if (!content()) shortcut()
    }
    flush()
    expect(content()).toBe("Private import")
    expect(send()?.disabled).toBe(true)
    expect(device.rows.size).toBe(0)
    expect(target.send).not.toHaveBeenCalled()
    expect(await target.exportedDraft()).toMatchObject({ text: "Private import", status: "unconfirmed" })
  })
  it("permits a separate draft after redoing the deletion", async () => {
    expect(target.editor.commands.undo()).toBe(true)
    flush()
    expect(send()?.disabled).toBe(true)
    expect(target.editor.commands.redo()).toBe(true)
    flush()
    expect(content()).toBe("")
    target.editor.commands.insertContent("Different draft")
    flush()
    expect(send()?.disabled).toBe(false)
    expect(await target.exportedDraft()).toMatchObject({ text: "Different draft", status: "draft" })
    expect(device.rows.size).toBe(0)
  })
  it("continues to guard the same text in the same editor, including request-equivalent whitespace", async () => {
    target.editor.commands.insertContent("  Private import ")
    flush()
    expect(content().trim()).toBe("Private import")
    expect(send()?.disabled).toBe(true)
    expect(await target.exportedDraft()).toMatchObject({ status: "unconfirmed" })
    expect(device.rows.size).toBe(0)
  })
  it("keeps the new-draft decision when revisiting a reviewed history item", async () => {
    expect(target.editor.commands.undo()).toBe(true)
    flush()
    expect(target.host.textContent).toContain("尚未确认是否送达")
    device.click("作为新草稿继续编辑")
    await vi.waitFor(() => expect(send()?.disabled).toBe(false))
    expect(target.editor.commands.redo()).toBe(true)
    flush()
    expect(target.editor.commands.undo()).toBe(true)
    flush()
    expect(content()).toBe("Private import")
    expect(send()?.disabled).toBe(false)
    expect(device.rows.size).toBe(0)
    expect(target.send).not.toHaveBeenCalled()
  })
})

it.each(["cleared", "deleted"])("guards the shared New Session input when the pending copy is %s", async how => {
  const device = desktopWindow()
  const source = await device.open("")
  source.fill()
  await source.save()
  await source.submit()
  await source.finish({ kind: "unconfirmed", operationId: 1 })
  const target = how === "cleared" ? await device.open("") : source
  const owner = target.storageOwner!
  const scope = owner.scopeFor("")!
  const pending = () => owner.needsReview(scope)
  const send = () => target.host.querySelector<HTMLButtonElement>('[aria-label="发送消息"]')
  if (how === "cleared") {
    target.restore()
    expect(pending()).toBe(true)
    target.editor.commands.clearContent()
    flush()
  } else {
    device.click("删除本机副本")
    expect(appStore.getState().getInputState("").content).toBe("Private import")
  }
  expect(device.rows.size).toBe(0)
  expect(pending()).toBe(true)
  expect(send()?.disabled).toBe(true)
  const fill = (text: string) => {
    appStore.getState().setInputContent("", text)
    flush()
  }
  fill("Separate draft")
  expect(pending()).toBe(false)
  expect(send()?.disabled).toBe(false)
  fill("Private import")
  expect(pending()).toBe(true)
  expect(send()?.disabled).toBe(true)
  device.click("作为新草稿继续编辑")
  await vi.waitFor(() => expect(send()?.disabled).toBe(false))
  expect(pending()).toBe(false)
  expect(device.rows.size).toBe(0)
  expect(source.send).toHaveBeenCalledOnce()
})

it.each(["edited then deleted", "erased in stages", "restored then erased"])("guards the original delivery when %s", async how => {
  const device = desktopWindow()
  const source = await device.open("")
  source.fill()
  await source.save()
  await source.submit()
  await source.finish({ kind: "unconfirmed", operationId: 1 })
  const target = how === "restored then erased" ? await device.open("") : source
  if (target !== source) target.restore()
  const owner = target.storageOwner!
  const scope = owner.scopeFor("")!
  const change = (content: string) => {
    appStore.getState().setInputContent("", content)
    flush()
  }
  change("P")
  if (how === "edited then deleted") device.click("删除本机副本")
  else change("")
  expect(device.rows.size).toBe(0)
  change("Private import")
  expect(owner.needsReview(scope)).toBe(true)
  expect(target.host.querySelector<HTMLButtonElement>('[aria-label="发送消息"]')?.disabled).toBe(true)
  expect(await target.exportedDraft()).toMatchObject({ status: "unconfirmed" })
})

it("keeps deletion retry visible without clearing the delivery decision", async () => {
  const device = desktopWindow()
  const source = await device.open("")
  source.fill()
  await source.save()
  await source.submit()
  await source.finish({ kind: "unconfirmed", operationId: 1 })
  vi.mocked(storage.removeDesktopDraft).mockRejectedValueOnce(new Error("locked"))
  device.click("删除本机副本")
  await vi.waitFor(() => expect(source.host.textContent).toContain("未能删除本机副本"))
  expect(device.rows.size).toBe(1)
  const decision = () => [...source.host.querySelectorAll("button")].find(button => button.textContent === "作为新草稿继续编辑")
  expect(decision()?.disabled).toBe(true)
  device.click("删除本机副本")
  await vi.waitFor(() => expect(decision()?.disabled).toBe(false))
  expect(device.rows.size).toBe(0)
  expect(source.host.querySelector<HTMLButtonElement>('[aria-label="发送消息"]')?.disabled).toBe(true)
  expect(source.send).toHaveBeenCalledOnce()
})

it("leaves a manual desktop copy editable on a definite refusal", async () => {
  const device = desktopWindow()
  const source = await device.open()
  source.fill()
  await source.save()
  await source.submit()
  await source.finish({ kind: "unconfirmed", operationId: 2, rejectionCode: "session_project_running_conflict" })
  const target = await device.open()
  target.restore()
  expect(await target.exportedDraft()).toMatchObject({ status: "draft" })
})

it.each(["accepted", "unconfirmed"] as const)("preserves a manual desktop copy behind a recalled submission (%s)", async kind => {
  const device = desktopWindow()
  const source = await device.open()
  source.fill()
  await source.save()
  device.click("Recall")
  expect(appStore.getState().getInputState(scope.sessionId).content).toBe("sent earlier")
  await source.submit()
  expect(source.send.mock.calls[0][0]).toBe("sent earlier")
  await source.finish(kind === "accepted"
    ? { kind, operationId: 1, sessionId: scope.sessionId, navigated: false }
    : { kind, operationId: 1 })
  const target = await device.open()
  target.restore()
  expect(await target.exportedDraft()).toMatchObject({ status: "draft", text: "Private import" })
})

it("does not attribute a lost recall receipt to the original after returning from history", async () => {
  const device = desktopWindow()
  const source = await device.open()
  source.fill()
  await source.save()
  device.click("Recall")
  await source.submit()
  await source.finish({ kind: "unconfirmed", operationId: 1 })
  device.click("Restore")
  expect(await source.exportedDraft()).toMatchObject({ status: "draft", text: "Private import" })
})

it("guards an unresolved original when a different recall displaced the retry", async () => {
  const device = desktopWindow()
  const source = await device.open()
  source.fill()
  await source.save()
  await source.submit()
  await source.finish({ kind: "unconfirmed", operationId: 1 })
  device.click("Recall")
  source.send.mockResolvedValueOnce({ kind: "unconfirmed", operationId: 2 })
  device.click("发送消息")
  await vi.waitFor(() => expect(source.send).toHaveBeenCalledTimes(2))
  await vi.waitFor(() => expect(source.host.querySelector('[aria-label="正在发送"]')).toBeNull())
  device.click("Restore")
  expect(appStore.getState().getInputState(scope.sessionId).content).toBe("Private import")
  expect(source.host.querySelector<HTMLButtonElement>('[aria-label="发送消息"]')?.disabled).toBe(true)
  expect(await source.exportedDraft()).toMatchObject({ status: "unconfirmed", text: "Private import" })
})

it("requires review before converting unresolved text into a first-image request", async () => {
  const device = desktopWindow()
  const source = await device.open("")
  source.fill()
  await source.save()
  await source.submit()
  await source.finish({ kind: "unconfirmed", operationId: 1 })
  appStore.getState().setAttachments("", [photo])
  flush()
  expect(source.host.querySelector<HTMLButtonElement>('[aria-label="发送消息"]')?.disabled).toBe(true)
  await vi.waitFor(() => expect([...source.host.querySelectorAll("button")]
    .find(button => button.textContent === "作为新草稿继续编辑")?.disabled).toBe(false))
  device.click("作为新草稿继续编辑")
  await vi.waitFor(() => expect(source.host.querySelector<HTMLButtonElement>('[aria-label="发送消息"]')?.disabled).toBe(false))
  expect(source.send).toHaveBeenCalledOnce()
  expect([...device.rows.values()][0].unconfirmed).toBeUndefined()
})

it.each(["before", "after"])("keeps a manual desktop copy marked through edits and undo %s response loss", async when => {
  const device = desktopWindow()
  const source = await device.open()
  source.fill()
  await source.save()
  await source.submit()
  const lose = () => source.finish({ kind: "unconfirmed", operationId: 2 })
  if (when === "after") await lose()
  const editor = source.editor
  editor.commands.setTextSelection(editor.state.doc.content.size - 1)
  editor.commands.insertContent(" changed")
  flush()
  expect([...device.rows.values()][0].content).toBe("Private import changed")
  expect(editor.commands.undo()).toBe(true)
  flush()
  expect([...device.rows.values()][0].content).toBe("Private import")
  if (when === "before") await lose()
  const target = await device.open()
  target.restore()
  expect(await target.exportedDraft()).toMatchObject({ status: "unconfirmed", text: "Private import" })
})

it("retires the saved notice between a native deletion and persistence of its editor transaction", async () => {
  vi.spyOn(navigator, "userAgent", "get").mockReturnValue("Mozilla/5.0 (Linux; Android 14) Chrome/130.0 Mobile")
  const device = desktopWindow()
  const source = await device.open()
  source.fill()
  await source.save()
  await source.submit()
  await source.finish({ kind: "unconfirmed", operationId: 2 })
  const editor = source.editor
  editor.commands.setTextSelection(editor.state.doc.content.size - 1)
  editor.commands.insertContent("x")
  flush()
  const saved = () => source.host.textContent?.includes("已在本机保存 24 小时。")
  const guarded = () => !window.dispatchEvent(new Event("beforeunload", { cancelable: true }))
  await vi.waitFor(() => expect(saved()).toBe(true))
  expect([...device.rows.values()][0]).toMatchObject({ content: "Private importx", unconfirmed: true })
  expect(guarded()).toBe(false)

  let release!: () => void
  const commit = new Promise<void>(resolve => { release = resolve })
  device.write.mockImplementationOnce(async row => {
    await commit
    device.rows.set(row.scope, structuredClone(row))
  })
  try {
    // Inspect the real gap synchronously, before MutationObserver can deliver
    // the DOM edit. Android defers that transaction for backward deletion.
    const dom = editor.view.dom
    const textNode = dom.querySelector("p")!.firstChild!
    const deletion = { bubbles: true, inputType: "deleteContentBackward" }
    dom.dispatchEvent(new InputEvent("beforeinput", deletion))
    textNode.textContent = "Private import"
    dom.dispatchEvent(new InputEvent("input", deletion))
    flush()
    expect(saved()).toBe(false)
    expect(guarded()).toBe(true)
    expect(appStore.getState().getInputState(scope.sessionId).content).toBe("Private importx")
    await vi.waitFor(() => {
      flush()
      expect(appStore.getState().getInputState(scope.sessionId).content).toBe("Private import")
    })
    expect([...device.rows.values()][0].content).toBe("Private importx")
    expect(saved()).toBe(false)
    expect(guarded()).toBe(true)
  } finally { release() }
  await vi.waitFor(() => expect(saved()).toBe(true))
  expect(guarded()).toBe(false)
  expect(source.send).toHaveBeenCalledOnce()
  const target = await device.open()
  target.restore()
  expect(await target.exportedDraft()).toMatchObject({ status: "unconfirmed", text: "Private import" })
})

it("releases the pending notice when the DOM edit is reversed without a document transaction", async () => {
  vi.spyOn(navigator, "userAgent", "get").mockReturnValue("Mozilla/5.0 (Linux; Android 14) Chrome/130.0 Mobile")
  const device = desktopWindow()
  const source = await device.open()
  source.fill()
  await source.save()
  const dom = source.editor.view.dom
  const textNode = dom.querySelector("p")!.firstChild!
  const before = device.write.mock.calls.length
  const edit = (inputType: string, content: string) => {
    dom.dispatchEvent(new InputEvent("beforeinput", { inputType, bubbles: true }))
    textNode.textContent = content
    dom.dispatchEvent(new InputEvent("input", { inputType, bubbles: true }))
    flush()
  }
  const saved = () => source.host.textContent?.includes("已在本机保存 24 小时。")
  const send = () => source.host.querySelector<HTMLButtonElement>('[aria-label="发送消息"]')!.disabled
  edit("deleteContentBackward", "Private impor")
  edit("deleteContentBackward", "Private impo")
  expect(saved()).toBe(false)
  expect(send()).toBe(true)
  edit("insertText", "Private import")
  expect(saved()).toBe(true)
  expect(send()).toBe(false)
  expect(device.write).toHaveBeenCalledTimes(before)
  expect(window.dispatchEvent(new Event("beforeunload", { cancelable: true }))).toBe(true)
})

it("saves an Android deletion to its original session even if it is closed immediately", async () => {
  vi.spyOn(navigator, "userAgent", "get").mockReturnValue("Mozilla/5.0 (Linux; Android 14) Chrome/130.0 Mobile")
  const device = desktopWindow()
  const source = await device.open()
  source.fill()
  await source.save()
  const editor = source.editor
  editor.commands.setTextSelection(editor.state.doc.content.size - 1)
  editor.commands.insertContent("x")
  await vi.waitFor(() => {
    flush()
    expect([...device.rows.values()][0].content).toBe("Private importx")
    expect(source.host.textContent).toContain("已在本机保存 24 小时。")
  })
  const dom = editor.view.dom
  const deletion = { bubbles: true, inputType: "deleteContentBackward" }
  dom.dispatchEvent(new InputEvent("beforeinput", deletion))
  // ProseMirror detects the browser at module load. Arm its real deferred
  // read as Android does, even in a non-Android DOM test environment.
  const view = editor.view as typeof editor.view & { domObserver: { flushSoon(): void } }
  view.domObserver.flushSoon()
  dom.querySelector("p")!.firstChild!.textContent = "Private import"
  dom.dispatchEvent(new InputEvent("input", deletion))
  flush()
  source.select("other")
  expect(editor.isDestroyed).toBe(true)
  expect(appStore.getState().getInputState("other").content).toBe("")
  source.select(scope.sessionId)
  await vi.waitFor(() => {
    flush()
    expect(source.host.textContent).toContain("已在本机保存 24 小时。")
    expect(appStore.getState().getInputState(scope.sessionId).content).toBe("Private import")
    expect([...device.rows.values()].map(row => row.content)).toEqual(["Private import"])
  })
  expect(source.send).not.toHaveBeenCalled()
})

it("does not force a deletion while Android is composing", async () => {
  vi.spyOn(navigator, "userAgent", "get").mockReturnValue("Mozilla/5.0 (Linux; Android 14) Chrome/130.0 Mobile")
  const device = desktopWindow()
  const source = await device.open()
  source.fill()
  await source.save()
  const view = source.editor.view as typeof source.editor.view & { domObserver: { forceFlush(): void } }
  const force = vi.spyOn(view.domObserver, "forceFlush")
  const deletion = { bubbles: true, inputType: "deleteContentBackward", isComposing: true }
  const line = view.dom.querySelector("p")!.firstChild!
  view.dom.dispatchEvent(new InputEvent("beforeinput", deletion))
  line.textContent = "Private impor"
  view.dom.dispatchEvent(new InputEvent("input", deletion))
  expect(force).not.toHaveBeenCalled()
  expect(source.send).not.toHaveBeenCalled()
  line.textContent = "Private import"
})

it("does not clear older uncertainty on a subsequent refusal of a manual desktop copy", async () => {
  const device = desktopWindow()
  const source = await device.open()
  source.fill()
  await source.save()
  await source.submit()
  await source.finish({ kind: "unconfirmed", operationId: 1 })
  source.send.mockResolvedValueOnce({ kind: "unconfirmed", operationId: 2, rejectionCode: "session_project_running_conflict" })
  device.click("发送消息")
  await vi.waitFor(() => expect(source.send).toHaveBeenCalledTimes(2))
  await vi.waitFor(() => expect(source.host.querySelector('[aria-label="正在发送"]')).toBeNull())
  expect(source.host.querySelector<HTMLButtonElement>('[aria-label="发送消息"]')?.disabled).toBe(true)
  const target = await device.open()
  target.restore()
  expect(await target.exportedDraft()).toMatchObject({ status: "unconfirmed" })
})

it("does not transfer an old receipt to a fresh manual desktop copy after clearing", async () => {
  const device = desktopWindow()
  const source = await device.open()
  source.fill()
  await source.save()
  await source.submit()
  await source.finish({ kind: "unconfirmed", operationId: 1 })
  source.editor.commands.clearContent()
  flush()
  expect(device.rows.size).toBe(0)
  source.fill()
  appStore.getState().setInputContent(scope.sessionId, "Different draft")
  flush()
  await source.save()
  expect([...device.rows.values()][0].content).toBe("Different draft")
  expect([...device.rows.values()][0].unconfirmed).toBeUndefined()
  expect(await source.exportedDraft()).toMatchObject({ text: "Different draft", status: "draft" })
})

it.each(["before", "after"])("does not transfer a receipt after clearing the manual desktop copy %s it was restored", async when => {
  const device = desktopWindow()
  const source = await device.open()
  source.fill()
  await source.save()
  await source.submit()
  const target = when === "before" ? source : await device.open()
  if (when === "after") target.restore()
  target.editor.commands.clearContent()
  flush()
  expect(device.rows.size).toBe(0)
  target.fill()
  appStore.getState().setInputContent(scope.sessionId, "Only this draft")
  flush()
  if (when === "before") await source.finish({ kind: "unconfirmed", operationId: 1 })
  await target.save()
  expect([...device.rows.values()][0].unconfirmed).toBeUndefined()
  expect(await target.exportedDraft()).toMatchObject({ text: "Only this draft", status: "draft" })
})

it("leaves a deleted manual desktop copy deleted on subsequent edits", async () => {
  const device = desktopWindow()
  const source = await device.open()
  source.fill()
  await source.save()
  await source.submit()
  await source.finish({ kind: "unconfirmed", operationId: 1 })
  device.click("删除本机副本")
  expect(device.rows.size).toBe(0)
  source.editor.commands.clearContent()
  flush()
  source.fill()
  appStore.getState().setInputContent(scope.sessionId, "Only this draft")
  flush()
  expect(device.rows.size).toBe(0)
  expect(await source.exportedDraft()).toMatchObject({ text: "Only this draft", status: "draft" })
})

it.each([true, false])("settles a manual desktop copy without clearing later edits (edited=%s)", async edited => {
  const device = desktopWindow()
  const source = await device.open()
  source.fill()
  await source.save()
  await source.submit()
  if (edited) {
    appStore.getState().setInputContent(scope.sessionId, "Replacement")
    flush()
  }
  await source.finish({ kind: "accepted", operationId: 1, sessionId: scope.sessionId, navigated: false })
  if (edited) {
    expect([...device.rows.values()]).toMatchObject([{ content: "Replacement" }])
    expect([...device.rows.values()][0].unconfirmed).toBeUndefined()
    expect(appStore.getState().getInputState(scope.sessionId).content).toBe("Replacement")
  } else expect(device.rows.size).toBe(0)
})

async function mountPrivateDraft() {
  const id = scope.sessionId
  vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("offline")))
  appStore.setState({ currentSessionId: id })
  const composer = mountComposer(undefined, id)
  await composer.editorReady
  const store = appStore.getState()
  const input = () => store.getInputState(id)
  const editor = composer.host.querySelector<HTMLElement & { editor: Editor }>("[data-composer-editor]")!.editor
  editor.view.setProps({ handleScrollToSelection: () => true })
  const clear = () => {
    editor.commands.clearContent()
    flush()
    expect(input().content).toBe("")
  }
  const click = (action: string) => {
    const button = composer.host.querySelector<HTMLButtonElement>(`[data-${action}]`)!
    expect(button.disabled).toBe(false)
    button.click()
    flush()
  }
  return { composer, input, editor, clear, click }
}

describe.each(["side quote", "imported text", "imported image"])("%s", source => {
  afterEach(() => { vi.useRealTimers() })

  async function openProtectedDraft() {
    const prediction = vi.spyOn(apiClient, "postOnce").mockResolvedValue({})
    setDraftCompletionEnabled(true)
    const fixture = await mountPrivateDraft()
    const { composer, editor, input } = fixture
    vi.useFakeTimers()
    editor.view.focus()
    const store = appStore.getState()
    const before = input()
    const content = source === "side quote" ? "> private" : "private imported text"
    const attachments = source === "imported image" ? [photo] : []
    if (source === "side quote") {
      expect(store.setInputContentIfRevision(scope.sessionId, before.contentRevision, content, { protect: before })).toBe(true)
    } else {
      expect(store.fillEmptyDraft(scope.sessionId, before, { content, attachments })).toBe(true)
    }
    flush()
    const draft = { content, attachments, protectedDraft: true }
    expect(input()).toMatchObject(draft)
    expect(editor.getText()).toBe(content)
    const expectPrivate = async () => {
      await vi.advanceTimersByTimeAsync(750)
      window.dispatchEvent(new Event("pagehide"))
      expect(readComposerDraft(scope)).toBeUndefined()
      expect(prediction).not.toHaveBeenCalled()
      expect(composer.send).not.toHaveBeenCalled()
    }
    return { ...fixture, prediction, draft, expectPrivate }
  }

  it("restores protection with editor undo and permits later ordinary input after redo", async () => {
    const { editor, input, clear, prediction, draft, expectPrivate } = await openProtectedDraft()
    await expectPrivate()
    clear()
    expect(editor.commands.undo()).toBe(true)
    flush()
    expect(input()).toMatchObject(draft)
    editor.commands.setTextSelection(editor.state.doc.content.size - 1)
    await expectPrivate()
    expect(editor.commands.redo()).toBe(true)
    flush()
    expect(input().content).toBe("")
    if (draft.attachments.length) {
      expect(input().protectedDraft).toBe(true)
      appStore.getState().setAttachments(scope.sessionId, [])
      flush()
    }
    editor.commands.insertContent("ordinary again")
    flush()
    expect(input().protectedDraft).toBeUndefined()
    await vi.advanceTimersByTimeAsync(750)
    expect(prediction).toHaveBeenCalledExactlyOnceWith("chat/draft-completion",
      expect.objectContaining({ draft: "ordinary again" }), expect.anything())
    window.dispatchEvent(new Event("pagehide"))
    expect(readComposerDraft(scope)).toBe("ordinary again")
  })

  it("keeps a protected original behind a cleared history selection out of automatic recovery", async () => {
    const { input, clear, click, draft, expectPrivate } = await openProtectedDraft()
    click("recall")
    expect(input().content).toBe("sent earlier")
    clear()
    await expectPrivate()
    click("restore")
    expect(input()).toMatchObject(draft)
    await expectPrivate()
  })

  it.each([false, true])("never restores a previous actor from undo history, cleared=%s", async cleared => {
    const { input, composer, editor, draft, clear, expectPrivate } = await openProtectedDraft()
    if (cleared) clear()
    composer.setBirth(undefined)
    flush()
    expect(input()).toMatchObject({ content: cleared ? "" : draft.content, attachments: draft.attachments })
    expect(editor.isDestroyed).toBe(false)
    const replacement = { ...scope, birthToken: "b".repeat(64) }
    composer.setBirth(replacement.birthToken)
    flush()
    expect(input()).toMatchObject({ content: "", attachments: [] })
    const fresh = composer.host.querySelector<HTMLElement & { editor: Editor }>("[data-composer-editor]")!.editor
    expect(fresh).not.toBe(editor)
    expect(fresh.commands.undo()).toBe(false)
    expect(input().content).toBe("")
    await expectPrivate()
    expect(readComposerDraft(replacement)).toBeUndefined()
  })
})

it("protects redo after undoing a side quote, including a link", async () => {
  const { editor, input } = await mountPrivateDraft()
  const content = "> private https://private.invalid/path"
  expect(appStore.getState().setInputContentIfRevision(scope.sessionId, input().contentRevision, content,
    { protect: input() })).toBe(true)
  flush()
  expect(editor.commands.undo()).toBe(true)
  flush()
  expect(input().content).toBe("")
  expect(editor.commands.redo()).toBe(true)
  flush()
  expect(input()).toMatchObject({ content, protectedDraft: true })
})

it("undoing a quote restores the ordinary original, and redo protects the quote again", async () => {
  const { input, editor } = await mountPrivateDraft()
  const store = appStore.getState()
  store.setInputContent(scope.sessionId, "ordinary")
  flush()
  const content = "ordinary\n\n> private"
  expect(store.setInputContentIfRevision(scope.sessionId, input().contentRevision, content, { protect: input() })).toBe(true)
  flush()
  expect(editor.commands.undo()).toBe(true)
  flush()
  expect(input().content).toBe("ordinary")
  window.dispatchEvent(new Event("pagehide"))
  expect(readComposerDraft(scope)).toBe("ordinary")
  expect(editor.commands.redo()).toBe(true)
  flush()
  expect(input()).toMatchObject({ content, protectedDraft: true })
  window.dispatchEvent(new Event("pagehide"))
  expect(readComposerDraft(scope)).toBeUndefined()
})

it("keeps an ordinary original recoverable through recall and clearing the visible edit", async () => {
  const { input, clear, click } = await mountPrivateDraft()
  appStore.getState().setInputContent(scope.sessionId, "ordinary")
  flush()
  click("recall")
  clear()
  window.dispatchEvent(new Event("pagehide"))
  expect(readComposerDraft(scope)).toBe("ordinary")
  click("restore")
  expect(input().content).toBe("ordinary")
  expect(input().protectedDraft).toBeUndefined()
})

it("does not detach a recalled draft when asked to insert a side answer", async () => {
  const { composer, input, click } = await mountPrivateDraft()
  appStore.getState().setInputContent(scope.sessionId, "ordinary")
  flush()
  click("recall")
  expect(composer.handle!.canQuoteToMain(scope.sessionId)).toBe(false)
  expect(input().content).toBe("sent earlier")
  click("restore")
  expect(input().content).toBe("ordinary")
  expect(composer.handle!.canQuoteToMain(scope.sessionId)).toBe(true)
})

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
