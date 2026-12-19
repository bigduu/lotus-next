import { setTheme, token } from "nsh"
import { THEME_COLORS, THEME_COLOR_ALIASES } from "../../src/shared/theme/colorTokens"

import { getGlobalAccentColors, type GlobalAccentPreset } from "../../src/shared/theme/accentPalette"
import { getUserMessageColors, type UserMessageColorPreset } from "../../src/shared/theme/userMessageColors"

declare module "nsh" {
  interface Tokens {
    "user-message-background": string
    "user-message-foreground": string
  }
}

type Palette = {
  accent: GlobalAccentPreset
  bubble: UserMessageColorPreset
  customAccent: string
  customBubble: string
}

function variables(mode: keyof typeof THEME_COLORS, palette?: Palette) {
  const base = THEME_COLORS[mode]
  const accent = getGlobalAccentColors(mode, palette?.accent ?? "neutral", palette?.customAccent ?? "")
  const bubble = getUserMessageColors(mode, palette?.bubble ?? "neutral", palette?.customBubble ?? "")
  const colors = {
    ...base,
    primary: accent.primary,
    "primary-foreground": accent.primaryForeground,
    accent: accent.accent,
    "accent-foreground": accent.accentForeground,
    "user-message-background": bubble.background,
    "user-message-foreground": bubble.foreground,
  }

  const aliases = Object.fromEntries(
    Object.entries(THEME_COLOR_ALIASES).map(([name, source]) => [name, colors[source]]),
  )
  return { ...colors, ...aliases, ring: colors["focus-ring"] }
}

export function installTheme(palette?: Palette) {
  setTheme({ cssVars: { light: variables("light", palette), dark: variables("dark", palette) } })
}

export const focusRing = () => ({
  outlineWidth: 2,
  outlineStyle: "solid" as const,
  outlineColor: token("ring"),
  outlineOffset: 2,
})
