import type { Attachment } from "@shared/store/appStore/slices/inputStateSlice"
import { fileToAttachment } from "./chatImageAttachments"

export { chatLimitBytes, exceedsChatLimit, imageRoute } from "./chatImagePolicy"

export async function smallerCopy(image: Attachment): Promise<Attachment> {
  if (!/^image\/(jpeg|png)$/.test(image.type)) return image
  const source = new Image()
  source.src = `data:${image.type};base64,${image.base64}`
  await source.decode()
  const canvas = document.createElement("canvas")
  const scale = Math.min(1, 2048 / Math.max(source.naturalWidth, source.naturalHeight))
  canvas.width = Math.max(1, Math.round(source.naturalWidth * scale))
  canvas.height = Math.max(1, Math.round(source.naturalHeight * scale))
  const context = canvas.getContext("2d")
  if (!context) return image
  context.fillStyle = "white"
  context.fillRect(0, 0, canvas.width, canvas.height)
  context.drawImage(source, 0, 0, canvas.width, canvas.height)
  const blob = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, "image/jpeg", 0.85))
  if (!blob || blob.type !== "image/jpeg" || blob.size >= image.size) return image
  const { id, name, type, size, base64 } = await fileToAttachment(
    new File([blob], image.name.replace(/\.[^.]+$/, "") + ".jpg", { type: blob.type }),
  )
  return { id, name, type, size, base64 }
}
