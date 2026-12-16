import { render } from "@solidjs/web"
import { createSignal, flush } from "solid-js"
import { afterEach, expect, it, vi } from "vitest"
import { createStatusMotion } from "./statusMotion"

let dispose: () => void
afterEach(() => {
  dispose()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  delete document.body.dataset.vdiSafe
})

function mount() {
  const host = document.body.appendChild(document.createElement("div"))
  const [phase, setPhase] = createSignal<"waiting" | "running" | "done" | "ended" | undefined>("done")
  const cancel = vi.fn()
  const animate = vi.fn(() => ({ cancel }))
  const stop = render(() => {
    const bind = createStatusMotion(phase)
    return <span ref={element => {
      Object.assign(element, { animate })
      bind(element)
    }} />
  }, host)
  flush()
  dispose = () => { stop(); host.remove() }
  return { host, animate, cancel, update(value: ReturnType<typeof phase>) { setPhase(value); flush() } }
}

it("animates a live start and finish once, cancelling on replacement", () => {
  const { animate, cancel, update } = mount()
  expect(animate).not.toHaveBeenCalled()
  update("running")
  update("running")
  expect(animate).toHaveBeenCalledExactlyOnceWith(expect.any(Array), expect.objectContaining({ duration: 140 }))
  update("done")
  update("done")
  expect(cancel).toHaveBeenCalledTimes(1)
  expect(animate).toHaveBeenCalledTimes(2)
  expect(animate).toHaveBeenLastCalledWith(expect.any(Array), expect.objectContaining({ duration: 220 }))
  update("waiting")
  expect(cancel).toHaveBeenCalledTimes(2)
})

it("resets after an unconfirmed snapshot and never celebrates waiting or restored statuses", () => {
  const { animate, update } = mount()
  update(undefined)
  update("running")
  update(undefined)
  update("done")
  update("waiting")
  update("done")
  expect(animate).not.toHaveBeenCalled()
})

it("uses only the short transition for a non-successful end and stays quiet after a gap", () => {
  const { animate, update } = mount()
  update("running")
  animate.mockClear()
  update("ended")
  update("ended")
  update(undefined)
  update("ended")
  expect(animate).toHaveBeenCalledExactlyOnceWith(expect.any(Array), expect.objectContaining({ duration: 140 }))
})

it.each(["VDI", "hidden", "inert", "reduced"] as const)("stays still in %s mode", mode => {
  const { host, animate, update } = mount()
  if (mode === "VDI") document.body.dataset.vdiSafe = "true"
  if (mode === "hidden") vi.spyOn(document, "hidden", "get").mockReturnValue(true)
  if (mode === "inert") host.setAttribute("inert", "")
  if (mode === "reduced") vi.stubGlobal("matchMedia", () => ({ matches: true }))
  update("running")
  update("done")
  expect(animate).not.toHaveBeenCalled()
})
