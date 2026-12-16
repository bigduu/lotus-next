export type SettingsChange = { type: "config.changed" | "config.invalid" | "config.recovered" | "resync"; section?: string }
const listeners = new Set<(event: SettingsChange) => void>()

export function observeSettings(listener: (event: SettingsChange) => void) {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

export function publishSettingsChange(change: SettingsChange) {
  for (const listener of listeners) listener(change)
}
