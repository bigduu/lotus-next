import { afterEach, expect, it, vi } from "vitest"
import { apiClient } from "../api"
import { serviceFactory } from "./ServiceFactory"

afterEach(() => vi.restoreAllMocks())

it("checks a sample once with the selected Host and refuses redirects", async () => {
  const post = vi.spyOn(apiClient, "postOnce").mockResolvedValue({})
  const signal = new AbortController().signal
  await serviceFactory.previewKeywordMasking("example", [], signal)
  expect(post).toHaveBeenCalledExactlyOnceWith("bamboo/keyword-masking/preview", { text: "example", entries: [] }, {
    signal, redirect: "error", cache: "no-store", referrerPolicy: "no-referrer",
  })
})

it("does not turn a failed rule read into an empty policy or log the Host error", async () => {
  const error = new Error("synthetic private detail")
  vi.spyOn(apiClient, "get").mockRejectedValue(error)
  const log = vi.spyOn(console, "error").mockImplementation(() => {})
  await expect(serviceFactory.getKeywordMaskingConfig()).rejects.toBe(error)
  expect(log).not.toHaveBeenCalled()
})

it("retains only proxy status and never posts credentials during a read", async () => {
  vi.spyOn(apiClient, "get").mockResolvedValue({ revision: 3, configured: true, username: "unexpected", password: "unexpected" })
  const post = vi.spyOn(apiClient, "post")
  expect(await serviceFactory.getProxyAuthStatus()).toEqual({ revision: 3, configured: true })
  expect(post).not.toHaveBeenCalled()
})

it("clears proxy auth explicitly without a password or a placeholder", async () => {
  const post = vi.spyOn(apiClient, "post").mockResolvedValue({ success: true })
  await serviceFactory.updateProxyAuth(4, { action: "clear" })
  expect(post).toHaveBeenCalledWith("bamboo/proxy-auth", { expected_revision: 4, action: "clear" })
})
