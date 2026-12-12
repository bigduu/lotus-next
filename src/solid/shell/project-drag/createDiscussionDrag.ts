import { createSignal, onSettled } from "solid-js"
import type { DiscussionBinding } from "@services/discussions"
import type { DiscussionActions } from "../DiscussionActions"

// A discussion can change its section, never its project or any member's session.
// Keep the title a normal button until the pointer actually starts to drag.
export function createDiscussionDrag(options: {
  enabled: (binding: DiscussionBinding, projectId: string) => boolean
  sections: (id: string) => readonly { id: string; name: string }[]
  manage: DiscussionActions["manage"]
}) {
  const [hint, setHint] = createSignal<{ x: number; y: number; target?: string | null }>()
  let listeners: AbortController | undefined
  let timer: ReturnType<typeof setTimeout> | undefined
  let suppressClick = false
  const clear = () => {
    listeners?.abort()
    clearTimeout(timer)
    setHint(undefined)
  }
  onSettled(() => () => { listeners?.abort(); clearTimeout(timer) })
  const start = (event: PointerEvent, binding: DiscussionBinding, projectId: string | null) => {
    if (event.button !== 0 || event.pointerType !== "mouse" || !event.isPrimary) return
    clear()
    suppressClick = false
    if (!projectId || !options.enabled(binding, projectId)) return
    const origin = event.currentTarget as HTMLElement
    listeners = new AbortController()
    const signal = listeners.signal
    const targetAt = ({ clientX, clientY }: PointerEvent) => {
      const target = document.elementFromPoint(clientX, clientY)
        ?.closest<HTMLElement>("[data-section-project][data-section-id], [data-project-drop]")
      if (!origin.isConnected || !target || !options.enabled(binding, projectId) ||
        (target.dataset.sectionProject ?? target.dataset.projectDrop) !== projectId) return
      const id = target.dataset.sectionId
      if (!id || id === "none") return { id: null, name: null }
      return options.sections(projectId).find(section => section.id === id)
    }
    window.addEventListener("pointermove", move => {
      if (move.pointerId !== event.pointerId) return
      if (!suppressClick && Math.hypot(move.clientX - event.clientX, move.clientY - event.clientY) < 6) return
      suppressClick = true
      move.preventDefault()
      setHint({ x: move.clientX, y: move.clientY, target: targetAt(move)?.name })
    }, { signal })
    window.addEventListener("pointerup", end => {
      if (end.pointerId !== event.pointerId) return
      listeners?.abort()
      if (!suppressClick) return
      const target = targetAt(end)
      if (!target) {
        setHint({ x: end.clientX, y: end.clientY })
        timer = setTimeout(clear, 1800)
        return
      }
      clear()
      if (binding.placement?.project_id === projectId && binding.placement.section_id === target.id) return
      options.manage({ action: "move", binding, drop: { projectId, sectionId: target.id } })
    }, { signal })
    window.addEventListener("keydown", key => {
      if (key.key === "Escape") { key.preventDefault(); clear() }
    }, { capture: true, signal })
    window.addEventListener("pointercancel", clear, { signal })
    window.addEventListener("blur", clear, { signal })
  }
  return { hint, start, suppress: (event: MouseEvent) => event.detail > 0 && suppressClick }
}
