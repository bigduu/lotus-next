const crcTable = Uint32Array.from({ length: 256 }, (_, i) => {
  for (let bit = 0; bit < 8; bit++) i = (i >>> 1) ^ ((i & 1) ? 0xedb88320 : 0)
  return i
})

// Slicing-by-8 for large PNG and ZIP entries on the interpreted runtime.
// Row k is the CRC contribution of a byte followed by k zero bytes.
function buildTables() {
  const tables = [crcTable]
  for (let i = 1; i < 8; i++) {
    tables.push(tables[i - 1].map(crc => crcTable[crc & 0xff] ^ (crc >>> 8)))
  }
  return tables
}
let tables: Uint32Array[] | undefined

// Continue a checksum with the unsigned result from the preceding bytes.
export function crc32(bytes: Uint8Array, prior = 0) {
  let value = ~prior
  if (bytes.length >= 1024) {
    tables ??= buildTables()
    const [t0, t1, t2, t3, t4, t5, t6, t7] = tables
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
    const end = bytes.length - (bytes.length % 8)
    for (let offset = 0; offset < end; offset += 8) {
      const lo = view.getUint32(offset, true) ^ value
      const hi = view.getUint32(offset + 4, true)
      value = t7[lo & 255] ^ t6[(lo >>> 8) & 255] ^ t5[(lo >>> 16) & 255] ^ t4[lo >>> 24] ^
        t3[hi & 255] ^ t2[(hi >>> 8) & 255] ^ t1[(hi >>> 16) & 255] ^ t0[hi >>> 24]
    }
    bytes = bytes.subarray(end)
  }
  for (const byte of bytes) value = crcTable[(value ^ byte) & 0xff] ^ (value >>> 8)
  return (~value) >>> 0
}
