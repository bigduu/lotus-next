import { chatLimitBytes } from "../../src/lib/chatImagePolicy"
import { imageCountLimit, type Attachment } from "./attachments"
import type { Recalled } from "./ComposerRecovery"
import type { IngressResult, WorkBinding, WorkMessage } from "./SupervisorIngress"

export type Submission = WorkMessage & {
  destination: string
  route?: string
  recall?: Recalled
}
type Identity = {
  origin: string
  owner: string
  current(): boolean
  seen?: ReadonlySet<symbol>
}
export type Outgoing = Submission & Identity & {
  binding: WorkBinding
  state: "sending" | Exclude<IngressResult["state"], "saved">
  restored?: object
  retire?: () => void
  replay?: boolean
}
export type WorkPosition = { id: string; index?: number }
type Preview = Identity & {
  state: "saved"
  id: string
  text: string
  options: { images?: Attachment[]; reference?: { title: string } }
  names?: string[]
  before?: ReadonlyMap<symbol, WorkPosition>
}
export type Delivery = Outgoing | Preview

// Once a durable receipt has arrived the row needs no replay state. Select
// the displayed fields explicitly: the editor witness, recall and retirement
// callback can keep photos alive even after removing options.images.
export function receivedPreview(row: Outgoing, seen = row.seen): Preview {
  const { origin, owner, current, id, text } = row
  const { reference, images } = row.options
  return {
    origin, owner, current, id, text, seen, state: "saved",
    options: { images, reference: reference && { title: reference.title } },
  }
}

function label(image: Attachment) {
  if (typeof image.name !== "string") return ""
  const name = image.name.split(/[\\/]/).at(-1)?.trim()
  return name && name.length <= 255 && !/[\r\n]/.test(name) ? name : ""
}

// Keep whole previews, newest first, within one send's count and encoded
// image budget. Base64 is ASCII. Do not copy, decode or measure a data URI.
// Only an acknowledged preview can be collapsed, never a retryable payload.
export function limitPreviews(rows: Delivery[]) {
  let bytes = chatLimitBytes, slots = imageCountLimit
  for (let index = rows.length - 1; index >= 0; index--) {
    const row = rows[index]
    if (row.state !== "saved") continue
    const { images, reference } = row.options
    if (!images?.length) continue
    const size = images.reduce((total, image) => total + image.base64.length, 0)
    if (size <= bytes && images.length <= slots) {
      bytes -= size
      slots -= images.length
    } else rows[index] = { ...row, options: { reference }, names: images.map(label) }
  }
  return rows
}
