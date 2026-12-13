import { afterEach, describe, expect, it, vi } from "vitest"
import { apiClient } from "../api"
import { normalizeCategory, readCategory, writeCategory } from "./sessionCategory"

const target = { id: "root/a", projectId: "p", createdAt: "2026-01-01T00:00:00Z" }
const reply = (category: string | null, revision: number, override = {}) => Response.json({
  session: { id: target.id, project_id: target.projectId, kind: "root", created_at: target.createdAt,
    category, updated_at: "2026-01-02T00:00:00Z", ...override },
}, { headers: { ETag: `"${revision}"` } })
afterEach(() => vi.restoreAllMocks())

describe("Root category editing", () => {
  it("matches Host scalar, whitespace and control character rules", () => {
    expect(normalizeCategory("  __new__ ")).toBe("__new__")
    expect(normalizeCategory("*")).toBe("*")
    expect(normalizeCategory("🐼".repeat(80))).toBe("🐼".repeat(80))
    for (const invalid of ["", "  ", "\tLabel", "bad\u0085name", "🐼".repeat(81), "\ud800"]) {
      expect(normalizeCategory(invalid)).toBeNull()
    }
  })

  it("uses the exact acknowledged revision for nullable undo without rereading", async () => {
    const send = vi.spyOn(apiClient, "fetchRaw").mockResolvedValueOnce(reply(null, 5))
      .mockResolvedValueOnce(reply("*", 6)).mockResolvedValueOnce(reply(null, 7))
    const original = await readCategory(target)
    const saved = await writeCategory(original, "*")
    await writeCategory(saved, original.category)
    expect(send).toHaveBeenCalledTimes(3)
    for (const [call, tag, category] of [[2, '"5"', "*"], [3, '"6"', null]] as const) {
      expect(send).toHaveBeenNthCalledWith(call, "sessions/root%2Fa", expect.objectContaining({
        method: "PATCH", body: JSON.stringify({ category }), headers: { "If-Match": tag },
      }))
    }
  })

  it.each([{ kind: "child" }, { project_id: "other" }, { id: "other" }, { created_at: "2026-02-01T00:00:00Z" }, { category: undefined }])(
    "rejects mismatched or incomplete detail (%j)", async (override) => {
      vi.spyOn(apiClient, "fetchRaw").mockResolvedValueOnce(reply(null, 5, override))
      await expect(readCategory(target)).rejects.toThrow()
    },
  )

  it("does not turn a newer readback into permission to undo over another edit", async () => {
    vi.spyOn(apiClient, "fetchRaw").mockResolvedValueOnce(reply(null, 5)).mockResolvedValueOnce(reply("Support", 7))
    await expect(writeCategory(await readCategory(target), "Support")).rejects.toThrow()
  })
})
