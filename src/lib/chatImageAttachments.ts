export type ChatImageAttachment = {
  id: string
  base64: string
  name: string
  type: string
  size: number
  url: string
}

// Tauri rejects with strings. Never display raw errors containing local paths.
export function imageFailureKey(error: unknown) {
  const reason = error instanceof Error ? error.message : error
  switch (reason) {
    case "Command read_local_image not allowed by ACL":
      return "image_attach_update"
    case "preview_large":
    case "Image exceeds the 10 MiB preview limit":
      return "image_attach_too_large"
    case "preview_unsupported":
    case "Unsupported image format":
      return "image_attach_unsupported"
    default:
      return "image_attach_failed"
  }
}

// The desktop reader verifies the bytes and only returns these raster formats.
export function splitImageDrop(paths: readonly string[]) {
  const images: string[] = []
  const references: string[] = []
  for (const path of paths) {
    if (/\.(?:png|jpe?g|jfif|gif|webp)$/i.test(path)) images.push(path)
    else references.push(path)
  }
  return { images, references }
}

export function localImageAttachment(name: string, url: string): ChatImageAttachment {
  const header = /^data:(image\/(?:png|jpeg|gif|webp));base64,/.exec(url)
  if (!header) throw new Error("Unsupported image format")
  const base64 = url.slice(header[0].length)
  if (!base64 || base64.length % 4) throw new Error("Invalid image data")
  // Bodhi uses padded standard base64. Avoid decoding a second copy for the size.
  const size = base64.length / 4 * 3 - (base64.endsWith("==") ? 2 : base64.endsWith("=") ? 1 : 0)
  return { id: `${name}-${size}-${url.length}`, name, type: header[1], size, base64, url }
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
