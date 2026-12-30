import { crc32 } from "./crc32"
import { safeLabel, validFiles, type DraftFile } from "./draftFiles"

// One explicitly chosen, unencrypted file. Never include a session identity,
// source path, picker grant, send request, tool state or credential.
export const exchangeLimit = 2 * 1024 * 1024
export const exchangeName = "Lotus-draft.json"
type Picture = { name: string; type: string; size: number; base64: string }
export type ExchangeContent = { text: string; images: Picture[]; files: DraftFile[] }
export type DraftPreview = ExchangeContent & { status: "draft" | "unconfirmed" }
export type DecodeImage = (url: string) => Promise<{ width: number; height: number }>

function requireValid(ok: unknown): asserts ok {
  if (!ok) throw new Error("Unsupported Lotus draft")
}
function plainText(value: string) {
  return typeof value === "string" && !value.includes("\0") && !/\p{Cs}/u.test(value)
}

// Bound the pixel allocation *before* handing bytes to either platform decoder.
function dimensions(image: Picture) {
  const { name, type, base64, size } = image
  requireValid(plainText(name) && safeLabel(name) && !name.includes("/") &&
    Number.isSafeInteger(size) && size > 0 && size <= 1024 * 1024 &&
    typeof base64 === "string" && base64.length === 4 * Math.ceil(size / 3))
  const data = atob(base64)
  requireValid(data.length === size && btoa(data) === base64)
  const u16 = (i: number) => data.charCodeAt(i) * 256 + data.charCodeAt(i + 1)
  const u32 = (i: number) => u16(i) * 65536 + u16(i + 2)
  if (type === "image/png") {
    requireValid(data.startsWith("\x89PNG\r\n\x1a\n\0\0\0\rIHDR") && data.endsWith("\0\0\0\0IEND\xaeB\x60\x82"))
    // AppKit can read dimensions from a damaged IDAT. Verify all chunk CRCs,
    // including the data, before displaying the file on either platform.
    const bytes = new Uint8Array(size)
    for (let i = 0; i < size; i++) bytes[i] = data.charCodeAt(i)
    let pixels = 0
    for (let offset = 8; offset < size;) {
      const chunk = data.slice(offset + 4, offset + 8)
      const length = u32(offset), end = offset + 8 + length
      requireValid(end + 4 <= size && crc32(bytes.subarray(offset + 4, end)) === u32(end) &&
        chunk !== "acTL" && (chunk !== "IHDR" || offset === 8) &&
        (chunk === "IEND" ? end + 4 === size && length === 0 : end + 4 < size))
      if (chunk === "IDAT") pixels += length
      offset = end + 4
    }
    requireValid(pixels)
    return [u32(16), u32(20)]
  }
  requireValid(type === "image/jpeg" && u16(0) === 0xffd8 && u16(size - 2) === 0xffd9)
  let frame: number[] | undefined
  for (let offset = 2; offset < size - 4;) {
    const marker = u16(offset), length = u16(offset + 2)
    requireValid(marker >= 0xff00 && length >= 2 && offset + 2 + length < size - 2)
    if (marker === 0xffc0 || marker === 0xffc2) {
      requireValid(!frame && length >= 11)
      frame = [u16(offset + 7), u16(offset + 5)]
    }
    if (marker === 0xffda) {
      requireValid(frame && length >= 8)
      return frame
    }
    offset += 2 + length
  }
  throw new Error("Missing JPEG frame")
}

export const imageSource = (item: Picture) => "data:" + item.type + ";base64," + item.base64

async function validate(draft: DraftPreview, decode: DecodeImage) {
  const { text, files, images, status } = draft
  requireValid((status === "draft" || status === "unconfirmed") && plainText(text) && text.length <= exchangeLimit &&
    validFiles(files) && files.every(file => plainText(file.name) &&
      file.parts.every(part => plainText(part.path) && plainText(part.text))) &&
    Array.isArray(images) && images.length <= 8 && (text || files.length || images.length))
  let budget = 8_000_000
  for (const picture of images) {
    const [width, height] = dimensions(picture)
    budget -= width * height
    requireValid(width > 0 && height > 0 && width <= 4096 && height <= 4096 && budget >= 0)
    const size = await decode(imageSource(picture))
    requireValid((size.width === width && size.height === height) ||
      (size.height === width && size.width === height))
  }
}

// A canonical projection deliberately drops runtime image IDs, preview URLs and
// the destination approval on reviewed files. ZIP entries are display names.
function serialize({ text, images, files, status }: DraftPreview) {
  return JSON.stringify({
    format: "lotus-draft", version: 1, status, text,
    images: images.map(({ name, type, size, base64 }) => ({ name, type, size, base64 })),
    files: files.map(({ name, parts }) => ({ name, parts: parts.map(({ path, text }) => ({ path, text })) })),
  })
}

export async function exportDraft(content: ExchangeContent, uncertain: boolean, decode: DecodeImage) {
  const draft: DraftPreview = { ...content, status: uncertain ? "unconfirmed" : "draft" }
  await validate(draft, decode)
  const json = serialize(draft)
  requireValid(new TextEncoder().encode(json).length <= exchangeLimit)
  return json
}

export async function previewDraft(bytes: Uint8Array, decode: DecodeImage): Promise<DraftPreview> {
  requireValid(bytes.length > 0 && bytes.length <= exchangeLimit)
  const json = new TextDecoder("utf-8", { fatal: true }).decode(bytes).trim()
  const draft: DraftPreview = JSON.parse(json)
  // Only our compact v1 output is accepted, including field order. Comparing
  // the projection also rejects duplicate status keys and nested unknown data.
  requireValid(serialize(draft) === json)
  await validate(draft, decode)
  return draft
}

export async function previewDraftFile(
  file: Pick<File, "name" | "size" | "arrayBuffer">, decode: DecodeImage, current: () => boolean,
) {
  requireValid(safeLabel(file.name) && !file.name.includes("/") && /\.json$/i.test(file.name) && file.size <= exchangeLimit)
  const bytes = new Uint8Array(await file.arrayBuffer())
  if (!current()) return
  requireValid(bytes.length === file.size)
  return previewDraft(bytes, decode)
}

export function confirmedDraft(draft: DraftPreview) {
  if (draft.status !== "draft") return
  return {
    text: draft.text,
    images: draft.images.map(image => ({ ...image, id: crypto.randomUUID() })),
    files: draft.files,
  }
}
