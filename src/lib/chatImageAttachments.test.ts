import { expect, it } from "vitest"
import { droppedImageFile, splitImageDrop } from "./chatImageAttachments"

it("separates supported desktop images without changing the order of references", () => {
  const images = ["C:\\img\\Photo.JPG", "/p.jpeg", "/图.PNG", "/animated.gif", "/x.WebP", "/img.jfif"]
  const references = ["/notes.jpg.md", "/image.png/data", "/design.svg"]
  expect(splitImageDrop([references[0], ...images, ...references.slice(1)])).toEqual({ images, references })
})

it.each([
  ["\x89PNG\r\n\x1a\n", "image/png"],
  ["\xff\xd8\xff", "image/jpeg"],
  ["GIF87a", "image/gif"],
  ["GIF89a", "image/gif"],
  ["RIFF1234WEBP", "image/webp"],
])("derives the MIME from %s and preserves the exact file bytes", (header, type) => {
  const bytes = Uint8Array.from(header + "\x00\xff", char => char.charCodeAt(0))
  expect(droppedImageFile("界面 1.PNG", bytes)).toMatchObject({
    name: "界面 1.PNG", type, size: bytes.length,
  })
})

it.each(["", "<svg/>", "GIF", "RIFF1234WAVE", "PNG"])("rejects %s renamed as PNG", data => {
  expect(droppedImageFile("photo.png", new TextEncoder().encode(data))).toBe("unsupported")
})

it("limits native drops to 10 MiB before building a data URL", () => {
  const max = 10 * 1024 * 1024
  const bytes = new Uint8Array(max + 1)
  bytes.set([0xff, 0xd8, 0xff])
  expect(droppedImageFile("photo.jpg", bytes)).toBe("tooLarge")
  expect(droppedImageFile("photo.jpg", bytes.subarray(0, max))).toMatchObject({ size: max })
})
