import { type AccentColorPair } from "./accentPalette"
export * from "./accentPalette"

export function applyGlobalAccentToDocument(colors: AccentColorPair): void {
  if (typeof document === "undefined") return
  const root = document.documentElement
  root.style.setProperty("--primary", colors.primary)
  root.style.setProperty("--primary-foreground", colors.primaryForeground)
  root.style.setProperty("--accent", colors.accent)
  root.style.setProperty("--accent-foreground", colors.accentForeground)
  root.style.setProperty("--ring", colors.primary)
  root.style.setProperty("--sidebar-primary", colors.primary)
  root.style.setProperty("--sidebar-primary-foreground", colors.primaryForeground)
  root.style.setProperty("--sidebar-accent", colors.accent)
  root.style.setProperty("--sidebar-accent-foreground", colors.accentForeground)
  root.style.setProperty("--sidebar-ring", colors.primary)
  root.style.setProperty("--global-accent", colors.primary)
  root.style.setProperty("--global-accent-foreground", colors.primaryForeground)
}
