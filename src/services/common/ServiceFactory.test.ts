import { afterEach, expect, it, vi } from "vitest"
import { apiClient } from "../api"
import { serviceFactory } from "./ServiceFactory"

afterEach(() => vi.restoreAllMocks())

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
