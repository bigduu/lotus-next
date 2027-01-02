/// <reference types="node" />
import { crc32 as reference } from "node:zlib"
import { expect, it } from "vitest"
import { crc32 } from "./crc32"

it("matches zlib for unaligned slices, partial words and continued checksums", () => {
  const data = Uint8Array.from({ length: 65560 }, (_, i) => (i * 1009) ^ (i >>> 4))
  for (const count of [0, 1, 7, 1016, 1024, 65536]) {
    for (let tail = 0; tail < 8; tail++) {
      const bytes = data.subarray(tail + 1, tail + 1 + count + tail)
      expect(crc32(bytes)).toBe(reference(bytes))
      expect(crc32(bytes, 0xabcdef01)).toBe(reference(bytes, 0xabcdef01))
      const split = Math.min(bytes.length, 1043)
      const first = crc32(bytes.subarray(0, split))
      expect(crc32(bytes.subarray(split), first)).toBe(reference(bytes))
    }
  }
})
