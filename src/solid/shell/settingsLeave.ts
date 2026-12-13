import { restoreCommandFocus } from "@/lib/commandFocusReturn"
import { createContext, createSignal, onCleanup, useContext } from "solid-js"

// Scope the checks to one shell. Values stay in the mounted forms, including
// when Add and Edit are open at the same time.
export function createSettingsLeave() {
  const checks = new Set<() => boolean>()
  const [pending, setPending] = createSignal<{ leave: () => void; opener: HTMLElement | null } | null>(null)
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
      requestAnimationFrame(() => {
        if (!pending()) restoreCommandFocus(opener?.isConnected ? opener : document.querySelector<HTMLElement>(".settings-title"))
      })
    },
    discard() {
      const action = pending()
      setPending(null)
      action?.leave()
    },
  }
}

export const SettingsLeaveContext = createContext<ReturnType<typeof createSettingsLeave> | null>(null)

export function watchProviderDraft(dirty: () => boolean) {
  useContext(SettingsLeaveContext)?.watch(dirty)
}
