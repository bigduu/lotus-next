// MS-CFB. Only walk root-level directory entries and requested streams.
// Bounds are local to each record, including views over larger backing buffers.
export function check(ok: unknown): asserts ok {
  if (!ok) throw new Error("Unsupported Office structure")
}

export class Binary extends DataView<ArrayBufferLike> {
  byte(offset: number) { return this.getUint8(offset) }
  short(offset: number) { return this.getUint16(offset, true) }
  long(offset: number) { return this.getUint32(offset, true) }

  part(offset: number, size: number) {
    check(offset >= 0 && size >= 0 && offset + size <= this.byteLength)
    return new Binary(this.buffer, this.byteOffset + offset, size)
  }

  text(wide: boolean) {
    if (wide) return new TextDecoder("utf-16le", { fatal: true }).decode(this)
    // Compressed Unicode in BIFF8 / PPT is zero-extended, not a code page.
    let result = ""
    for (let i = 0; i < this.byteLength; i += 4096) {
      result += String.fromCharCode(...new Uint8Array(this.buffer, this.byteOffset + i, Math.min(4096, this.byteLength - i)))
    }
    return result
  }
}

const END = 0xfffffffe
const FREE = 0xffffffff

export function compound(bytes: Uint8Array) {
  check(bytes.length <= 12 * 1024 * 1024)
  const file = new Binary(bytes.buffer, bytes.byteOffset, bytes.length)
  check(file.long(0) === 0xe011cfd0 && file.long(4) === 0xe11ab1a1 && file.short(28) === 0xfffe)
  const version = file.short(26)
  check((version === 3 && file.short(30) === 9) || (version === 4 && file.short(30) === 12))
  check(file.short(32) === 6 && file.long(56) === 4096)
  const size = 2 ** file.short(30)
  const sectors = file.byteLength / size - 1
  check(Number.isInteger(sectors) && sectors > 0)
  const used = new Set<number>()
  function sector(id: number) {
    check(id < sectors && !used.has(id))
    used.add(id)
    return file.part((id + 1) * size, size)
  }

  const fat: Binary[] = []
  const count = file.long(44)
  check(count > 0 && count <= 256 && file.long(72) <= 2)
  for (let i = 0; i < Math.min(109, count); i++) fat.push(sector(file.long(76 + i * 4)))
  let more = file.long(68)
  for (let i = 0; i < file.long(72); i++) {
    const extension = sector(more)
    for (let p = 0; p < size - 4 && fat.length < count; p += 4) fat.push(sector(extension.long(p)))
    more = extension.long(size - 4)
  }
  check(fat.length === count)
  const miniUsed = new Set<number>()
  function chain(id: number, length: number, mini?: { table: Binary; data: Binary }) {
    const stride = mini ? 64 : size
    check(length <= bytes.length)
    const result = new Uint8Array(length)
    let pos = 0
    while (id !== END) {
      check(pos < length)
      let chunk: Binary
      if (mini) {
        check(!miniUsed.has(id))
        miniUsed.add(id)
        chunk = mini.data.part(id * 64, 64)
        id = mini.table.long(id * 4)
      } else {
        chunk = sector(id)
        id = fat[Math.floor(id * 4 / size)].long(id * 4 % size)
      }
      result.set(new Uint8Array(chunk.buffer, chunk.byteOffset, Math.min(stride, length - pos)), pos)
      pos += stride
    }
    check(pos >= length)
    return new Binary(result.buffer)
  }

  const directory: Binary[] = []
  for (let id = file.long(48); id !== END;) {
    const block = sector(id)
    check(directory.length < 4096)
    for (let i = 0; i < size; i += 128) directory.push(block.part(i, 128))
    id = fat[Math.floor(id * 4 / size)].long(id * 4 % size)
  }
  const root = directory[0]
  check(root.byte(66) === 5)
  const streams = new Map<string, Binary>()
  const pending = [root.long(76)]
  const seen = new Set<number>()
  while (pending.length) {
    const id = pending.pop()!
    if (id === FREE) continue
    check(!seen.has(id) && id < directory.length)
    seen.add(id)
    const entry = directory[id]
    pending.push(entry.long(68), entry.long(72))
    if (entry.byte(66) === 1) continue // nested storage, e.g. embedded documents
    const n = entry.short(64)
    check(entry.byte(66) === 2 && n >= 4 && n <= 64 && entry.short(n - 2) === 0)
    const name = entry.part(0, n - 2).text(true)
    check(!streams.has(name))
    streams.set(name, entry)
  }
  let mini: { table: Binary; data: Binary } | undefined
  return (name: string) => {
    const entry = streams.get(name)
    check(entry && (version === 3 || !entry.long(124)))
    const length = entry.long(120)
    if (length >= 4096) return chain(entry.long(116), length)
    mini ??= { table: chain(file.long(60), file.long(64) * size), data: chain(root.long(116), root.long(120)) }
    return chain(entry.long(116), length, mini)
  }
}
