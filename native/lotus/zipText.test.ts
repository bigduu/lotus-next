import { test, expect } from "nsh/test"
import { deflateRawSync, inflateRawSync } from "zlib"
import { readText, safeLabel, selectionLimit, zipIndex } from "./zipText"

const encode = (value: string) => new TextEncoder().encode(value)

type Item = { name: string; flags?: number; data?: Uint8Array; size?: number; crc?: number; mode?: number }
// Deterministic ZIP fixtures. The default member is the standard CRC-32 check string.
function archive(...items: Item[]) {
  const bytes = new Uint8Array(128 * 1024)
  const view = new DataView(bytes.buffer)
  const entries = []
  let pos = 0
  for (const item of items) {
    const local = pos
    const name = encode(item.name), flags = item.flags ?? 0x800
    const data = item.data ?? encode("123456789")
    const packed = deflateRawSync(data)
    const size = item.size ?? data.length, crc = item.crc ?? 0xcbf43926
    const fields = (offset: number) => {
      view.setUint32(offset, crc, true)
      view.setUint32(offset + 4, packed.length, true)
      view.setUint32(offset + 8, size, true)
    }
    view.setUint32(pos, 0x04034b50, true)
    view.setUint16(pos + 4, 20, true)
    view.setUint16(pos + 6, flags, true)
    view.setUint16(pos + 8, 8, true)
    if (!(flags & 8)) fields(pos + 14)
    view.setUint16(pos + 26, name.length, true)
    bytes.set(name, pos + 30)
    bytes.set(packed, pos + 30 + name.length)
    pos += 30 + name.length + packed.length
    if (flags & 8) {
      view.setUint32(pos, 0x08074b50, true)
      fields(pos + 4)
      pos += 16
    }
    entries.push({ local, name, flags, fields, mode: item.mode ?? 0x8000 })
  }
  const start = pos
  for (const { local, name, flags, fields, mode } of entries) {
    view.setUint32(pos, 0x02014b50, true)
    view.setUint16(pos + 4, 0x0314, true)
    view.setUint16(pos + 6, 20, true)
    view.setUint16(pos + 8, flags, true)
    view.setUint16(pos + 10, 8, true)
    fields(pos + 16)
    view.setUint16(pos + 28, name.length, true)
    view.setUint16(pos + 40, mode, true)
    view.setUint32(pos + 42, local, true)
    bytes.set(name, pos + 46)
    pos += 46 + name.length
  }
  view.setUint32(pos, 0x06054b50, true)
  view.setUint16(pos + 8, items.length, true)
  view.setUint16(pos + 10, items.length, true)
  view.setUint32(pos + 12, pos - start, true)
  view.setUint32(pos + 16, start, true)
  return bytes.subarray(0, pos + 22)
}

test("the local index expands only chosen UTF-8 members, supports descriptors, and verifies their CRC", () => {
  const bytes = archive({ name: "坏.txt", crc: 1 }, { name: "folder/ok.md", flags: 0x808 }, { name: "binary.dat" })
  const index = zipIndex(bytes, (s) => !s.endsWith(".dat"))
  expect(index.entries).toEqual([{ name: "坏.txt", size: 9 }, { name: "folder/ok.md", size: 9 }])
  expect(index.read(["folder/ok.md"])).toEqual([{ path: "folder/ok.md", text: "123456789" }])
  for (const paths of [[], ["bad"], ["binary.dat"], ["folder/ok.md", "folder/ok.md"], ["folder/ok.md", "坏.txt"]])
    expect(() => index.read(paths)).toThrow()
  expect(() => readText(new Uint8Array([0xc0, 0xaf]))).toThrow()
  expect(() => readText(new Uint8Array([1, 0, 2]))).toThrow()
})

test("a false size cannot bypass native inflation limits or the combined ZIP budget", () => {
  const data = new Uint8Array(selectionLimit + 1).fill(120)
  expect(() => inflateRawSync(deflateRawSync(data), { maxOutputLength: 5 })).toThrow()
  const forged = zipIndex(archive({ name: "x", size: 5, data }), () => true)
  expect(() => forged.read(["x"])).toThrow()
  expect(zipIndex(archive({ name: "x", data }), () => true).entries).toEqual([])
  const full = { name: "a", data: data.subarray(0, selectionLimit), crc: 0xbbcd40b6 }
  const limited = zipIndex(archive(full, { name: "b" }), () => true)
  expect(limited.read(["a"])[0].text.length).toBe(selectionLimit)
  expect(() => limited.read(["a", "b"])).toThrow()
  expect(() => zipIndex(archive(...Array.from({ length: 257 }, (_, n) => ({ name: n + ".txt" }))), () => true)).toThrow()
})

test("reject ambiguous names and malformed, encrypted or overlapping members including unselected ones", () => {
  const bad = ["../evil", "..", "\\host", "C:/x", "/etc/passwd", "a//b", "a/./b", "x\nx", "\u202ex", " a", "a/.."]
  for (const name of bad) {
    expect(safeLabel(name)).toBe(false)
    expect(() => zipIndex(archive({ name: "ok" }, { name }), () => false)).toThrow()
  }
  for (const item of [{ name: "dup" }, { name: "x", mode: 0xa000 }, { name: "x", flags: 1 }])
    expect(() => zipIndex(archive({ name: "dup" }, item), () => true)).toThrow()
  const bytes = archive({ name: "a" }, { name: "b" })
  const view = new DataView(bytes.buffer)
  const directory = view.getUint32(bytes.length - 6, true)
  view.setUint32(directory + 47 + 42, 0, true)
  expect(() => zipIndex(bytes, () => true)).toThrow()
  expect(() => zipIndex(bytes.slice(1), () => true)).toThrow()
})
