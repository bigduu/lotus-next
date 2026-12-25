import { expect, test, vi } from "vitest"
import { readPickedFilePreview, readPickedZipText } from "@shared/services/FileOperationsService"
import { fileSnapshot } from "./fileSnapshot"

vi.mock("@shared/services/FileOperationsService", () => ({
  readPickedFilePreview: vi.fn(),
  readPickedZipText: vi.fn(),
}))

test("inserts UTF-8 without the private parent path and keeps embedded fences inside the excerpt", async () => {
  vi.mocked(readPickedFilePreview).mockResolvedValue({ mime: "text/plain", base64: Buffer.from("正文\n```").toString("base64") })
  await expect(fileSnapshot("C:\\private\\a.md")).resolves.toBe('[File] "a.md"\n````text\n正文\n```\n````')
})

test("rejects a binary preview and unexpected or incomplete ZIP results", async () => {
  vi.mocked(readPickedFilePreview).mockResolvedValue({ mime: "image/png", base64: "AAAA" })
  await expect(fileSnapshot("/profile.png")).rejects.toThrow()
  vi.mocked(readPickedZipText).mockResolvedValue([{ name: "other", size: 5, text: "wrong" }])
  await expect(fileSnapshot("/docs.zip", ["selected"])).rejects.toThrow()
  await expect(fileSnapshot("/docs.zip", ["selected", "other"])).rejects.toThrow()
})
