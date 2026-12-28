import { expect, it, vi } from "vitest"
import { createRetryableImport } from "./createRetryableImport"
import { isClaimedLocalPreloadError } from "./preloadErrorPolicy"

it("shares the pending module and reuses a successful retry across mounts", async () => {
  const first = new Error("entry unavailable")
  const second = new Error("still offline")
  const feature = { name: "board" }
  const download = vi.fn<(attempt: number) => Promise<typeof feature>>()
    .mockRejectedValueOnce(first)
    .mockRejectedValueOnce(second)
    .mockResolvedValueOnce(feature)
  const load = createRetryableImport(() => download(0), download)
  expect(download).not.toHaveBeenCalled()
  const pending = load()
  expect(load()).toBe(pending)
  await expect(pending).rejects.toBe(first)
  expect(isClaimedLocalPreloadError(first)).toBe(true)
  expect(download).toHaveBeenCalledTimes(1)
  await expect(load()).rejects.toBe(second)
  expect(isClaimedLocalPreloadError(second)).toBe(true)
  expect(download).toHaveBeenCalledTimes(2)
  const retry = load()
  expect(load()).toBe(retry)
  await expect(retry).resolves.toBe(feature)
  expect(load()).toBe(retry)
  expect(download.mock.calls).toEqual([[0], [1], [2]])
})
