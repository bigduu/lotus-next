import { motionTiming } from "@shared/theme/motion"
import { spring } from "motion"
import { animate } from "motion/mini"
import { isVdiSafeModeEnabled, onVdiSafeModeChange } from "@shared/utils/vdiSafeMode"

/** Run once per navigation. The previous effect disposes before a new selection. */
export function revealPanel(panel: HTMLElement | null, mode: "rise" | "fade") {
  if (!panel?.animate || typeof window.matchMedia !== "function") return
  const reduced = window.matchMedia("(prefers-reduced-motion: reduce)")
  if (document.hidden || panel.closest("[inert]") || reduced.matches || isVdiSafeModeEnabled() || document.body.dataset.vdiSafe === "true") return

  const previous = { transform: panel.style.transform, opacity: panel.style.opacity }
  const animation = animate(panel, {
    // Keep the workbench viewport and its nested reading columns stationary.
    ...(mode === "rise" ? { transform: ["translateY(6px)", "none"] } : {}),
    opacity: [0.65, 1],
  }, { duration: motionTiming(panel).duration / 1000, type: spring, bounce: 0 })
  let finished = false
  const end = () => {
    if (finished) return
    finished = true
    reduced.removeEventListener("change", end)
    document.removeEventListener("visibilitychange", end)
    unsubscribe()
    animation.cancel()
    Object.assign(panel.style, previous)
  }
  document.addEventListener("visibilitychange", end)
  const unsubscribe = onVdiSafeModeChange(end)
  reduced.addEventListener("change", end)
  void animation.finished.then(end, end)
  return end
}
