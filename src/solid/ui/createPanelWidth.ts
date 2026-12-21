import { createSignal, type Accessor } from "solid-js"

export type WidthBounds = { min: number; max: number }

export const clampPanelWidth = (width: number, { min, max }: WidthBounds) => Math.min(max, Math.max(min, width))

/** Temporary layout limits never overwrite a completed preferred width. */
export function createStoredPanelWidth(key: string, fallback: number | Accessor<number>, bounds: Accessor<WidthBounds>) {
  let initial: number | undefined
  try {
    const saved = Number(localStorage.getItem(key))
    if (Number.isFinite(saved) && saved > 0) initial = saved
  } catch { /* Storage can be unavailable. */ }
  const [preferred, setPreferred] = createSignal(initial)
  const width = () => clampPanelWidth(preferred() ?? (typeof fallback === "function" ? fallback() : fallback), bounds())
  const setWidth = (value: number) => {
    if (!Number.isFinite(value) || value <= 0) return
    const next = clampPanelWidth(value, bounds())
    setPreferred(next)
    try {
      localStorage.setItem(key, String(next))
    } catch { /* Preserve the in-memory preference. */ }
  }
  const reset = () => {
    setPreferred(undefined)
    try {
      localStorage.removeItem(key)
    } catch { /* Preserve the in-memory reset. */ }
  }
  return { width, setWidth, reset }
}
