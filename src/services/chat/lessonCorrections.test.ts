import { expect, it, vi } from "vitest"
import { apiClient } from "@services/api"
import { listLessons, applyCorrection } from "./lessonCorrections"

vi.mock("@services/api", () => ({ apiClient: { get: vi.fn(), postOnce: vi.fn() } }))
const item = { target: "ticket", id: "A", scope: "project", title: "Strict answers", can_skip: true, can_withdraw: true, pending: false } as const

it("loads only on demand and never guesses a source or permission", async () => {
  expect(apiClient.get).not.toHaveBeenCalled()
  vi.mocked(apiClient.get).mockResolvedValueOnce({ items: [item] })
  expect(await listLessons("s/1", "r?")).toEqual([item])
  expect(apiClient.get).toHaveBeenCalledWith("sessions/s%2F1/messages/r%3F/corrections", expect.objectContaining({ cache: "no-store" }))
  for (const items of [[item, item], [{ ...item, scope: "unknown" }], [{ ...item, can_withdraw: "true" }], [{ ...item, id: "" }]]) {
    vi.mocked(apiClient.get).mockResolvedValueOnce({ items })
    await expect(listLessons("s", "r")).rejects.toThrow()
  }
})

it("requires an explicit matching receipt, including a distinct pending state", async () => {
  vi.mocked(apiClient.postOnce).mockResolvedValueOnce({ status: "pending" }).mockResolvedValueOnce({ status: "withdrawn" })
  expect(await applyCorrection("s", "r", "ticket", "withdraw")).toBe("pending")
  expect(apiClient.postOnce).toHaveBeenCalledWith("sessions/s/messages/r/corrections", { target: "ticket", action: "withdraw" }, { redirect: "error" })
  await expect(applyCorrection("s", "r", "ticket", "once")).rejects.toThrow()
})

it("can retry a pending withdrawal after restart without keeping a title", async () => {
  const pending = { ...item, title: "", pending: true, can_skip: false }
  vi.mocked(apiClient.get).mockResolvedValueOnce({ items: [pending] })
  expect(await listLessons("s", "r")).toEqual([pending])
})
