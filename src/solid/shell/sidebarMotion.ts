import { canAnimateFeedback, motionTiming } from "@shared/theme/motion"

const pending = new WeakMap<HTMLElement, Animation>()

/** Only the destination label moves. Keep row geometry and focus targets fixed. */
export function revealSidebarChange(label: HTMLElement | null | undefined) {
  if (!label) return
  pending.get(label)?.cancel()
  if (!canAnimateFeedback(label)) return
  const animation = label.animate([
    { opacity: 0.6, translate: "-4px 0" },
    { opacity: 1, translate: "0 0" },
  ], { ...motionTiming(label), id: "sidebar-change" })
  pending.set(label, animation)
  const clear = () => {
    if (pending.get(label) === animation) pending.delete(label)
  }
  void animation.finished.then(clear, clear)
}
