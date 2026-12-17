import { afterEach, expect, it, vi } from "vitest"
import { apiClient } from "@services/api"
import { confirmCheckpoint, previewCheckpoint, type CheckpointPreview } from "./checkpointRestore"

const preview: CheckpointPreview = {
  session_id: "a/b", target_message_id: "target", preview_token: "d".repeat(64),
  messages_removed: 2, later_messages: [], files: [{ path: "target", action: "restore_modified" }],
}

afterEach(() => { vi.restoreAllMocks() })

it("binds both requests to one encoded session and rejects a contradictory success", async () => {
  const post = vi.spyOn(apiClient, "postOnce").mockResolvedValueOnce(preview)
    .mockResolvedValueOnce({ ...preview, success: true, restore_files: false })
    .mockResolvedValueOnce({ ...preview, success: true, restore_files: true, preview_token: "e".repeat(64) })
  const checked = await previewCheckpoint("a/b", "target")
  await expect(confirmCheckpoint(checked)).rejects.toThrow("Unconfirmed")
  expect(post.mock.calls).toEqual([
    ["sessions/a%2Fb/checkpoint/preview", { target_message_id: "target" }, { redirect: "error" }],
    ["sessions/a%2Fb/checkpoint/confirm", { target_message_id: "target", preview_token: preview.preview_token }, { redirect: "error" }],
  ])
  await expect(confirmCheckpoint(checked)).rejects.toThrow("Unconfirmed")
})

it("refuses an unknown file operation or different message in the preview", async () => {
  vi.spyOn(apiClient, "postOnce").mockResolvedValueOnce({ ...preview, files: [{ path: "target", action: "other" }] })
    .mockResolvedValueOnce({ ...preview, target_message_id: "other" })
  await expect(previewCheckpoint("a/b", "target")).rejects.toThrow("Invalid")
  await expect(previewCheckpoint("a/b", "target")).rejects.toThrow("Invalid")
})
