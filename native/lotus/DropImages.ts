import { lstat, readFile } from "fs/promises"
import { Image, type ViewProps } from "nsh"
import { crc32 } from "../../src/shared/utils/crc32"
import { safeLabel } from "../../src/shared/utils/draftFiles"
import {
  checkImageCount, checkImageSizes, imageAttachment, imageSizeError, imageTypeForName, supportedImage, type Attachment,
} from "./attachments"
import { filePath } from "./FileReferences"
import { localize as l, text as tr } from "./preferences"

export type FileDrop = Parameters<NonNullable<ViewProps["onFileDrop"]>>[0]
type DropContent = Pick<FileDrop, "uris" | "mimeTypes" | "links" | "files">
type Picture = { name: string } & ({ path: string } | { item: FileDrop["files"][number] })
type Source = { name: string; size: number; read(): Promise<Uint8Array> }
type Failure = "read" | "format"

// Even the file name may be private when a grant is missing or invalid.
export const skippedImages = (reason: Failure = "format") => reason === "read" ? l(
  "有图片无法读取。请检查文件权限，或点击“{{picker}}”重新选择。",
  "Could not read one or more images. Check file access or select “{{picker}}” to try again.",
  "有圖片無法讀取。請檢查檔案權限，或按一下「{{picker}}」重新選取。",
  "読み込めない画像があります。アクセス権を確認するか、「{{picker}}」で選び直してください。",
  "Impossible de lire certaines images. Vérifiez les autorisations ou réessayez avec « {{picker}} ».",
  "कुछ चित्र पढ़े नहीं जा सके। फ़ाइल की अनुमति जाँचें या “{{picker}}” से चित्र दोबारा चुनें।",
).replace("{{picker}}", tr("add_images_9f0d4e46")) : l(
  "已跳过格式不支持或损坏的图片。请使用 PNG、JPEG、GIF 或 WebP。",
  "Skipped damaged or unsupported images. Use PNG, JPEG, GIF or WebP.",
  "已略過格式不支援或損毀的圖片。請使用 PNG、JPEG、GIF 或 WebP。",
  "破損した画像や非対応の画像を除外しました。PNG、JPEG、GIF、WebP を使用してください。",
  "Images endommagées ou non prises en charge ignorées. Utilisez PNG, JPEG, GIF ou WebP.",
  "खराब या असमर्थित चित्र छोड़ दिए गए। PNG, JPEG, GIF या WebP का उपयोग करें।",
)

// Finder gives URLs. A promised file (e.g. a dragged screenshot) can arrive
// instead as a File. The two lists describe distinct entries, not pairs.
export function splitDrop(event: DropContent) {
  const references: string[] = [], pictures: Picture[] = []
  for (const uri of event.uris) {
    const path = filePath(uri)
    if (!path) continue
    const name = path.slice(path.lastIndexOf("/") + 1)
    if (imageTypeForName(name)) pictures.push({ name, path })
    else references.push(uri)
  }
  for (const item of event.files) {
    if (imageTypeForName(item.name) || supportedImage.test(item.type)) pictures.push({ name: item.name, item })
  }
  return { references, pictures }
}

export function dropHint({ uris, mimeTypes }: Pick<FileDrop, "uris" | "mimeTypes">) {
  const { references, pictures } = splitDrop({ uris, mimeTypes, links: [], files: [] })
  const images = pictures.length || mimeTypes.slice(uris.length).some(type => supportedImage.test(type))
  if (images && references.length) return l(
    "松开以添加图片并引用文件", "Drop to attach images and reference files", "放開以新增圖片並引用檔案",
    "ドロップして画像を添付しファイルを参照", "Déposez pour joindre les images et référencer les fichiers",
    "चित्र जोड़ने और फ़ाइलों का संदर्भ देने के लिए छोड़ें",
  )
  if (images) return l(
    "松开以添加图片", "Drop to add images", "放開以新增圖片", "ドロップして画像を添付",
    "Déposez pour joindre les images", "चित्र जोड़ने के लिए छोड़ें",
  )
  return references.length ? l(
    "松开以引用文件", "Drop to reference files", "放開以引用檔案", "ドロップしてファイルを参照",
    "Déposez pour référencer les fichiers", "फ़ाइलों का संदर्भ देने के लिए छोड़ें",
  ) : ""
}

const pngSliceBytes = 64 * 1024
const pngSliceChunks = 512

