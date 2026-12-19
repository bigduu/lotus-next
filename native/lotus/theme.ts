import { setTheme, token } from "nsh"
import { THEME_COLORS, THEME_COLOR_ALIASES } from "../../src/shared/theme/colorTokens"

function variables(mode: keyof typeof THEME_COLORS) {
  const colors = THEME_COLORS[mode]
  const aliases = Object.fromEntries(
    Object.entries(THEME_COLOR_ALIASES).map(([name, source]) => [name, colors[source]]),
  )
  return { ...colors, ...aliases, ring: colors["focus-ring"] }
}

export function installTheme() {
  setTheme({ cssVars: { light: variables("light"), dark: variables("dark") } })
}

export const focusRing = () => ({
  outlineWidth: 2,
  outlineStyle: "solid" as const,
  outlineColor: token("ring"),
  outlineOffset: 2,
})
