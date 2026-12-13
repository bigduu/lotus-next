import { createSignal, onCleanup } from "solid-js"
import { canOpenSettingsTab, settingsScopes, type SettingsTab } from "./settingsSections"

const prefix = "#settings/"

// One settings visit occupies one entry. Keep search strings and form values out
// of both the fragment and history.state. Only go back from an entry we pushed.
export function createSettingsHistory(owner: boolean, navigate: (tab: SettingsTab | null) => void) {
  const { history, location } = window
  const marked = () => history.state?.lotusNextSettings === true
  const chatUrl = () => location.pathname + location.search
  const update = (change: () => void) => {
    try { change() } catch (error) {
      if (!(error instanceof DOMException && error.name === "SecurityError")) throw error
    }
  }
  const show = (tab: SettingsTab) => update(() => {
    const hash = prefix + tab
    if (marked() || location.hash.startsWith(prefix)) {
      if (location.hash !== hash) history.replaceState(history.state, "", hash)
    } else {
      history.pushState({ lotusNextSettings: true }, "", hash)
    }
  })
  const read = (): SettingsTab | null => {
    if (!location.hash.startsWith(prefix)) return null
    const id = location.hash.slice(prefix.length) as SettingsTab
    const tab = Object.hasOwn(settingsScopes, id) && canOpenSettingsTab(id, owner) ? id : "general"
    show(tab)
    return tab
  }
  const initial = read()
  if (initial && !marked()) {
    // A pasted link has no in-app return entry yet.
    update(() => {
      history.replaceState(history.state, "", chatUrl())
      show(initial)
    })
  }

  // The frame closes immediately, but a saved workbench may only push its
  // own overlay entry after the browser has returned to the chat URL.
  const [active, setActive] = createSignal(Boolean(initial))
  let returning = false
  let reopened: SettingsTab | null = null
  const restore = () => {
    returning = false
    if (reopened) {
      show(reopened)
      reopened = null
    } else {
      const tab = read()
      setActive(Boolean(tab))
      navigate(tab)
    }
  }
  window.addEventListener("popstate", restore)
  onCleanup(() => window.removeEventListener("popstate", restore))

  return {
    initial,
    active,
    select(tab: SettingsTab) {
      setActive(true)
      if (returning) reopened = tab
      else show(tab)
    },
    close() {
      reopened = null
      if (returning) return
      update(() => {
        if (marked()) {
          history.back()
          returning = true
        } else if (location.hash.startsWith(prefix)) {
          history.replaceState(history.state, "", chatUrl())
        }
      })
      if (!returning) setActive(false)
    },
  }
}
