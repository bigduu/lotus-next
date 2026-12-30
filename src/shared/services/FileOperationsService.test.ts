import { beforeEach, expect, it, vi } from "vitest"
import { save } from "@tauri-apps/plugin-dialog"
import { readFile, writeFile } from "@tauri-apps/plugin-fs"
import { FileOperationsService, readDroppedImage } from "./FileOperationsService"

vi.mock("@/utils/environment", () => ({ isTauriEnvironment: () => true }))
vi.mock("@tauri-apps/plugin-dialog", () => ({ save: vi.fn() }))
vi.mock("@tauri-apps/plugin-fs", () => ({ readFile: vi.fn(), writeFile: vi.fn(), writeTextFile: vi.fn() }))

beforeEach(() => {
  vi.mocked(readFile).mockReset()
  vi.mocked(save).mockResolvedValue("/tmp/browser-screenshot.jpg")
})

it.each(["/Users/me/图片 1.png", "D:\\截图\\frame_85s_menu.png", "C:/Screenshots/file.png"])(
  "uses the scoped filesystem read for the exact dropped path %s", async path => {
    const bytes = Uint8Array.of(137, 80, 78, 71)
    vi.mocked(readFile).mockResolvedValue(bytes)
    expect(await readDroppedImage(path)).toBe(bytes)
    expect(readFile).toHaveBeenCalledWith(path)
  },
)

it.each(["photo.png", "file:///photo.png", "https://example.org/a.png", "\\\\host\\share\\a.png",
  "//host/share/a.png", "\\\\?\\C:\\a.png", "C:\\a.png:b.png", "C:\\NUL.png", "/tmp/../a.png", "/tmp/a\n.png"])(
  "rejects non-local or ambiguous paths before reading %s", async path => {
    await expect(readDroppedImage(path)).rejects.toThrow()
    expect(readFile).not.toHaveBeenCalled()
  },
)

it("writes JPEG bytes selected by the native save dialog", async () => {
  const bytes = Uint8Array.of(0xff, 0xd8, 0xff)
  const result = await FileOperationsService.saveBinaryFile(
    bytes,
    [{ name: "JPEG 图像", extensions: ["jpg"] }],
    "browser-screenshot.jpg",
  )

  expect(save).toHaveBeenCalledWith({
    filters: [{ name: "JPEG 图像", extensions: ["jpg"] }],
    defaultPath: "browser-screenshot.jpg",
  })
  expect(writeFile).toHaveBeenCalledWith("/tmp/browser-screenshot.jpg", bytes)
  expect(result).toEqual({ filename: "browser-screenshot.jpg", success: true })
})
