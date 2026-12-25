import { createSignal, createStore, flush, markRaw, Show } from "solid-js"
import { render, type ComponentProps } from "@solidjs/web"
import { closeHistory } from "@tiptap/pm/history"
import type { Editor } from "@tiptap/core"
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest"
import { composerText } from "@/lib/composer/composerDocument"
import { createDraftCompletion, type RequestDraftCompletion } from "@services/chat/draftCompletion"
import { ComposerEditor, type ComposerInputHandle, type ComposerFocusSnapshot, type FileSuggestion } from "./ComposerEditor"

type EditorProps = ComponentProps<typeof ComposerEditor>
type EditorElement = HTMLDivElement & { editor: Editor }

const mounts: Array<() => void> = []

beforeAll(() => {
  HTMLElement.prototype.scrollIntoView = vi.fn()
  Range.prototype.getClientRects = vi.fn(() => [] as unknown as DOMRectList)
  Range.prototype.getBoundingClientRect = vi.fn(() => new DOMRect())
})

afterEach(() => {
  for (const dispose of mounts.splice(0)) dispose()
  document.body.replaceChildren()
})

function mount(overrides: Partial<EditorProps> = {}) {
  const host = document.body.appendChild(document.createElement("div"))
  let handle: ComposerInputHandle | null = null
  const props: EditorProps = {
    id: "composer-test", value: "", label: "Messages", title: "Enter", placeholder: "Message",
    busy: false, mentionsEnabled: true, mentionScope: "/workspace", onChange: vi.fn(), onSubmit: vi.fn(),
    onAddFiles: vi.fn(), onSuggestionChange: vi.fn(), ...overrides,
    inputRef: (next) => { handle = next },
  }
  const scopedProps = (updates: Partial<EditorProps>) => {
    const combined = { ...props, ...updates }
    if (combined.focusSnapshot) markRaw(combined.focusSnapshot)
    return combined
  }
  const [scope, setScope] = createSignal(createStore(scopedProps({})))
  mounts.push(render(() =>
    <Show when={scope()} keyed>{([current]) => <ComposerEditor {...current} />}</Show>, host))
  flush()

  const input = () => host.querySelector<EditorElement>("[data-composer-editor]")!
  const range = document.createRange()
  range.selectNodeContents(input())
  window.getSelection()?.removeAllRanges()
  window.getSelection()?.addRange(range)
  return {
    host, props,
    get input() { return input() },
    get editor() { return input().editor },
    focus: () => handle!.focus(),
    insertFiles: (paths: string[]) => handle!.insertFiles(paths, { left: 10, top: 10 }),
    render: (updates: Partial<EditorProps>) => {
      const [, setCurrent] = scope()
      setCurrent((draft) => { Object.assign(draft, scopedProps(updates)) })
      flush()
    },
    remount: (updates: Partial<EditorProps>) => {
      setScope(createStore(scopedProps(updates)))
      flush()
    },
  }
}

function paste(input: HTMLElement, text: string, files: File[] = []) {
  const event = new Event("paste", { bubbles: true, cancelable: true })
  Object.defineProperty(event, "clipboardData", { value: {
    files,
    getData: (type: string) => type === "text/plain" ? text : '<span data-type="mention" data-id="forged">bad</span>',
  } })
  input.dispatchEvent(event)
  return event
}

function enter(element: HTMLElement, options: KeyboardEventInit = {}) {
  const event = new KeyboardEvent("keydown", { key: "Enter", keyCode: 13, bubbles: true, cancelable: true, ...options })
  element.dispatchEvent(event)
  flush()
  return event
}

