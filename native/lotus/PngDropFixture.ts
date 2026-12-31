import type { Conversation } from "./conversation"

// A 1px PNG with extra zero-filled private ancillary chunks or legal empty
// IDATs before the data. The fixed CRCs were computed independently by zlib.
const chunks = {
  small: [0, 0, 0],
  large: [1024 * 1024, 1, 0x150ea944],
  split: [4096, 97, 0xac05e0bf],
  many: [0, 2048, 0x35af061e],
}

export function pngSample(shape: keyof typeof chunks) {
  const base64 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII="
  const pixel = Uint8Array.from(atob(base64), c => c.charCodeAt(0))
  const [size, count, checksum] = chunks[shape]
  const png = new Uint8Array(pixel.length + count * (12 + size))
  const view = new DataView(png.buffer)
  const end = 33 + count * (12 + size)
  png.set(pixel.subarray(0, 33))
  for (let i = 33; i < end; i += size + 12) {
    view.setUint32(i, size)
    view.setUint32(i + 4, shape === "many" ? 0x49444154 : 0x72704167) // IDAT / rpAg
    view.setUint32(i + 8 + size, checksum)
  }
  png.set(pixel.subarray(33), end)
  return png
}

// Inject two promised files into the next real drop. Switch sessions on
// the first turn after obtaining the bytes. Reading file two means the
// corrupt first file blocked the switch until after its entire CRC scan.
export function interruptPng(c: Conversation, report: (result: string) => void) {
  const drop = c.dropFiles
  c.dropFiles = async (event, end, receiver) => {
    c.dropFiles = drop
    const bytes = pngSample("large")
    bytes[bytes.length - 1] ^= 1
    let reads = 0, busy = false
    const type = "image/png", size = bytes.length
    const item = (name: string) => {
      const file = { name, type, size, arrayBuffer: async () => {
        if (++reads === 1) setTimeout(() => {
          busy = c.images.loading()
          c.select("two")
        }, 0)
        return bytes.buffer
      } } as File
      return { file, name, type, size, status: "read" as const }
    }
    await drop({ ...event, files: [item("large.png"), item("next.png")] }, end, receiver)
    report("interrupted-" + busy + "-" + reads)
  }
}
