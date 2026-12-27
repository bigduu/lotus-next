import { createSignal, flush } from "solid-js"
import { render } from "@solidjs/web"
import { afterEach, expect, it, vi } from "vitest"
import { apiClient } from "@services/api"
import { AttachmentImage } from "./AttachmentImage"

const state = vi.hoisted(() => ({ paired: true }))
vi.mock("@services/api/pairedDevice", () => ({ paired: () => state.paired, pairingEnded: () => false }))
vi.mock("@services/api", () => ({
  apiClient: {
    resolveUrl: (path: string) => window.location.origin + "/api/v1/" + path,
    fetchRaw: vi.fn(),
  },
}))

afterEach(() => {
  vi.restoreAllMocks()
  vi.clearAllMocks()
  state.paired = true
})

it.each(["absolute", "root-relative"])("uses a revocable blob for %s paired Host attachments", async mode => {
  const path = "sessions/chat/attachments/image"
  const [src, setSrc] = createSignal(mode === "absolute" ? apiClient.resolveUrl(path) : "/api/v1/" + path)
  const fetch = vi.mocked(apiClient.fetchRaw).mockResolvedValue(new Response("fixture", {
    headers: { "Content-Type": "image/png" },
  }))
  const revoke = vi.fn()
  const original = URL
  vi.stubGlobal("URL", class extends original {
    static createObjectURL = () => "blob:preview"
    static revokeObjectURL = revoke
  })
  const container = document.createElement("div")
  const dispose = render(() => <AttachmentImage src={src()} alt="test" />, container)
  try {
    flush()
    const image = container.querySelector("img")!
    expect(image.hasAttribute("src")).toBe(false)
    expect(fetch).toHaveBeenCalledWith(path, { signal: expect.any(AbortSignal) })
    await vi.waitFor(() => { flush(); expect(image.getAttribute("src")).toBe("blob:preview") })
    setSrc("https://other/api/v1/" + path)
    flush()
    expect(revoke).toHaveBeenCalledWith("blob:preview")
    expect(fetch).toHaveBeenCalledOnce()
    expect(fetch.mock.calls[0][1]?.signal?.aborted).toBe(true)
  } finally {
    dispose()
    vi.unstubAllGlobals()
  }
})

it("leaves cookie images on the original URL", () => {
  state.paired = false
  const src = apiClient.resolveUrl("sessions/chat/attachments/image")
  const container = document.createElement("div")
  const dispose = render(() => <AttachmentImage src={src} alt="test" />, container)
  flush()
  expect(container.querySelector("img")?.getAttribute("src")).toBe(src)
  expect(apiClient.fetchRaw).not.toHaveBeenCalled()
  dispose()
})
