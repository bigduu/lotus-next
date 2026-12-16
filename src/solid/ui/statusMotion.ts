import { createEffect, createMemo } from "solid-js"
import { motionTiming } from "@shared/theme/motion"

type Phase = "waiting" | "running" | "done" | undefined

/** Bind to a stable icon slot within one keyed row. A gap resets the baseline. */
export function createStatusMotion(read: () => Phase) {
  let icon: HTMLElement | undefined
  createEffect(createMemo(read), (phase, previous) => {
    if (!previous || !phase || previous === phase || phase === "waiting") return
    if (phase === "done" && previous !== "running") return
    const target = icon
    if (!target?.animate || !target.isConnected || target.parentElement?.closest("[hidden], [inert], [aria-hidden=true]")) return
    const doc = target.ownerDocument
    if (doc.hidden || doc.body.dataset.vdiSafe === "true" ||
      doc.defaultView?.matchMedia?.("(prefers-reduced-motion: reduce), (forced-colors: active)").matches) return
    const animation = target.animate(phase === "done" ? [
      { opacity: .45, transform: "scale(.7)" },
      { opacity: 1, transform: "scale(1.14)", offset: .65 },
      { opacity: 1, transform: "scale(1)" },
    ] : [
      { opacity: .5, transform: "scale(.8)" },
      { opacity: 1, transform: "scale(1)" },
    ], motionTiming(target, phase === "done" ? "--motion-normal" : "--motion-fast"))
    return () => animation.cancel()
  })
  return (element: HTMLElement) => { icon = element }
}
