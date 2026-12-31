import { cleanup } from "nsh"

// Checked at key dispatch time. A nested confirmation may unmount while
// its parent editor is still active in this app runtime.
const dialogs = new Set<symbol>()
export const hasOpenDialog = () => dialogs.size > 0

export function trackDialog() {
  const id = Symbol()
  dialogs.add(id)
  cleanup(() => { dialogs.delete(id) })
}
