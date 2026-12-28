import { createRoot, flush } from "solid-js"
import { afterEach, expect, it, vi } from "vitest"
import { createSideChatSources } from "./SideChatSourceActions"

let dispose: () => void

afterEach(() => {
  dispose()
  document.getSelection()?.removeAllRanges()
  document.body.replaceChildren()
})

function setup() {
  const chat = document.body.appendChild(document.createElement("div"))
  chat.dataset.chatBody = ""
  const viewport = chat.appendChild(document.createElement("div"))
  const message = viewport.appendChild(document.createElement("p"))
  message.dataset.sideChatOccurrence = "row"
  message.dataset.sideChatSource = "reply"
  message.textContent = "selected text"
  const editor = chat.appendChild(document.createElement("div"))
  editor.dataset.composerEditor = ""
  editor.tabIndex = 0
  editor.textContent = "existing draft"
  const ask = vi.fn()
  const actions = createRoot((cleanup) => {
    dispose = cleanup
    return createSideChatSources(() => viewport, () => new Set(["row"]), () => ask)
  })
  flush()
  const selection = document.getSelection()!
  function select(element?: HTMLElement) {
    selection.removeAllRanges()
    const text = element?.firstChild
    if (text) selection.setBaseAndExtent(text, text.textContent!.length, text, 0)
    document.dispatchEvent(new Event("selectionchange"))
    flush()
    return actions.selected("row")
  }
  return { editor, message, selection, select }
}

it("releases the draft editor only for a valid quote and dismisses it on clear", () => {
  const { editor, message, selection, select } = setup()
  editor.focus()
  expect(select(editor)).toBeNull()
  expect(document.activeElement).toBe(editor)
  expect(select(message)).toEqual({ message_id: "reply", text: "selected text" })
  expect(document.activeElement).not.toBe(editor)
  expect(selection.toString()).toBe("selected text")
  expect(selection.anchorOffset).toBe("selected text".length)
  expect(selection.focusOffset).toBe(0)
  expect(editor.textContent).toBe("existing draft")
  expect(select()).toBeNull()
})

it("leaves an active composition and editors outside this chat alone", () => {
  const { editor, message, select } = setup()
  editor.dataset.composing = "true"
  editor.focus()
  expect(select(message)?.message_id).toBe("reply")
  expect(document.activeElement).toBe(editor)
  delete editor.dataset.composing
  document.body.append(editor)
  editor.focus()
  expect(select(message)?.message_id).toBe("reply")
  expect(document.activeElement).toBe(editor)
})
