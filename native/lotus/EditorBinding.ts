import { cleanup, signal } from "nsh"

type Editor = { focus(): void; composing(): boolean }

// A conversation owns its input. A replacement view or an active IME
// composition must not receive a delayed focus or an unrelated insertion.
export function createEditorBinding() {
  const current = signal<Editor | null>(null)
  // The host has a native undo manager even when two inputs both display "".
  // A visit change must give the new editor a different native identity.
  const visit = signal(0)
  const reset = () => visit.update(n => n + 1)
  function bind(input: Editor) {
    current.set(input)
    cleanup(() => current.update(active => active === input ? null : active))
  }
  function ready() {
    const target = current()
    return target && !target.composing() ? target : null
  }
  function focusAfterLayout(target: Editor, valid: () => boolean) {
    requestAnimationFrame(() => {
      if (ready() === target && valid()) target.focus()
    })
  }
  return { visit, reset, ready, bind, focusAfterLayout }
}
