import { batch, effect, Picker, signal } from "nsh"
import { localize as l } from "./preferences"

export interface Attachment {
  id: string
  name: string
  type: string
  size: number
  base64: string
}
export const fileLimit = 10 * 1024 * 1024
export const imageCountLimit = 8
export const supportedImage = /^image\/(png|jpe?g|webp|gif)$/i

// The same raster group as desktop chat. SVG source files stay references.
export function imageTypeForName(name: string) {
  const ext = /\.(png|jpe?g|jfif|gif|webp)$/i.exec(name)?.[1].toLowerCase()
  return ext && "image/" + (ext.startsWith("j") ? "jpeg" : ext)
}

export function checkImageCount(total: number) {
  if (total > imageCountLimit) throw Error(l(
    "一次最多添加 8 张图片", "Attach up to 8 images.", "一次最多新增 8 張圖片",
    "画像は最大 8 枚です。", "Ajoutez jusqu’à 8 images.", "अधिकतम 8 चित्र जोड़ें।",
  ))
}
export const imageSizeError = () => l(
  "单张图片超过 10 MiB。请压缩后重试。", "An image exceeds 10 MiB. Compress it and try again.",
  "單張圖片超過 10 MiB。請壓縮後再試。", "1 枚の画像が 10 MiB を超えています。圧縮してからもう一度お試しください。",
  "Une image dépasse 10 Mio. Compressez-la et réessayez.", "एक चित्र 10 MiB से बड़ा है। उसे संपीड़ित करके फिर कोशिश करें।",
)

export function attachmentSource(file: Attachment) {
  return "data:" + file.type + ";base64," + file.base64
}
export function checkImageSizes(current: Attachment[], files: { size: number }[]) {
  if (files.some((f) => f.size > fileLimit)) throw Error(imageSizeError())
  if ([...current, ...files].reduce((n, f) => n + f.size, 0) > 20 * 1024 * 1024)
    throw Error(l(
      "图片合计超过 20 MiB。请减少图片数量或压缩后重试。", "Images exceed 20 MiB in total. Choose fewer images or compress them.",
      "圖片合計超過 20 MiB。請減少圖片數量或壓縮後再試。", "画像の合計が 20 MiB を超えています。枚数を減らすか圧縮してください。",
      "Les images dépassent 20 Mio au total. Sélectionnez moins d’images ou compressez-les.",
      "चित्रों का कुल आकार 20 MiB से ज़्यादा है। कम चित्र चुनें या उन्हें संपीड़ित करें।",
    ))
}
export function imageAttachment(name: string, type: string, bytes: Uint8Array): Attachment {
  return { id: crypto.randomUUID(), name, type, size: bytes.byteLength, base64: globalThis.Buffer.from(bytes).toString("base64") }
}
export async function attachImages(current: Attachment[], files: File[]): Promise<Attachment[]> {
  checkImageCount(files.length + current.length)
  if (files.some((f) => !supportedImage.test(f.type) || f.size === 0)) throw Error("请选择 PNG、JPEG、GIF 或 WebP 图片")
  checkImageSizes(current, files)
  const additions: Attachment[] = []
  for (const file of files) {
    const data = await file.arrayBuffer()
    if (data.byteLength !== file.size) throw Error("无法读取完整图片")
    additions.push(imageAttachment(file.name, file.type, new Uint8Array(data)))
  }
  return [...current, ...additions]
}

export function imageDraft(
  identity: () => string,
  locked: { start(): boolean; complete(): boolean; remove(): boolean },
  report: (message: string) => void,
) {
  const items = signal<Attachment[]>([]),
    loading = signal(false)
  let revision = 0
  const guard = signal<(() => boolean) | undefined>(undefined)
  function cancel() {
    revision++
    guard.set(undefined)
    loading.set(false)
  }
  const replace = (next: Attachment[]) => batch(() => {
    cancel()
    items.set(next)
  })
  // A brief loss of the connection or editor invalidates a drop even if the
  // same chat is visible again by the time the next read resolves.
  effect(() => {
    const active = guard()
    if (active && !active()) cancel()
  })
  async function load(
    read: (current: Attachment[], valid: () => boolean) => Promise<Attachment[] | undefined>,
    active?: () => boolean,
  ) {
    if (loading() || locked.start() || (active && !active())) return false
    const key = identity(),
      seq = ++revision
    const valid = () => seq === revision && key === identity() && (!active || active())
    guard.set(active)
    loading.set(true)
    report("")
    try {
      const result = await read(items(), valid)
      if (result && valid() && !locked.complete()) items.set(result)
    } catch (err) {
      if (valid()) report(err instanceof Error ? err.message : "无法读取图片")
    } finally {
      if (seq === revision) {
        guard.set(undefined)
        loading.set(false)
      }
    }
    return valid()
  }
  function add(files?: File[]) {
    return load(async (current, valid) => {
      const selected = files ??
        (await Picker.pickImages({ multiple: true, limit: imageCountLimit, maxDimension: 4096, quality: 0.94 })).map(p => p.file)
      if (selected.length && valid()) return attachImages(current, selected)
    })
  }
  return {
    items,
    add,
    load,
    replace,
    loading,
    remove: (id: string) => {
      if (!locked.remove()) replace(items().filter((i) => i.id !== id))
    },
  }
}
