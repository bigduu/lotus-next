export type ChatImageAttachment = {
  id: string
  base64: string
  name: string
  type: string
  size: number
  url: string
}

// Extensions determine the drop affordance. Verify the bytes before creating a preview.
export function splitImageDrop(paths: readonly string[]) {
  const images: string[] = []
  const references: string[] = []
  for (const path of paths) {
    if (/\.(?:png|jpe?g|jfif|gif|webp)$/i.test(path)) images.push(path)
    else references.push(path)
  }
  return { images, references }
}

// Match Bodhi's raster formats and reject large files before base64 conversion.
export function droppedImageFile(name: string, bytes: Uint8Array<ArrayBuffer>) {
  if (bytes.length > 10 * 1024 * 1024) return "tooLarge"
  const header = String.fromCharCode(...bytes.subarray(0, 12))
  let type: string
  if (header.startsWith("\x89PNG\r\n\x1a\n")) type = "image/png"
  else if (header.startsWith("\xff\xd8\xff")) type = "image/jpeg"
  else if (header.startsWith("GIF87a") || header.startsWith("GIF89a")) type = "image/gif"
  else if (header.startsWith("RIFF") && header.slice(8) === "WEBP") type = "image/webp"
  else return "unsupported"
  return new File([bytes], name, { type })
}

export function fileToAttachment(file: File): Promise<ChatImageAttachment> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => {
      const url = String(reader.result)
      // data URL → strip the "data:...;base64," prefix for the API payload.
      const base64 = url.includes(",") ? url.slice(url.indexOf(",") + 1) : url
      resolve({
        id: `${file.name}-${file.size}-${url.length}`,
        base64,
        name: file.name,
        type: file.type,
        size: file.size,
        url,
      })
    }
    reader.onerror = () => reject(reader.error)
    reader.readAsDataURL(file)
  })
}