describe("composer Enter shortcuts", () => {
  it.each([{ isComposing: true }, { keyCode: 229 }])("leaves composing Enter and its modifiers to the IME: %j", (ime) => {
    const view = mount({ value: "保留这条消息" })
    for (const keys of [{}, { ctrlKey: true }, { metaKey: true }]) {
      expect(enter(view.input, { ...ime, ...keys }).defaultPrevented).toBe(false)
    }
    expect(view.props.onSubmit).not.toHaveBeenCalled()
    expect(composerText(view.editor.state.doc)).toBe("保留这条消息")
  })

  it.each([{}, { ctrlKey: true }, { metaKey: true }])("submits exactly once for Enter with %j", (modifiers) => {
    const view = mount({ value: "保留这条消息" })
    expect(enter(view.input, modifiers).defaultPrevented).toBe(true)
    expect(view.props.onSubmit).toHaveBeenCalledOnce()
  })

  it.each([{}, { ctrlKey: true }, { metaKey: true }])("inserts one newline on Shift+Enter with %j", (modifiers) => {
    const view = mount({ value: "one" })
    view.editor.commands.setTextSelection(4)
    expect(enter(view.input, { ...modifiers, shiftKey: true }).defaultPrevented).toBe(true)
    view.editor.commands.insertContent("two")
    expect(composerText(view.editor.state.doc)).toBe("one\ntwo")
    expect(view.props.onSubmit).not.toHaveBeenCalled()
  })
})

