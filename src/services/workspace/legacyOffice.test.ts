import { describe, expect, it } from "vitest"
import { legacyOffice } from "./legacyOffice"

const word = "application/msword"
const excel = "application/vnd.ms-excel"
const ppt = "application/vnd.ms-powerpoint"
const end = 0xfffffffe

function block(length: number, shorts: Record<number, number> = {}, longs: Record<number, number> = {}) {
  const bytes = new Uint8Array(length)
  const view = new DataView(bytes.buffer)
  for (const [offset, n] of Object.entries(shorts)) view.setUint16(Number(offset), n, true)
  for (const [offset, n] of Object.entries(longs)) view.setUint32(Number(offset), n, true)
  return bytes
}

function wide(text: string) {
  const bytes = new Uint8Array(text.length * 2)
  const view = new DataView(bytes.buffer)
  for (let i = 0; i < text.length; i++) view.setUint16(i * 2, text.charCodeAt(i), true)
  return bytes
}

function join(...chunks: Uint8Array[]) {
  const bytes = new Uint8Array(chunks.reduce((size, chunk) => size + chunk.length, 0))
  let offset = 0
  for (const chunk of chunks) {
    bytes.set(chunk, offset)
    offset += chunk.length
  }
  return bytes
}

// Minimal MS-CFB v3: FAT, directory, two regular streams or one + mini stream.
function file(streams: Record<string, Uint8Array>, smallLast = false) {
  const header = block(512, { 26: 3, 28: 0xfffe, 30: 9, 32: 6 }, {
    0: 0xe011cfd0, 4: 0xe11ab1a1, 44: 1, 48: 1, 56: 4096, 60: smallLast ? 11 : end, 64: Number(smallLast),
  })
  const fat = block(512, {}, { 0: 0xfffffffd, 4: end, 40: end, 44: end })
  const directory = new Uint8Array(512)
  const names = ["Root Entry", ...Object.keys(streams)]
  const data: Uint8Array[] = []
  names.forEach((name, index) => {
    const mini = index === 2 && smallLast
    const start = 2 + (index - 1) * 8
    const entry = block(128, { 64: 2 * (name.length + 1) }, {
      68: -1, 72: index && index < names.length - 1 ? index + 1 : -1, 76: index ? -1 : 1,
      116: index ? mini ? 0 : start : 10, 120: index ? mini ? streams[name].length : 4096 : 64,
    })
    entry.set(wide(name))
    entry[66] = index ? 2 : 5
    directory.set(entry, index * 128)
    if (!index) return
    const content = new Uint8Array(mini ? 512 : 4096)
    content.set(streams[name])
    data.push(content)
    if (mini) data.push(block(512, {}, { 0: end }))
    else for (let i = start; i < start + 8; i++) new DataView(fat.buffer).setUint32(i * 4, i === start + 7 ? end : i + 1, true)
  })
  return join(header, fat, directory, ...data)
}

function doc(tracked = false) {
  const body = block(4096, { 0: 0xa5ec, 2: 0xc1, 32: 14, 62: 22, 152: 93 }, {
    24: 1024, 76: 3, 250: 0, 254: 12, 418: 12, 422: 21,
  })
  body.set(wide("正文\rnot part of the main story"), 1024)
  body.set(block(512, {}, { 0: 1024, 4: 1030 }), 2048)
  body[2559] = 1
  if (tracked) {
    body[2056] = 10
    body.set([3, 0, 8, 1], 2068)
  }
  const table = block(33, {}, { 0: 1024, 4: 1030, 8: 4, 13: 16, 21: 3, 27: 1024 })
  table[12] = 2
  return file({ WordDocument: body, "0Table": table })
}

