import { token, windowSize } from "nsh"

// Use live NSH tokens so appearance and accent changes update mounted controls.
export const focusRing = () => ({
  outlineWidth: 2,
  outlineStyle: "solid" as const,
  outlineColor: token("ring"),
  outlineOffset: 2,
})

export const overlay = {
  margin: 8,
  offset: 4,
  hintDelay: 350,
  hintOffset: 5,
  backdrop: "#00000080",
  softBackdrop: "#00000060",
  deepBackdrop: "#00000099",
  warning: "#f59e0b",
} as const

export function fitWidth(requested: number, margin: number = overlay.margin) {
  return Math.max(1, Math.min(requested, windowSize().width - margin * 2))
}

export const typography = {
  body: "text-sm text-foreground",
  muted: "text-xs text-muted-foreground",
  subtitle: "text-sm font-semibold text-foreground",
} as const
