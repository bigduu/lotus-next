import { restoreCommandFocus } from "@/lib/commandFocusReturn"
import { createContext, createSignal, onCleanup, useContext } from "solid-js"

// Scope the checks to one shell. Values stay in the mounted forms, including
// when Add and Edit are open at the same time.
export function createSettingsLeave() {
  const checks = new Set<() => boolean>()
  const [pending, setPending] = createSignal<{ leave: () => void; opener: HTMLElement | null } | null>(null)
  // Stay restores the original control. After a section change the dialog
  // is gone and Escape needs a focus target inside the new Settings panel.
  const restoreFocus = (opener?: HTMLElement | null) => requestAnimationFrame(() => {
    if (!pending()) restoreCommandFocus(opener?.isConnected ? opener : document.querySelector<HTMLElement>(".settings-title"))
  })
  return {
    watch(dirty: () => boolean) {
      checks.add(dirty)
      onCleanup(() => checks.delete(dirty))
    },
    pending,
    defer(leave: () => void) {
      if (pending()) return true
      if (![...checks].some(dirty => dirty())) return false
      const active = document.activeElement
      const opener = active instanceof HTMLElement && active.closest('[data-slot="settings-page"]') ? active : null
      setPending({ leave, opener })
      return true
    },
    stay() {
      const opener = pending()?.opener
      setPending(null)
      restoreFocus(opener)
    },
    discard() {
      const action = pending()
      setPending(null)
      action?.leave()
      restoreFocus()
    },
  }
}

export const SettingsLeaveContext = createContext<ReturnType<typeof createSettingsLeave> | null>(null)

export function watchProviderDraft(dirty: () => boolean) {
  useContext(SettingsLeaveContext)?.watch(dirty)
}
