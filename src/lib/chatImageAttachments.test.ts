import { expect, it } from "vitest"
import { imageFailureKey, localImageAttachment, splitImageDrop } from "./chatImageAttachments"

it("distinguishes older desktop permission errors from file failures", () => {
  expect(imageFailureKey("Command read_local_image not allowed by ACL")).toBe("image_attach_update")
  expect(imageFailureKey("preview_large")).toBe("image_attach_too_large")
  expect(imageFailureKey(new Error("preview_unsupported"))).toBe("image_attach_unsupported")
  expect(imageFailureKey("preview_denied")).toBe("image_attach_failed")
  expect(imageFailureKey(new Error("missing /Users/private/file.png"))).toBe("image_attach_failed")
})

it("separates supported desktop images without changing the order of references", () => {
  const images = ["C:\\img\\Photo.JPG", "/p.jpeg", "/图.PNG", "/animated.gif", "/x.WebP", "/img.jfif"]
  const references = ["/notes.jpg.md", "/image.png/data", "/design.svg"]
  expect(splitImageDrop([references[0], ...images, ...references.slice(1)])).toEqual({ images, references })
})

it.each(["YQ==", "YWI=", "YWJj"])("keeps the desktop MIME and exact length of %s", base64 => {
  const url = "data:image/webp;base64," + base64
  expect(localImageAttachment("photo.jpg", url)).toMatchObject({
    name: "photo.jpg", type: "image/webp", base64, url, size: atob(base64).length,
  })
})

it.each(["", "data:image/png;base64,", "data:text/plain;base64,YQ==", "file:///image.jpg"])(
  "rejects an unusable image response %s", url => {
    expect(() => localImageAttachment("photo.jpg", url)).toThrow()
  },
)
