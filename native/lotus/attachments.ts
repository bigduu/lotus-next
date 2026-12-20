import { Picker, signal } from "nsh"

export interface Attachment {
  id: string
  name: string
  type: string
  size: number
  base64: string
}
export const fileLimit = 10 * 1024 * 1024
const countLimit = 8
const supported = /^image\/(png|jpe?g|webp|gif)$/i

export function attachmentSource(file: Attachment) {
  return "data:" + file.type + ";base64," + file.base64
}
export async function attachImages(current: Attachment[], files: File[]): Promise<Attachment[]> {
  if (files.length + current.length > countLimit) throw Error("一次最多添加 8 张图片")
  if (files.some((f) => !supported.test(f.type) || f.size === 0)) throw Error("请选择 PNG、JPEG、GIF 或 WebP 图片")
  if (
    files.some((f) => f.size > fileLimit) ||
    [...current, ...files].reduce((n, f) => n + f.size, 0) > 20 * 1024 * 1024
  )
    throw Error("单张图片不能超过 10 MB，合计不能超过 20 MB")
  const additions: Attachment[] = []
  for (const file of files) {
    const data = await file.arrayBuffer()
    if (data.byteLength !== file.size) throw Error("无法读取完整图片")
    additions.push({
      id: crypto.randomUUID(),
      name: file.name,
      type: file.type,
      size: file.size,
      base64: globalThis.Buffer.from(data).toString("base64"),
    })
  }
  return [...current, ...additions]
}

export function imageDraft(identity: () => string, locked: () => boolean, report: (message: string) => void) {
  const items = signal<Attachment[]>([]),
    loading = signal(false)
  let revision = 0
  const replace = (next: Attachment[]) => {
    revision++
    items.set(next)
    loading.set(false)
  }
  const add = async (files?: File[]) => {
    if (loading() || locked()) return
    const key = identity(),
      seq = ++revision
    const valid = () => seq === revision && key === identity()
    loading.set(true)
    report("")
    try {
      const selected =
        files ??
        (await Picker.pickImages({ multiple: true, limit: countLimit, maxDimension: 4096, quality: 0.94 })).map(
          (p) => p.file,
        )
      if (!selected.length || !valid()) return
      const result = await attachImages(items(), selected)
      if (valid() && !locked()) items.set(result)
    } catch (err) {
      if (valid()) report(err instanceof Error ? err.message : "无法读取图片")
    } finally {
      if (valid()) loading.set(false)
    }
  }
  return {
    items,
    add,
    replace,
    loading,
    remove: (id: string) => {
      if (!locked()) replace(items().filter((i) => i.id !== id))
    },
  }
}
