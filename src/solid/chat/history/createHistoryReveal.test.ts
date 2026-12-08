import { createRoot, createSignal, flush } from "solid-js"
import { expect, it, vi } from "vitest"
import { createHistoryReveal, type HistoryRevealRequest } from "./createHistoryReveal"

function pendingPage() {
  let reject!: (error: Error) => void
  const promise = new Promise<void>((_resolve, rejectPage) => { reject = rejectPage })
  return { promise, reject }
}

function mountReveal(loadEarlier: (sessionId: string) => Promise<void>) {
  return createRoot((dispose) => {
    const [request, setRequest] = createSignal<HistoryRevealRequest>()
    const [sessionId, setSessionId] = createSignal("source")
    const onMissing = vi.fn()
    const locating = createHistoryReveal({
      request, sessionId, loadEarlier, onMissing,
      entries: () => [],
      before: () => "earlier-cursor",
      viewport: () => null,
      scrollTo: () => undefined,
      openTurn: vi.fn(),
      onAlign: vi.fn(),
    })
    return { dispose, locating, onMissing, setRequest, setSessionId }
  })
}

it("clears the locating status when the active earlier page fails", async () => {
  const page = pendingPage()
  const loadEarlier = vi.fn(() => page.promise)
  const reveal = mountReveal(loadEarlier)
  try {
    expect(reveal.locating()).toBe(false)
    reveal.setRequest({ id: "older-message", token: 1, source: "search" })
    flush()
    expect(loadEarlier).toHaveBeenCalledWith("source")
    expect(reveal.locating()).toBe(true)
    page.reject(new Error("History read failed"))
    await vi.waitFor(() => expect(reveal.onMissing).toHaveBeenCalledOnce())
    expect(reveal.locating()).toBe(false)
  } finally {
    reveal.dispose()
  }
})

it("lets only the latest reveal own the status and clears it on navigation", async () => {
  const first = pendingPage()
  const second = pendingPage()
  const loadEarlier = vi.fn().mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise)
  const reveal = mountReveal(loadEarlier)
  try {
    reveal.setRequest({ id: "first-message", token: 1, source: "search" })
    flush()
    expect(reveal.locating()).toBe(true)

    reveal.setRequest({ id: "next-message", token: 2, source: "side-chat" })
    flush()
    expect(loadEarlier).toHaveBeenCalledTimes(2)
    first.reject(new Error("Superseded history read failed"))
    await expect(first.promise).rejects.toThrow("Superseded history read failed")
    expect(reveal.locating()).toBe(true)
    expect(reveal.onMissing).not.toHaveBeenCalled()

    reveal.setSessionId("destination")
    reveal.setRequest(undefined)
    flush()
    expect(reveal.locating()).toBe(false)
    second.reject(new Error("Closed history read failed"))
    await expect(second.promise).rejects.toThrow("Closed history read failed")
    expect(reveal.onMissing).not.toHaveBeenCalled()
  } finally {
    reveal.dispose()
  }
})
