import { expect, test } from "nsh/test"
import { crc32 } from "../../src/shared/utils/crc32"
import { composerApp, knownImageRoute } from "./composerHarness"
import { readPictures, skippedImages, splitDrop } from "./DropImages"
import { reviewImages } from "./ImageAdmission"
import { pngSample } from "./PngDropFixture"

test("CRC32 resumes from the previous checksum at arbitrary byte boundaries", () => {
  const digits = new TextEncoder().encode("123456789")
  expect(crc32(digits)).toBe(0xcbf43926)
  for (let cut = 0; cut <= digits.length; cut++) {
    const prior = crc32(digits.subarray(0, cut))
    expect(crc32(digits.subarray(cut), prior)).toBe(0xcbf43926)
  }
})

function picture(bytes: Uint8Array, onRead?: () => void) {
  const type = "image/png", name = "selected.png"
  const file = onRead ? { name, type, size: bytes.length, arrayBuffer: async () => {
    onRead()
    return bytes.buffer
  } } as File : new File([bytes], name, { type })
  return splitDrop({ uris: [], links: [], mimeTypes: [type],
    files: [{ name, type, size: file.size, file, status: "read" }] }).pictures
}

for (const shape of ["small", "large", "split", "many"] as const) {
  test("PNG checks late corruption and yields only for heavy scans · " + shape, async () => {
    const bytes = pngSample(shape)
    const image = await readPictures([], picture(bytes), () => true)
    expect(image?.[0].size).toBe(bytes.length)
    expect(image?.[0].type).toBe("image/png")

    // A corrupt chunk never reaches Image.getSize. The timer can only
    // advance if the scan itself gives the host an opportunity to run.
    bytes[bytes.length - 40] ^= 1 // Last byte before the CRC preceding the original IDAT.
    let turns = 0, beforeFinish = 0, timer = 0
    const invalid = picture(bytes, () => {
      timer = setInterval(() => { turns++ }, 1)
    })
    try {
      await expect(readPictures([], invalid, () => {
        beforeFinish = turns
        return true
      })).rejects.toThrow("PNG")
    } finally {
      clearInterval(timer)
    }
    if (shape === "small") expect(beforeFinish).toBe(0)
    else expect(beforeFinish).toBeGreaterThan(1)
  })
}

test("a session switch during PNG validation stops before the next file or stale session recheck", async () => {
  const app = await composerApp("one", knownImageRoute, {}, undefined, "a1".repeat(16), true)
  const input = "id:message-input"
  await app.waitFor("text:First session")
  await app.type(input, "Original")
  await app.waitUntil(() => app.enabled("id:send"))
  const before = app.requests().length
  await app.press("id:interrupt-png")
  await app.dropFiles(input, ["file:///tmp/note.txt"])
  await app.waitFor("text:Second session")
  await app.waitUntil(() => app.texts().some(value => value.startsWith("interrupted-")))
  expect(app.shows("text:interrupted-true-1")).toBe(true)
  // The second chat performs its own owner check when loading orchestration.
  const reads = app.requests().slice(before)
  const switched = reads.findIndex(r => r.url.endsWith("/history/two"))
  expect(switched).toBeGreaterThan(0)
  expect(reads.slice(0, switched).filter(r => r.url.endsWith("/bootstrap")).length).toBe(1)
  expect(reads.filter(r => r.url.endsWith("/sessions/one")).length).toBe(1)
  expect(app.shows("id:photo-0")).toBe(false)
  expect(app.shows("id:insert-paths")).toBe(false)
  expect(app.texts().includes(skippedImages())).toBe(false)
  expect(app.texts().includes(reviewImages())).toBe(false)
  expect(app.value(input)).toBe("")
  await app.press("id:session-one")
  await app.waitFor("text:First session")
  expect(app.value(input)).toBe("Original")
  await app.waitUntil(() => app.enabled("id:send"))
  await app.dropFiles(input, [new URL("./fixtures/icon.png", import.meta.url).href])
  await app.waitFor("id:photo-0")
  expect(app.requests().some(r => r.method === "POST" && r.url.endsWith("/api/v1/chat"))).toBe(false)
})
