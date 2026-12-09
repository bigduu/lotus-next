import { createEffect, onCleanup, type Accessor } from "solid-js"

interface WorkbenchView {
  ready: boolean
  scope: string | null
  open: boolean
}

export function createWorkbenchHistory(view: Accessor<WorkbenchView>, setOpen: (open: boolean) => void) {
  if (window.top !== window) return

  const { history } = window
  const entryScope = () => {
    const scope: unknown = history.state?.lotusNextWorkbenchOverlay
    return typeof scope === "string" || scope === null ? scope : undefined
  }
  let activeScope: string | null = null
  let returningToChat = false

  const syncEntry = ({ ready, scope, open }: WorkbenchView) => {
    if (!ready || returningToChat) return
    const marked = entryScope()
    if (marked === undefined) {
      activeScope = null
      if (scope !== null && open) {
        try {
          history.pushState({ lotusNextWorkbenchOverlay: scope }, "")
          activeScope = scope
        } catch (error) {
          if (!(error instanceof DOMException && error.name === "SecurityError")) throw error
        }
      }
      return
    }
    if (marked === null || marked !== scope || (activeScope === marked && !open)) {
      // Retire an explicitly closed overlay so Forward can skip the old entry.
      if (marked !== null) history.replaceState({ lotusNextWorkbenchOverlay: null }, "")
      activeScope = null
      returningToChat = true
      history.back()
      return
    }

    // Reload and Forward can reach this entry with the workbench closed.
    activeScope = marked
    if (!open) setOpen(true)
  }

  const onPopState = () => {
    const previous = activeScope
    activeScope = null
    const current = view()
    if (returningToChat) {
      if (entryScope() !== undefined) return
      returningToChat = false
      // The overlay may have reopened while the explicit close was traversing.
      syncEntry(current)
    } else if (entryScope() !== undefined) {
      syncEntry(current)
    } else if (previous !== null && previous === current.scope && current.open) {
      setOpen(false)
    }
  }
  window.addEventListener("popstate", onPopState)
  onCleanup(() => window.removeEventListener("popstate", onPopState))
  createEffect(view, syncEntry)
}