// As in Bodhi, the suffix selects a candidate but the bytes decide its MIME.
async function rasterType(bytes: Uint8Array, current: () => boolean) {
  const n = bytes.length
  if (n < 16) return
  const tag = (offset: number, length: number) => String.fromCharCode(...bytes.subarray(offset, offset + length))
  const view = new DataView(bytes.buffer, bytes.byteOffset, n)
  if (tag(0, 3) === "\xff\xd8\xff" && tag(n - 2, 2) === "\xff\xd9") return "image/jpeg"
  if (/^GIF8[79]a$/.test(tag(0, 6)) && bytes[n - 1] === 0x3b) return "image/gif"
  if (tag(0, 4) === "RIFF" && view.getUint32(4, true) === n - 8 &&
    tag(8, 7) === "WEBPVP8" && " LX".includes(tag(15, 1))) return "image/webp"
  if (tag(0, 16) !== "\x89PNG\r\n\x1a\n\0\0\0\rIHDR") return
  // The size reader can recognise a PNG even with corrupt pixel data.
  // Bound both a single large IDAT and runs of tiny or empty chunks. Carry
  // the work budget across chunks, but reset the checksum for each one.
  let data = 0, remaining = pngSliceBytes, chunks = 0
  for (let i = 8; i + 12 <= n;) {
    const length = view.getUint32(i), end = i + 8 + length, chunk = tag(i + 4, 4)
    if (end + 4 > n) return
    let crc = 0
    for (let start = i + 4; start < end;) {
      if (!remaining || chunks === pngSliceChunks) {
        // A future timer returns control to NSH for input and navigation.
        await new Promise<void>(resolve => setTimeout(resolve, 1))
        if (!current()) return
        remaining = pngSliceBytes
        chunks = 0
      }
      const next = Math.min(end, start + remaining)
      crc = crc32(bytes.subarray(start, next), crc)
      remaining -= next - start
      start = next
    }
    if (crc !== view.getUint32(end)) return
    chunks++
    if (chunk === "IEND") return end + 4 === n && length === 0 && data > 0 ? "image/png" : undefined
    if (chunk === "IHDR" && i !== 8) return
    if (chunk === "IDAT") data += length
    i = end + 4
  }
}

// Never pass a local URL to the image loader. Read the dimensions from the
// selected bytes alone, then release the temporary URL.
async function pictureAttachment(name: string, bytes: Uint8Array, current: () => boolean) {
  const type = await rasterType(bytes, current)
  if (!type || !current()) return
  const url = URL.createObjectURL(new Blob([bytes], { type }))
  try {
    const size = await Image.getSize(url)
    if (current() && size.width > 0 && size.height > 0) return imageAttachment(name, type, bytes)
  } finally {
    URL.revokeObjectURL(url)
  }
}

async function source(picture: Picture, current: () => boolean): Promise<Source | Failure> {
  const { name } = picture
  if (!safeLabel(name) || name.includes("/")) return "read"
  if ("item" in picture) {
    const { item } = picture, { file, size, type } = item
    if (item.status !== "read" || !file || file.name !== name || file.size !== size || file.type !== type) return "read"
    if (type && type !== "application/octet-stream" && !supportedImage.test(type)) return "format"
    return { name, size, read: async () => new Uint8Array(await file.arrayBuffer()) }
  }
  // Only NSH's exact path grant from this onFileDrop is needed. No directory
  // traversal, sibling reads or permanent filesystem access.
  const path = picture.path
  const before = await lstat(path)
  if (!before.isFile()) return "read"
  return {
    name, size: before.size,
    async read() {
      const bytes = await readFile(path)
      if (!current() || bytes.length !== before.size) throw Error()
      const after = await lstat(path)
      if (!after.isFile() || after.size !== before.size || after.mtimeMs !== before.mtimeMs ||
        after.birthtimeMs !== before.birthtimeMs) throw Error()
      return bytes
    },
  }
}

export async function readPictures(
  existing: Attachment[], pictures: Picture[], current: () => boolean, onPartial?: (message: string) => void,
) {
  checkImageCount(existing.length + pictures.length)
  if (pictures.some(p => "item" in p && p.item.status === "tooLarge")) throw Error(imageSizeError())
  // Enforce the whole selection's quota before reading any file data. A
  // single broken image never becomes a reference or hides valid neighbours.
  const selection: Source[] = []
  const failures = new Set<Failure>()
  for (const picture of pictures) {
    if (!current()) return
    const entry = await source(picture, current).catch(() => "read" as const)
    if (typeof entry === "string") failures.add(entry)
    else if (!Number.isSafeInteger(entry.size) || entry.size < 0) failures.add("read")
    else if (!entry.size) failures.add("format")
    else selection.push(entry)
  }
  checkImageSizes(existing, selection)
  const additions: Attachment[] = []
  for (const entry of selection) {
    if (!current()) return
    const bytes = await entry.read().catch(() => undefined)
    if (!current()) return
    if (!bytes || bytes.length !== entry.size) {
      failures.add("read")
      continue
    }
    const image = await pictureAttachment(entry.name, bytes, current).catch(() => undefined)
    if (image) additions.push(image)
    else failures.add("format")
  }
  if (!current()) return
  const message = Array.from(failures, skippedImages).join("\n")
  if (!additions.length) throw Error(message || skippedImages())
  if (message) onPartial?.(message)
  return [...existing, ...additions]
}
