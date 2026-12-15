import { render } from "@solidjs/web"
import { createSignal, flush } from "solid-js"
import { expect, it, vi } from "vitest"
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

it("measures the saved tail during a scroll without adding its height to the reader's offset", async () => {
  const host = document.body.appendChild(document.createElement("div"))
  const [saved, setSaved] = createSignal(false)
  const height = vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockImplementation(function (this: HTMLElement) {
    return this.dataset.historyEntryKey === "reply" ? 5000 : 100
  })
  const scrollTo = vi.fn()
  const dispose = render(() => (
    <VirtualHistory entries={saved() ? [{ key: "user" }, { key: "reply" }] : [{ key: "user" }]}
      estimateSize={() => 100} keepVisibleRowPosition preserveOnPrepend followingLatest={false}
      after={<div>{saved() ? "" : "live reply"}</div>} renderEntry={entry => entry().key}
      onScrollElement={element => {
        if (element) Object.defineProperties(element, {
          offsetHeight: { value: 720 }, offsetWidth: { value: 1024 },
          clientHeight: { value: 720 }, scrollHeight: { value: 5108 },
          scrollTo: { value: scrollTo },
        })
      }} />
  ), host)
  try {
    flush()
    await Promise.resolve()
    flush()
    const viewport = host.querySelector<HTMLElement>("[data-history-viewport]")!
    viewport.scrollTop = 2500
    viewport.dispatchEvent(new Event("scroll"))
    flush()
    scrollTo.mockClear()
    setSaved(true)
    flush()
    expect(host.querySelector<HTMLElement>("[data-virtual-history]")!.style.height).toBe("5108px")
    expect(scrollTo).not.toHaveBeenCalled()
  } finally {
    dispose()
    height.mockRestore()
    host.remove()
  }
})

it("measures a newly mounted row immediately after native scrollend", async () => {
  const host = document.body.appendChild(document.createElement("div"))
  const [entries, setEntries] = createSignal([{ key: "first" }])
  const height = vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockImplementation(function (this: HTMLElement) {
    return this.dataset.historyEntryKey === "second" ? 240 : 100
  })
  const dispose = render(() => (
    <VirtualHistory entries={entries()} estimateSize={() => 100} keepVisibleRowPosition
      followingLatest={false} renderEntry={entry => entry().key}
      onScrollElement={element => {
        if (element) Object.defineProperty(element, "scrollTo", { value: vi.fn() })
      }} />
  ), host)
  try {
    flush()
    await Promise.resolve()
    flush()
    const viewport = host.querySelector<HTMLElement>("[data-history-viewport]")!
    viewport.scrollTop = 20
    viewport.dispatchEvent(new Event("scroll"))
    flush()
    viewport.dispatchEvent(new Event("scrollend"))
    flush()
    // A reflow can arrive before the debounce fallback would fire.
    setEntries([{ key: "first" }, { key: "second" }])
    flush()
    expect(host.querySelector<HTMLElement>("[data-virtual-history]")!.style.height).toBe("348px")
  } finally {
    dispose()
    height.mockRestore()
    host.remove()
  }
})
