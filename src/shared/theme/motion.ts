// Keep motion classes consistent across floating surfaces and interactive controls.
export const surfaceMotion = "surface-motion"
export const feedbackMotion = "feedback-motion"

/** Resolve theme timing only when an animation starts, never per frame. */
export function motionTiming(element: Element, token: "--motion-fast" | "--motion-normal" = "--motion-normal") {
  const styles = getComputedStyle(element)
  const time = styles.getPropertyValue(token).trim()
  const duration = Number.parseFloat(time) * (time.endsWith("ms") ? 1 : 1_000)
  return {
    duration: Number.isFinite(duration) ? duration : token === "--motion-fast" ? 140 : 220,
    easing: styles.getPropertyValue("--motion-ease").trim() || "cubic-bezier(0.2, 0.8, 0.2, 1)",
  }
}

/** Guard short, event-driven animations at their point of use. */
export function canAnimateFeedback(target: HTMLElement | undefined): target is HTMLElement {
  if (!target?.animate || !target.isConnected || target.parentElement?.closest("[hidden], [inert], [aria-hidden=true]")) return false
  const doc = target.ownerDocument
  return !doc.hidden && doc.body.dataset.vdiSafe !== "true" && !doc.body.hasAttribute("data-motion-paused") &&
    !doc.defaultView?.matchMedia?.("(prefers-reduced-motion: reduce), (forced-colors: active)").matches
}
