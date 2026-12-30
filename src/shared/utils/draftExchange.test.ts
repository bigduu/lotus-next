import { expect, it, vi } from "vitest"
import { confirmedDraft, exchangeLimit, exportDraft, previewDraft, previewDraftFile } from "./draftExchange"
import { fileMessage } from "./draftFiles"

const encode = (text: string) => new TextEncoder().encode(text)
const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII="
const decode = async () => ({ width: 1, height: 1 })
const photo = { id: "runtime", name: "test.png", type: "image/png", size: 68, base64: png, url: "file:///private" }
const part = { path: "docs/report.txt", text: "line\nwith " + "\x60".repeat(3), source: "/secret" }
const archive = { name: "reports.zip", parts: [part], destination: "workspace" }
const source = {
  text: "Draft 🦀\n", files: [archive], images: [photo],
  request: { authorization: "never-serialize", id: "request" }, backend: "internal",
}

it("round-trips only the reviewed content with fresh image IDs and no destination approval", async () => {
  const json = await exportDraft(source, false, decode)
  expect(json).not.toMatch(/private|runtime|secret|workspace|never-serialize|request|internal/)
  const preview = await previewDraft(encode(json), decode)
  expect(preview.status).toBe("draft")
  const imported = confirmedDraft(preview)!
  expect(imported.images[0]).toEqual({ id: expect.any(String), name: photo.name, type: photo.type, size: 68, base64: png })
  expect(imported.images[0].id).not.toBe(photo.id)
  expect(imported.files).toEqual([{ name: archive.name, parts: [{ path: part.path, text: part.text }] }])
  const message = fileMessage(imported.text, imported.files)
  expect(message).toContain('[File] "reports.zip/docs/report.txt"')
  expect(message).toContain("\x60".repeat(4) + "text\n" + part.text)
  expect(await exportDraft(imported, false, decode)).toBe(json)
})

it("keeps a possibly sent message readable but never restores it as an editable draft", async () => {
  const json = await exportDraft(source, true, decode)
  const preview = await previewDraft(encode(json), decode)
  expect(preview.text).toBe(source.text)
  expect(confirmedDraft(preview)).toBeUndefined()
  for (const ambiguous of [
    json.replace('"unconfirmed"', '"unconfirmed","status":"draft"'),
    json.replace('"version":1', '"version":2'),
    json.replace('"parts"', '"destination":"old","parts"'),
    json.replace('"type"', '"id":"old","type"'),
  ]) await expect(previewDraft(encode(ambiguous), decode)).rejects.toThrow()
})

it("rejects incomplete files, unsafe names, paths and invalid Unicode in both directions", async () => {
  const embedded = (path: string) => [{ ...archive, parts: [{ ...part, path }] }]
  for (const invalid of [
    { text: "", files: [], images: [] },
    { text: "\ud800" }, { text: "binary\0" }, { files: embedded("../private.txt") },
    { files: embedded("/root/name.txt") }, { files: embedded("C:\\docs\\source.txt") },
    { files: embedded("docs/x\u202e.txt") }, { files: embedded("nested.zip") },
    { files: [{ ...archive, name: "/source.zip" }] }, { files: [archive, archive] },
    { files: [{ ...archive, parts: [{ ...part, text: "x".repeat(256 * 1024 + 1) }] }] },
  ]) await expect(exportDraft({ ...source, ...invalid }, false, decode)).rejects.toThrow()
  const json = await exportDraft(source, false, decode)
  for (const raw of [encode(json.replace(part.path, "../bad.txt")), encode(json.slice(1)), Uint8Array.of(255)])
    await expect(previewDraft(raw, decode)).rejects.toThrow()
})

it("limits the encoded byte count before opening or saving", async () => {
  const empty = { files: [], images: [], text: "x" }
  const overhead = (await exportDraft(empty, false, decode)).length - 1
  const edge = { ...empty, text: "a".repeat(exchangeLimit - overhead) }
  const json = await exportDraft(edge, false, decode)
  expect((await previewDraft(encode(json), decode)).text.length).toBe(edge.text.length)
  await expect(previewDraft(encode(json + " "), decode)).rejects.toThrow()
  await expect(exportDraft({ ...edge, text: edge.text.slice(1) + "é" }, false, decode)).rejects.toThrow()
})

it("admits only small, canonical raster bytes with bounded dimensions and a successful platform decode", async () => {
  const platform = vi.fn(decode)
  const corrupt = btoa(atob(png).slice(0, 41) + "\0\0" + atob(png).slice(43))
  const large = btoa(atob(png).slice(0, 16) + "\x7f" + atob(png).slice(17))
  for (const invalid of [
    { type: "image/jpeg" }, { type: "image/svg+xml" }, { size: 67 }, { base64: png.slice(0, -1) + "!" },
    { base64: large }, { base64: corrupt }, { name: "/private/image.png" }, { size: 1024 * 1024 + 1 },
    { base64: btoa("not a png"), size: 9 },
  ]) await expect(exportDraft({ ...source, images: [{ ...photo, ...invalid }] }, false, platform)).rejects.toThrow()
  expect(platform).not.toHaveBeenCalled()
  const json = await exportDraft(source, false, platform)
  expect(platform).toHaveBeenCalledWith("data:image/png;base64," + png)
  await expect(previewDraft(encode(json), async () => ({ width: 32, height: 32 }))).rejects.toThrow()
  await expect(previewDraft(encode(json), async () => { throw Error("corrupt") })).rejects.toThrow()
})

it("rejects a late read after the destination changes and checks the actual picked byte count", async () => {
  const json = await exportDraft(source, false, decode)
  const read = vi.fn(async () => encode(json).buffer)
  const file = { name: "chosen.json", size: encode(json).length, arrayBuffer: read }
  const platform = vi.fn(decode)
  for (const invalid of [{ name: "raw.txt" }, { name: "../draft.json" }, { size: exchangeLimit + 1 }])
    await expect(previewDraftFile({ ...file, ...invalid }, platform, () => true)).rejects.toThrow()
  expect(read).not.toHaveBeenCalled()
  await expect(previewDraftFile({ ...file, size: 1 }, platform, () => true)).rejects.toThrow()
  let current = true
  const result = previewDraftFile(file, platform, () => current)
  current = false
  expect(await result).toBeUndefined()
  expect(platform).not.toHaveBeenCalled()
})