function xls(encrypted = false, cells?: Uint8Array) {
  const record = (type: number, data = new Uint8Array()) => join(block(4, { 0: type, 2: data.length }), data)
  const bof = (kind: number) => record(0x809, block(16, { 0: 0x600, 2: kind }))
  const sheet = (hidden: number, offset: number) => record(0x85, join(
    block(8, { 4: hidden, 6: 0x102 }, { 0: offset }), wide("计划")))
  const sst = record(0xfc, join(block(11, { 8: 2, 9: 256 }, { 0: 2, 4: 2 }), wide("价格"), new Uint8Array([3,0,0,111,108,100])))
  const globals = join(bof(5), encrypted ? record(0x2f) : sst, sheet(0, 128), sheet(1, 256), record(10))
  const book = new Uint8Array(4096)
  book.set(globals)
  const values = cells ?? join(record(0xfd, block(10)), record(0x27e, block(10, { 2: 1 }, { 6: 42 * 4 + 2 })))
  book.set(join(bof(16), values, record(10)), 128)
  book.set(join(bof(16), record(0xfd, block(10, {}, { 6: 1 })), record(10)), 256)
  return file({ Workbook: book })
}

function slides(previous = 0) {
  const rec = (type: number, body: Uint8Array, flags = 0) => join(block(8, { 0: flags, 2: type }, { 4: body.length }), body)
  const slide = rec(1006, rec(1036, rec(0xf00d, rec(4000, wide("计划")))), 15)
  const list = join(rec(1011, block(20, {}, { 0: 2 })), rec(4008, new Uint8Array([65,66])))
  const document = rec(1000, join(rec(4080, list, 15), rec(4080, list, 47)), 15)
  const persist = rec(6002, block(12, {}, { 0: 0x200001, 4: 0, 8: document.length }))
  const directory = document.length + slide.length
  const edit = rec(4085, block(28, {}, { 8: previous, 12: directory, 16: 1 }))
  const user = rec(4086, block(24, {}, { 0: 20, 4: 0xe391c05f, 8: directory + persist.length }))
  return file({
    "PowerPoint Document": join(document, slide, persist, edit, rec(4000, wide("orphan"))),
    "Current User": user,
  }, true)
}

describe("read-only legacy Office excerpts", () => {
  it("uses only the active Word piece table and declines tracked deletions", () => {
    expect(legacyOffice(doc(), word)).toEqual([{ name: "", rows: [["正文"]] }])
    expect(legacyOffice(doc(true), word)).toEqual([])
    const field = doc()
    field[3 * 512 + 1024] = 0x13
    field[3 * 512 + 1025] = 0
    expect(legacyOffice(field, word)).toEqual([])
  })
  it("resolves BIFF8 cells without exposing hidden sheets or unreferenced strings", () => {
    expect(legacyOffice(xls(), excel)).toEqual([{ name: "计划", rows: [["价格", "42"]] }])
    expect(legacyOffice(xls(true), excel)).toEqual([])
  })
  it("shows cached BIFF8 formula results, ignoring the expression and orphan strings", () => {
    const formula = (column: number, value: Uint8Array) =>
      join(block(10, { 0: 6, 2: 25, 6: column }), value, block(8, { 6: 3 }), new Uint8Array([0x1e, 7, 0]))
    const number = new Uint8Array(8)
    new DataView(number.buffer).setFloat64(0, 42, true)
    const special = (kind: number, data = 0) => block(8, { 0: kind, 2: data, 6: 0xffff })
    const text = join(block(6, { 0: 0x207, 2: 7, 4: 2 }), new Uint8Array([1]), wide("金额"))
    const cells = join(formula(0, number), formula(1, special(1, 1)), formula(2, special(0)), text)
    expect(legacyOffice(xls(false, cells), excel)[0]?.rows).toEqual([["42", "TRUE", "金额"]])
    expect(legacyOffice(xls(false, join(formula(0, special(2, 7)), text)), excel)[0]?.rows).toEqual([["#DIV/0!"]])
  })
  it("follows the mini stream to the current PPT edit and skips notes and stale atoms", () => {
    expect(legacyOffice(slides(), ppt)).toEqual([{ name: "", rows: [["计划"], ["AB"]] }])
    expect(legacyOffice(slides(8), ppt)).toEqual([])
  })
  it("rejects wrong formats, partial files, oversized data and cyclic chains", () => {
    const data = doc()
    expect(legacyOffice(data, ppt)).toEqual([])
    expect(legacyOffice(data.subarray(0, 4096), word)).toEqual([])
    expect(legacyOffice(new Uint8Array(12 * 1024 * 1024 + 1), word)).toEqual([])
    new DataView(data.buffer).setUint32(520, 2, true)
    expect(legacyOffice(data, word)).toEqual([])
  })
})
