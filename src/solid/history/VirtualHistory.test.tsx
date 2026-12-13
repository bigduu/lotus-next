import { render } from "@solidjs/web"
import { flush } from "solid-js"
import { expect, it } from "vitest"
import { VirtualHistory } from "./VirtualHistory"

it("mounts the first row when a short following transcript clamps the bottom seed without a scroll event", async () => {
  const host = document.body.appendChild(document.createElement("div"))
  const entries = Array.from({ length: 12 }, (_, index) => ({ key: "row-" + index }))
  const dispose = render(() => (
    <VirtualHistory entries={entries} estimateSize={() => 40} followingLatest
      renderEntry={(entry) => <span>{entry().key}</span>}
      onScrollElement={(element) => {
        if (!element) return
        // A full 720px viewport and no scroll range. Like the browser, a
        // write that clamps to the current position never dispatches scroll.
        Object.defineProperties(element, {
          offsetWidth: { value: 1024 },
          offsetHeight: { value: 720 },
          clientHeight: { value: 720 },
          scrollHeight: { value: 720 },
          scrollTo: { value: ({ top }: ScrollToOptions) => {
            element.scrollTop = Math.max(0, Math.min(top ?? 0, element.scrollHeight - element.clientHeight))
          } },
        })
      }} />
  ), host)
  try {
    flush()
    await Promise.resolve()
    flush()
    const viewport = host.querySelector<HTMLElement>("[data-history-viewport]")!
    expect(viewport.scrollTop).toBe(0)
    expect(viewport.querySelector("[data-history-entry-key]")?.getAttribute("data-index")).toBe("0")
    expect(viewport.querySelector('[data-index="11"]')?.textContent).toBe("row-11")
  } finally {
    dispose()
    host.remove()
  }
})
