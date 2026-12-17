import { createEffect, createMemo } from "solid-js"
import { canAnimateFeedback, motionTiming } from "@shared/theme/motion"

type Phase = "waiting" | "running" | "done" | "ended" | undefined

/** Bind to a stable icon slot within one keyed row. A gap resets the baseline. */
export function createStatusMotion(read: () => Phase) {
  let icon: HTMLElement | undefined
  createEffect(createMemo(read), (phase, previous) => {
    if (!previous || !phase || previous === phase || phase === "waiting") return
    if (phase !== "running" && previous !== "running") return
    const target = icon
    if (!canAnimateFeedback(target)) return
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
