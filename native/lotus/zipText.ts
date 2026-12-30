import { inflateRawSync } from "zlib"

// The picker grants bytes. A ZIP name is only a label and never reaches the filesystem.
// Only classic, single-disk stored/deflated ZIPs are accepted. Keep the parsed index
// separate from extraction so opening a listing never expands even one member.
export const archiveLimit = 12 * 1024 * 1024
export const selectionLimit = 256 * 1024
export const memberLimit = 256

export function safeLabel(label: string) {
  return (
    !!label && label.length <= 512 &&
    !/[\\:\p{Cc}\p{Cf}\u2028\u2029]/u.test(label) &&
    label.split("/").every((part) => !!part && part !== "." && part !== ".." && part === part.trim())
  )
}

export function readText(bytes: Uint8Array) {
  if (bytes.includes(0)) throw Error("binary")
  return new TextDecoder("utf-8", { fatal: true }).decode(bytes)
}

const crcTable = Uint32Array.from({ length: 256 }, (_, i) => {
  for (let bit = 0; bit < 8; bit++) i = (i >>> 1) ^ ((i & 1) ? 0xedb88320 : 0)
  return i
})
function checksum(bytes: Uint8Array) {
  let value = 0xffffffff
  for (const byte of bytes) value = crcTable[(value ^ byte) & 0xff] ^ (value >>> 8)
  return (value ^ 0xffffffff) >>> 0
}

function check(ok: boolean): asserts ok {
  if (!ok) throw Error("invalid ZIP")
}

export function zipIndex(bytes: Uint8Array, include: (name: string) => boolean) {
  check(bytes.length >= 22 && bytes.length <= archiveLimit)
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const u16 = (at: number) => view.getUint16(at, true)
  const u32 = (at: number) => view.getUint32(at, true)
  // Reject alternate path metadata, ZIP64 lengths and encryption rather than
  // choose between two possible interpretations of an entry.
  function extras(pos: number, end: number) {
    while (pos < end) {
      const type = u16(pos)
      check(type !== 1 && type !== 0x7075 && type !== 0x9901)
      pos += 4 + u16(pos + 2)
    }
    check(pos === end)
  }
  let end = bytes.length - 22
  const start = Math.max(0, end - 65535)
  while (end >= start && (u32(end) !== 0x06054b50 || end + 22 + u16(end + 20) !== bytes.length)) end--
  check(end >= start && u32(end + 4) === 0)
  const count = u16(end + 10), directory = u32(end + 16)
  check(count <= memberLimit && count === u16(end + 8) && directory + u32(end + 12) === end)

  const ranges: [number, number][] = []
  const names = new Set<string>()
  const members = new Map<string, { size: number; method: number; data: Uint8Array; crc: number }>()
  let pos = directory
  for (let i = 0; i < count; i++) {
    check(pos + 46 <= end && u32(pos) === 0x02014b50 && u16(pos + 34) === 0)
    const flags = u16(pos + 8), method = u16(pos + 10), crc = u32(pos + 16)
    const compressed = u32(pos + 20), size = u32(pos + 24), length = u16(pos + 28)
    const extra = u16(pos + 30), mode = u32(pos + 38) >>> 28, local = u32(pos + 42)
    check((flags & ~0x080e) === 0 && (method === 8 || (method === 0 && compressed === size)))
    check(length > 0 && length <= 2048 && pos + 46 + length + extra <= end)
    const raw = bytes.subarray(pos + 46, pos + 46 + length)
    const name = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(raw)
    const folder = name.endsWith("/"), label = folder ? name.slice(0, -1) : name
    check(safeLabel(label) && (mode === 0 || mode === (folder ? 4 : 8)))
    const normalized = label.normalize("NFC")
    check(!names.has(normalized))
    names.add(normalized)
    extras(pos + 46 + length, pos + 46 + length + extra)
    pos += 46 + length + extra + u16(pos + 32)

    check(local + 30 <= directory && u32(local) === 0x04034b50)
    check(u16(local + 6) === flags && u16(local + 8) === method && u16(local + 26) === length)
    const header = local + 30 + length, offset = header + u16(local + 28)
    check(offset + compressed <= directory && raw.every((b, j) => b === bytes[local + 30 + j]))
    extras(header, offset)
    let last = offset + compressed
    const matches = (at: number) => u32(at) === crc && u32(at + 4) === compressed && u32(at + 8) === size
    if (flags & 8) {
      if (u32(last) === 0x08074b50) last += 4
      check(last + 12 <= directory && matches(last))
      last += 12
    } else check(matches(local + 14))
    ranges.push([local, last])
    if (!folder && include(name) && size <= selectionLimit)
      members.set(name, { size, method, crc, data: bytes.subarray(offset, offset + compressed) })
  }
  check(pos === end)
  ranges.sort(([a], [b]) => a - b)
  for (let i = 1; i < ranges.length; i++) check(ranges[i - 1][1] <= ranges[i][0])

  return {
    entries: Array.from(members, ([name, entry]) => ({ name, size: entry.size })),
    read(names: string[]) {
      check(names.length > 0 && names.length <= memberLimit && new Set(names).size === names.length)
      let remaining = selectionLimit
      return names.map((path) => {
        const item = members.get(path)
        check(!!item && item.size <= remaining)
        // Bound the native decoder itself. A forged central directory size is
        // never permission to allocate a larger output and check it afterwards.
        const out = item.method === 0
          ? item.data
          : inflateRawSync(item.data, { maxOutputLength: Math.max(1, item.size) })
        check(out.length === item.size && out.length <= remaining && checksum(out) === item.crc)
        remaining -= out.length
        return { path, text: readText(out) }
      })
    },
  }
}