describe("Tiptap composer integration", () => {
  it("aborts an outdated prediction and discards its result even if the request finishes", async () => {
    vi.useFakeTimers()
    try {
      let resolveOld: (suffix: string) => void = () => {}
      const oldResponse = new Promise<string>((resolve) => { resolveOld = resolve })
      const request = vi.fn<RequestDraftCompletion>()
        .mockReturnValueOnce(oldResponse)
        .mockResolvedValueOnce(" the results.")
      const view = mount({ value: "Check", draftCompletion: createDraftCompletion(request) })
      view.focus()
      view.editor.commands.setTextSelection(view.editor.state.doc.content.size - 1)
      await vi.advanceTimersByTimeAsync(700)
      expect(request.mock.calls[0][0]).toBe("Check")

      view.editor.commands.insertContent(" and compare")
      expect(request.mock.calls[0][1].aborted).toBe(true)
      resolveOld(" the old data.")
      await oldResponse
      expect(view.input.querySelector("[data-draft-completion]")).toBeNull()

      await vi.advanceTimersByTimeAsync(700)
      expect(view.input.querySelector("[data-draft-completion]")?.textContent).toBe(" the results.")
      expect(composerText(view.editor.state.doc)).toBe("Check and compare")
      const escape = new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true })
      view.input.dispatchEvent(escape)
      expect(view.input.querySelector("[data-draft-completion]")).toBeNull()
      await vi.advanceTimersByTimeAsync(700)
      expect(request).toHaveBeenCalledTimes(2)
    } finally {
      vi.useRealTimers()
    }
  })

  it("tolerates a destroyed editor during a restored pane remount", () => {
    const focusSnapshot = { current: null as ComposerFocusSnapshot }
    const view = mount({ value: "retained draft", focusSnapshot })
    view.editor.destroy()
    expect(() => view.focus()).not.toThrow()
    expect(() => view.render({ busy: true, mentionScope: "/restored", label: "Restored messages" })).not.toThrow()
    expect(view.host.querySelector('[data-composer-editor]')?.textContent).toBe("retained draft")
    expect(view.props.onChange).not.toHaveBeenCalled()
  })
  it("inserts a selected atomic reference at the caret and leaves the suffix intact", async () => {
    let suggestion: FileSuggestion | null = null
    const view = mount({ value: "before @do suffix", onSuggestionChange: (next) => { suggestion = next } })
    view.editor.commands.setTextSelection(11)
    await Promise.resolve()
    expect((suggestion as FileSuggestion | null)?.query).toBe("do")
    suggestion!.pick("docs/设计 @ file (2).md")
    await Promise.resolve()
    expect(view.input.querySelector('[data-type="mention"]')?.textContent).toBe("@docs/设计 @ file (2).md")
    expect(composerText(view.editor.state.doc)).toBe("before @docs/设计 @ file (2).md suffix")
    expect(view.props.onChange).toHaveBeenLastCalledWith("before @docs/设计 @ file (2).md suffix")
    expect(view.props.onSubmit).not.toHaveBeenCalled()
  })
  it("does not publish formatting-only link transactions as new plaintext drafts", () => {
    const view = mount({ value: "https://example.com/guide" })
    view.editor.commands.selectAll()
    for (let index = 0; index < 3; index += 1) {
      view.editor.commands.unsetLink()
      view.editor.commands.setLink({ href: "https://example.com/guide" })
    }
    expect(composerText(view.editor.state.doc)).toBe("https://example.com/guide")
    expect(view.props.onChange).not.toHaveBeenCalled()
  })
  it("publishes an explicitly selected reference even when its plaintext is unchanged", async () => {
    let suggestion: FileSuggestion | null = null
    const text = "@README.md "
    const view = mount({ value: text, onSuggestionChange: (next) => { suggestion = next } })
    view.editor.commands.setTextSelection(11)
    await Promise.resolve()
    expect((suggestion as FileSuggestion | null)?.query).toBe("README.md")
    suggestion!.pick("README.md")
    await Promise.resolve()
    expect(view.input.querySelector('[data-type="mention"]')?.textContent).toBe("@README.md")
    expect(composerText(view.editor.state.doc)).toBe(text)
    expect(view.props.onChange).toHaveBeenCalledExactlyOnceWith(text)
  })
  it("keeps editor options stable during controlled draft acknowledgements and busy updates", () => {
    const view = mount({ value: "one" })
    const configure = vi.spyOn(view.editor, "setOptions")
    view.editor.commands.setTextSelection(4)
    view.editor.commands.insertContent(" two")
    const selection = view.editor.state.selection.from
    view.render({ value: "one two", busy: true })
    expect(configure).not.toHaveBeenCalled()
    expect(view.editor.state.selection.from).toBe(selection)
    expect(view.input.getAttribute("aria-busy")).toBe("true")
  })
  it("publishes distinct A-to-B-to-A text edits even before the controlled value rerenders", () => {
    const first = "https://example.com/a"
    const second = "https://example.com/b"
    const view = mount({ value: first })
    view.editor.commands.setContent({ type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: second }] }] })
    view.editor.commands.setContent({ type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: first }] }] })
    expect(view.props.onChange).toHaveBeenNthCalledWith(1, second)
    expect(view.props.onChange).toHaveBeenNthCalledWith(2, first)
    expect(composerText(view.editor.state.doc)).toBe(first)
  })
  it("acknowledges an external draft without later echoing its link formatting", () => {
    const view = mount({ value: "old draft" })
    view.render({ value: "https://example.com/restored" })
    view.editor.commands.selectAll()
    view.editor.commands.unsetLink()
    expect(composerText(view.editor.state.doc)).toBe("https://example.com/restored")
    expect(view.props.onChange).not.toHaveBeenCalled()
  })
  it("reopens a dismissed file query only after another document edit", async () => {
    let suggestion: FileSuggestion | null = null
    const view = mount({ value: "@re", onSuggestionChange: (value) => { suggestion = value } })
    view.editor.commands.setTextSelection(4)
    await Promise.resolve()
    const first = suggestion as FileSuggestion | null
    expect(first?.query).toBe("re")
    first!.dismiss()
    await Promise.resolve()
    expect(suggestion).toBeNull()
    view.editor.view.dispatch(view.editor.state.tr)
    await Promise.resolve()
    expect(suggestion).toBeNull()
    view.editor.commands.insertContent("a")
    await Promise.resolve()
    expect((suggestion as FileSuggestion | null)?.query).toBe("rea")
    expect(composerText(view.editor.state.doc)).toBe("@rea")
  })
  it("focuses synchronously without a delayed focus stealing a newly opened parameter input", () => {
    const view = mount({ value: "/workflow" })
    const callbacks: FrameRequestCallback[] = []
    vi.spyOn(globalThis, "requestAnimationFrame").mockImplementation((callback) => { callbacks.push(callback); return callbacks.length })
    view.focus()
    const parameters = document.body.appendChild(document.createElement("input"))
    parameters.focus()
    for (const callback of callbacks) callback(0)
    expect(document.activeElement).toBe(parameters)
  })
  it("handles physical Shift+Enter before the Android keydown bypass with one hard break", () => {
    vi.spyOn(navigator, "userAgent", "get").mockReturnValue("Mozilla/5.0 (Linux; Android 14) Chrome/151.0.0.0 Mobile Safari/537.36")
    const view = mount({ value: "one" })
    view.editor.commands.setTextSelection(4)
    const event = new KeyboardEvent("keydown", { key: "Enter", keyCode: 13, shiftKey: true, cancelable: true })
    let handled: boolean | void = false
    handled = view.editor.view.props.handleDOMEvents!.keydown!(view.editor.view, event)
    expect(handled).toBe(true)
    expect(event.defaultPrevented).toBe(true)
    view.editor.commands.insertContent("two")
    expect(composerText(view.editor.state.doc)).toBe("one\ntwo")
    expect(view.props.onSubmit).not.toHaveBeenCalled()
  })
  it.each([
    "Mozilla/5.0 (Macintosh; Intel Mac OS X) AppleWebKit/605.1.15 Version/18.0 Safari/605.1.15",
    "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148 Safari/604.1",
    "Mozilla/5.0 (Windows NT 10.0) Chrome/151.0.0.0 Safari/537.36",
    "Mozilla/5.0 (Android 14; Mobile; rv:130.0) Gecko/130.0 Firefox/130.0",
  ])("leaves non-Android-Chrome Shift+Enter to ProseMirror's native safeguards: %s", (userAgent) => {
    vi.spyOn(navigator, "userAgent", "get").mockReturnValue(userAgent)
    const view = mount({ value: "keep" })
    const event = new KeyboardEvent("keydown", { key: "Enter", keyCode: 13, shiftKey: true, cancelable: true })
    let handled: boolean | void = false
    handled = view.editor.view.props.handleDOMEvents!.keydown!(view.editor.view, event)
    expect(handled).toBe(false)
    expect(event.defaultPrevented).toBe(false)
    expect(composerText(view.editor.state.doc)).toBe("keep")
  })
  it.each([{ isComposing: true }, { keyCode: 229 }])("never handles an IME Shift+Enter as a line break: %j", (ime) => {
    vi.spyOn(navigator, "userAgent", "get").mockReturnValue("Mozilla/5.0 (Linux; Android 14) Chrome/151.0.0.0 Mobile Safari/537.36")
    const view = mount({ value: "中文" })
    const event = new KeyboardEvent("keydown", { key: "Enter", shiftKey: true, cancelable: true, ...ime })
    view.editor.view.props.handleDOMEvents!.keydown!(view.editor.view, event)
    expect(event.defaultPrevented).toBe(false)
    expect(composerText(view.editor.state.doc)).toBe("中文")
    expect(view.props.onSubmit).not.toHaveBeenCalled()
  })
  it("deletes a whole selected reference with Backspace and supports undo", async () => {
    const view = mount()
    view.editor.commands.insertContent([{ type: "mention", attrs: { id: "a b@中文.ts" } }])
    view.editor.view.dispatch(closeHistory(view.editor.state.tr))
    view.editor.commands.keyboardShortcut("Backspace")
    expect(composerText(view.editor.state.doc)).toBe("")
    view.editor.commands.undo()
    expect(composerText(view.editor.state.doc)).toBe("@a b@中文.ts")
    expect(view.input.querySelector('[data-type="mention"]')).not.toBeNull()
    view.editor.commands.redo()
    expect(composerText(view.editor.state.doc)).toBe("")
  })
  it("copies references as their exact plain text, not object replacement characters", () => {
    const view = mount()
    view.editor.commands.insertContent([{ type: "text", text: "read " }, { type: "mention", attrs: { id: "a b@中文.ts" } }])
    const slice = view.editor.state.doc.slice(1, view.editor.state.doc.content.size - 1)
    const serialize = view.editor.view.props.clipboardTextSerializer!
    expect(serialize(slice, view.editor.view)).toBe("read @a b@中文.ts")
  })
  it("replaces selections with plain multiline paste, linking only literal HTTP(S) URLs", () => {
    const view = mount({ value: "old" })
    view.editor.commands.selectAll()
    expect(paste(view.input, "<tag> @typed\nhttps://example.com\n\njavascript:alert(1)").defaultPrevented).toBe(true)
    expect(composerText(view.editor.state.doc)).toBe("<tag> @typed\nhttps://example.com\n\njavascript:alert(1)")
    expect(view.input.querySelector('[data-type="mention"]')).toBeNull()
    expect(view.input.querySelectorAll("a")).toHaveLength(1)
    const link = view.input.querySelector("a")!
    const click = new MouseEvent("click", { bubbles: true, cancelable: true })
    link.dispatchEvent(click)
    expect(click.defaultPrevented).toBe(true)
  })
  it.each([
    [1, 1, "paste", "pasteBefore  after"],
    [8, 8, "paste", "Before paste after"],
    [14, 14, " suffix", "Before  after suffix"],
    [1, 7, "new", "new  after"],
    [8, 8, "one\ntwo\n", "Before one\ntwo\n after"],
  ])("preserves paste boundaries at %i..%i", (from, to, text, expected) => {
    const view = mount({ value: "Before  after" })
    view.editor.commands.setTextSelection({ from, to })
    paste(view.input, text)
    expect(composerText(view.editor.state.doc)).toBe(expected)
  })
  it("drops files between words without replacing selected text and undoes the group at once", () => {
    const view = mount({ value: "before after", mentionScope: "/workspace/" })
    view.editor.commands.selectAll()
    vi.spyOn(view.editor.view, "posAtCoords").mockReturnValue({ pos: 7, inside: 0 })
    view.insertFiles(["/workspace/one.md", "/workspace/a & b.txt"])
    expect(composerText(view.editor.state.doc)).toBe("before @one.md @a & b.txt after")
    expect(view.input.querySelectorAll('[data-type="mention"]')).toHaveLength(2)
    expect(view.props.onChange).toHaveBeenCalledOnce()
    expect(view.editor.commands.undo()).toBe(true)
    expect(composerText(view.editor.state.doc)).toBe("before after")
    expect(view.props.onSubmit).not.toHaveBeenCalled()
  })
  it.each([
    [null, "/tmp/a.txt", "/tmp/a.txt"],
    ["C:\\work", "C:\\work\\a.txt", "a.txt"],
    ["/work", "/workdir/a.txt", "/workdir/a.txt"],
  ])("uses the current caret for drops on the surrounding surface in %s", (scope, path, id) => {
    const view = mount({ value: "Read", mentionScope: scope })
    view.editor.commands.setTextSelection(5)
    vi.spyOn(view.editor.view, "posAtCoords").mockReturnValue(null)
    view.insertFiles([path])
    view.editor.commands.insertContent("now")
    expect(composerText(view.editor.state.doc)).toBe("Read @" + id + " now")
  })
  it("turns external HTML drops into literal text at the drop position", () => {
    const view = mount({ value: "before after" })
    vi.spyOn(view.editor.view, "posAtCoords").mockReturnValue({ pos: 8, inside: 0 })
    const drop = new Event("drop", { bubbles: true, cancelable: true })
    Object.defineProperties(drop, {
      clientX: { value: 10 }, clientY: { value: 10 },
      dataTransfer: { value: { files: [], getData: (type: string) => type === "text/plain" ? "@fake " : '<span data-type="mention" data-id="forged">fake</span>' } },
    })
    view.input.dispatchEvent(drop)
    expect(drop.defaultPrevented).toBe(true)
    expect(composerText(view.editor.state.doc)).toBe("before @fake after")
    expect(view.input.querySelector('[data-type="mention"]')).toBeNull()
  })
  it("leaves the selection intact on an empty/plain-text-unavailable paste", () => {
    const view = mount({ value: "keep selected" })
    view.editor.commands.selectAll()
    paste(view.input, "")
    expect(composerText(view.editor.state.doc)).toBe("keep selected")
  })
  it("passes screenshot paste to attachments without inserting the supplied file path", () => {
    const view = mount({ value: "keep" })
    const file = new File(["image"], "screen.png", { type: "image/png" })
    paste(view.input, "/tmp/screen.png", [file])
    expect(view.props.onAddFiles).toHaveBeenCalledWith([file])
    expect(composerText(view.editor.state.doc)).toBe("keep")
  })
  it("preserves literal external drafts and caret on ordinary controlled updates", () => {
    const view = mount({ value: "@ordinary a\n\n" })
    expect(composerText(view.editor.state.doc)).toBe("@ordinary a\n\n")
    view.editor.commands.setTextSelection(4)
    view.render({ value: "@ordinary a\n\n", busy: true })
    expect(view.editor.state.selection.from).toBe(4)
    expect(view.input.getAttribute("aria-busy")).toBe("true")
    expect(view.input.getAttribute("contenteditable")).toBe("true")
    view.render({ value: "edit resent\n@file" })
    expect(composerText(view.editor.state.doc)).toBe("edit resent\n@file")
    expect(view.input.querySelector('[data-type="mention"]')).toBeNull()
    expect(view.props.onChange).not.toHaveBeenCalled()
  })
  it("restores focused migrated drafts by text offsets across serialized atoms", () => {
    const focusSnapshot = { current: null as ComposerFocusSnapshot }
    const view = mount({ focusSnapshot })
    view.editor.commands.insertContent([{ type: "mention", attrs: { id: "long @ path.ts" } }, { type: "text", text: " newer" }])
    view.editor.commands.setTextSelection({ from: 3, to: 5 })
    view.editor.view.focus()
    const plain = composerText(view.editor.state.doc)
    view.remount({ value: plain })
    const input = view.input
    const editor = view.editor
    expect(document.activeElement).toBe(input)
    expect(editor.state.selection.from).toBe(17)
    expect(editor.state.selection.to).toBe(19)
    expect(editor.state.doc.textBetween(editor.state.selection.from, editor.state.selection.to)).toBe("ne")
    expect(composerText(editor.state.doc)).toBe(plain)
    expect(input.querySelector('[data-type="mention"]')).toBeNull()
  })
  it("keeps an end caret through a blurred remount without taking focus from the sidebar", () => {
    const focusSnapshot = { current: null as ComposerFocusSnapshot }
    const view = mount({ value: "retained draft", focusSnapshot })
    view.editor.commands.setTextSelection(view.editor.state.doc.content.size - 1)
    const button = document.body.appendChild(document.createElement("button"))
    button.focus()
    view.remount({})
    expect(document.activeElement).toBe(button)
    expect(view.editor.state.selection.from).toBe(view.editor.state.doc.content.size - 1)
  })
  it("does not steal focus from a navigation control during a session remount", () => {
    const focusSnapshot = { current: null as ComposerFocusSnapshot }
    const view = mount({ value: "old", focusSnapshot })
    const button = document.body.appendChild(document.createElement("button"))
    button.focus()
    view.remount({ value: "other" })
    expect(document.activeElement).toBe(button)
  })
  it("changing workspace closes stale suggestions without changing a chosen reference", async () => {
    const onSuggestionChange = vi.fn()
    const view = mount({ value: "@do", onSuggestionChange })
    view.editor.commands.setTextSelection(4)
    await Promise.resolve()
    expect(onSuggestionChange.mock.calls.at(-1)?.[0]?.query).toBe("do")
    view.render({ mentionScope: "/different" })
    expect(onSuggestionChange).toHaveBeenLastCalledWith(null)
    expect(composerText(view.editor.state.doc)).toBe("@do")
  })
})
