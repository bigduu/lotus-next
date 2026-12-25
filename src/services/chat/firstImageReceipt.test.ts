import { afterEach, expect, it, vi } from "vitest"
import { apiClient } from "@services/api"
import { checkFirstImageReceipt } from "./firstImageReceipt"

const id = "e1af8ba5-18b3-4b1f-a13d-33ffe7ac5f8f"
const original = { message: "test", images: [{ base64: "YQ==" }], execution: { model: "previous" } }
const body = JSON.stringify(original)

afterEach(() => { vi.restoreAllMocks() })

it.each([
  [{ status: "committed", session_id: "a", message_id: "b" }, { status: "committed", sessionId: "a", messageId: "b" }],
  [{ status: "not_admitted" }, { status: "not_admitted" }],
  [{ status: "rejected", error: { message: "Check the selected model" } }, { status: "rejected", message: "Check the selected model" }],
  [{ status: "committed", session_id: "a" }, { status: "unknown" }],
  [{ status: "rejected" }, { status: "unknown" }],
  [{ status: "started" }, { status: "unknown" }],
])("checks the original first image submission and validates %j", async (response, expected) => {
  const post = vi.spyOn(apiClient, "post").mockResolvedValue(response)
  expect(await checkFirstImageReceipt({ id, body })).toEqual(expected)
  expect(post).toHaveBeenCalledExactlyOnceWith("chat/recover", original, { headers: { "Idempotency-Key": id } })
})

it("does not submit malformed, later-turn or text-only drafts to first-image recovery", async () => {
  const post = vi.spyOn(apiClient, "post")
  for (const value of ["not-json", JSON.stringify({ ...original, session_id: "existing" }), '{"message":"text"}']) {
    expect(await checkFirstImageReceipt({ id, body: value })).toEqual({ status: "unknown" })
  }
  expect(post).not.toHaveBeenCalled()
})
