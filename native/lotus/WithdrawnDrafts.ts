import { sameGuidance } from "./QueueWithdrawal"
import { signal } from "nsh"
import { readSession, request, type Connection, type SessionSnapshot } from "./BambooSession"
import { type Attachment, fileLimit } from "./attachments"
import type { Guidance } from "./SessionActions"
import { sameDraftLifetime, type DraftContent } from "./DraftStorage"
import { attachment } from "./ConversationHistory"
import { localize as l } from "./preferences"

// Do not consume the withdrawal offer for an error page returned as an image.
function matchesImage(type: string, data: Uint8Array) {
  const head = (...bytes: number[]) => bytes.every((value, index) => data[index] === value)
  if (type === "image/png")
    return data.length >= 45 && head(137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82)
  if (type === "image/jpeg")
    return data.length >= 12 && head(255, 216, 255) && data.at(-2) === 255 && data.at(-1) === 217
  if (type === "image/gif")
    return data.length >= 14 && head(71, 73, 70, 56) && (data[4] === 55 || data[4] === 57) && data[5] === 97
  return type === "image/webp" && data.length >= 20 && head(82, 73, 70, 70) &&
    new DataView(data.buffer).getUint32(4, true) + 8 === data.length && String.fromCharCode(...data.slice(8, 15)) === "WEBPVP8"
}

async function image(ref: Connection, source: string, remaining: number): Promise<Attachment> {
  const name = source.split("/").at(-1) ?? ""
  if (!source || source !== attachment(ref, name)) throw Error()
  const response = await request(source)
  const type = response.headers.get("content-type")?.split(";")[0].trim().toLowerCase()
  const size = Number(response.headers.get("content-length"))
  if (!type || !/^image\/(jpeg|png|gif|webp)$/.test(type) ||
    !Number.isSafeInteger(size) || size <= 0 || size > Math.min(remaining, fileLimit)) throw Error()
  const bytes = await response.arrayBuffer()
  if (bytes.byteLength !== size || !matchesImage(type, new Uint8Array(bytes))) throw Error()
  return { id: crypto.randomUUID(), type, name, size, base64: globalThis.Buffer.from(bytes).toString("base64") }
}

// Only a confirmed DELETE creates a recovery offer. Queue polling and a missing
// message cannot prove withdrawal. Leave later edits and the active send alone.
export function withdrawnDrafts(input: {
  target(): Connection
  snapshot(): SessionSnapshot | null
  captureAccount(): () => boolean
  free(): boolean
  apply(content: DraftContent): void
  report(message: string): void
}) {
  const items = signal<Guidance[]>([]), reading = signal(false)
  const inaccessible = signal(false)
  // A 403/404 supplies no Actor identity. Only the login that received every
  // DELETE may discard these copies without seeing their contents.
  const accounts = new WeakMap<Guidance, () => boolean>()
  function discardOnly() {
    const seen = input.snapshot(), copies = items()
    if (!copies.length) return false
    if (seen) return !!seen.birth && seen.executionAllowed === false
    return inaccessible() && copies.every(item => accounts.get(item)?.())
  }
  let epoch = 0
  const drop = (item: Guidance) => items.update((previous) => previous.filter((row) => row !== item))
  async function restore(item: Guidance, textOnly = false) {
    const before = epoch, ref = input.target(), seen = input.snapshot()
    const active = () => before === epoch && items().includes(item) && sameDraftLifetime(seen, input.snapshot()) && input.free()
    async function verified() {
      const latest = await readSession(ref)
      return latest.executionAllowed === true && sameDraftLifetime(seen, latest)
    }
    if (!active() || reading()) return
    reading.set(true)
    try {
      const images: Attachment[] = []
      if (!textOnly && (item.incomplete || item.images.length > 8)) throw Error()
      if (!await verified() || !active()) throw Error()
      if (!textOnly && item.images.length) {
        let remaining = 20 * 1024 * 1024
        for (const src of item.images) {
          if (!active()) return
          const next = await image(ref, src, remaining)
          remaining -= next.size
          images.push(next)
        }
        if (!await verified()) throw Error()
      }
      if (!active()) return
      input.apply({ text: item.text, images, files: [] })
      drop(item)
    } catch {
      if (active()) input.report(l("未能核对撤回的消息或附件，原稿仍保留。", "Could not verify the withdrawn message or images. Your copy is still available."))
    } finally {
      if (before === epoch) reading.set(false)
    }
  }
  return {
    items, reading, restore, drop, inaccessible, discardOnly,
    hold(item: Guidance) {
      accounts.set(item, input.captureAccount())
      items.update((previous) => [item, ...previous.filter((row) => !sameGuidance(row, item))])
    },
    replace(next: Guidance[]) {
      epoch++
      inaccessible.set(false)
      reading.set(false)
      items.set(next)
    },
  }
}
