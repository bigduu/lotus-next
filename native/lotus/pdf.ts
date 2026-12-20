import { product } from "./Product"
import { OffscreenCanvas } from "nsh"
import { inflateSync, deflateSync } from "zlib"

// CoreText draws the page, so CJK, emoji and font fallback work offline.
// Each canvas has an opaque white background. PDF's PNG predictor uses the
// same per-channel neighbours, so dropping alpha preserves filtered RGB.
const width = 595,
  height = 842,
  scale = 2
const encode = (s: string) => new TextEncoder().encode(s)
function concat(blocks: Uint8Array[]) {
  const all = new Uint8Array(blocks.reduce((size, b) => size + b.length, 0))
  let pos = 0
  for (const b of blocks) {
    all.set(b, pos)
    pos += b.length
  }
  return all
}
export function pageImage(png: Uint8Array) {
  const view = new DataView(png.buffer, png.byteOffset, png.byteLength)
  const w = view.getUint32(16),
    h = view.getUint32(20)
  if (
    view.getUint32(0) !== 0x89504e47 ||
    w !== width * scale ||
    h !== height * scale ||
    png[24] !== 8 ||
    ![2, 6].includes(png[25]) ||
    png[28] !== 0
  )
    throw Error("无法读取原生画布")
  const blocks: Uint8Array[] = []
  for (let pos = 8; pos + 12 <= png.length;) {
    const len = view.getUint32(pos)
    if (view.getUint32(pos + 4) === 0x49444154) blocks.push(png.subarray(pos + 8, pos + 8 + len))
    pos += len + 12
  }
  const data = concat(blocks)
  if (png[25] === 2) return data
  const raw = inflateSync(data)
  if (raw.length !== (w * 4 + 1) * h) throw Error("无效的画布尺寸")
  const rgb = new Uint8Array((w * 3 + 1) * h)
  let src = 0,
    dst = 0
  for (let y = 0; y < h; y++) {
    rgb[dst++] = raw[src++]
    for (let x = 0; x < w; x++) {
      rgb[dst++] = raw[src++]
      rgb[dst++] = raw[src++]
      rgb[dst++] = raw[src++]
      src++
    }
  }
  return deflateSync(rgb)
}
export function buildPdf(pages: Uint8Array[]) {
  const count = 3 + pages.length * 3,
    offsets = [0],
    parts = [encode("%PDF-1.4\n")]
  let pos = parts[0].length
  const push = (b: Uint8Array) => {
    pos += b.length
    parts.push(b)
  }
  function obj(text: string, data?: Uint8Array) {
    const n = offsets.length
    offsets.push(pos)
    push(encode(n + " 0 obj\n<< " + text + (data ? " /Length " + data.length : "") + " >>\n"))
    if (data) {
      push(encode("stream\n"))
      push(data)
      push(encode("\nendstream\n"))
    }
    push(encode("endobj\n"))
  }
  obj("/Type /Catalog /Pages 2 0 R")
  obj("/Type /Pages /Count " + pages.length + " /Kids [" + pages.map((_, i) => i * 3 + 3 + " 0 R").join(" ") + "]")
  for (const image of pages) {
    const start = offsets.length
    obj(
      "/Type /Page /Parent 2 0 R /MediaBox [0 0 " +
        width +
        " " +
        height +
        "] /Resources << /XObject << /P " +
        (start + 1) +
        " 0 R >> >> /Contents " +
        (start + 2) +
        " 0 R",
    )
    obj(
      "/Type /XObject /Subtype /Image /Width " +
        width * scale +
        " /Height " +
        height * scale +
        " /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /FlateDecode /DecodeParms << /Predictor 15 /Columns " +
        width * scale +
        " /Colors 3 /BitsPerComponent 8 >>",
      image,
    )
    obj("", encode("q " + width + " 0 0 " + height + " 0 0 cm /P Do Q"))
  }
  const table = pos
  push(
    encode(
      "xref\n0 " +
        count +
        "\n0000000000 65535 f \n" +
        offsets
          .slice(1)
          .map((n) => String(n).padStart(10, "0") + " 00000 n \n")
          .join("") +
        "trailer\n<< /Size " +
        count +
        " /Root 1 0 R >>\nstartxref\n" +
        table +
        "\n%%EOF\n",
    ),
  )
  return concat(parts)
}
export async function conversationPdf(
  title: string,
  messages: { label: string; text: string }[],
  valid: () => boolean,
) {
  const images: Uint8Array[] = []
  const measure = new OffscreenCanvas(width, height).getContext("2d")
  measure.font = "12px sans-serif"
  let lines: { text: string; label: boolean }[] = []
  const finish = async () => {
    if (!valid()) throw Error("已取消导出")
    const paper = new OffscreenCanvas(width, height),
      ctx = paper.getContext("2d")
    ctx.fillStyle = "#ffffff"
    ctx.fillRect(0, 0, width, height)
    ctx.fillStyle = "#17191e"
    ctx.font = "bold 16px sans-serif"
    ctx.fillText(title, 40, 46, width - 80)
    ctx.fillStyle = "#767b84"
    ctx.font = "10px sans-serif"
    ctx.fillText(product() + "     /     " + (images.length + 1), 40, height - 30)
    let y = 87
    for (const row of lines) {
      ctx.font = row.label ? "bold 11px sans-serif" : "12px sans-serif"
      ctx.fillStyle = row.label ? "#186558" : "#24272c"
      ctx.fillText(row.text, 40, y, width - 80)
      y += 19
    }
    const png = await paper.convertToBlob({ scale })
    images.push(pageImage(new Uint8Array(await png.arrayBuffer())))
    lines = []
  }
  for (const message of messages) {
    if (lines.length > 34) await finish()
    if (lines.length) lines.push({ text: "", label: false })
    lines.push({ text: message.label, label: true })
    for (const raw of message.text.split(/\r?\n/)) {
      const chars = Array.from(raw.replace(/\t/g, "    "))
      let start = 0
      do {
        if (lines.length >= 37) await finish()
        let low = start + 1,
          high = Math.min(start + 160, chars.length)
        while (low < high) {
          const mid = Math.ceil((low + high) / 2)
          if (measure.measureText(chars.slice(start, mid).join("")).width <= width - 80) low = mid
          else high = mid - 1
        }
        lines.push({ text: chars.slice(start, low).join(""), label: false })
        start = low
      } while (start < chars.length)
    }
  }
  if (lines.length) await finish()
  return buildPdf(images)
}
