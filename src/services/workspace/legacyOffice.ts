import type { OfficePage } from "./officePreview"
import { Binary, check, compound } from "./legacyOffice/compound"
import { presentation } from "./legacyOffice/presentation"

type Stream = ReturnType<typeof compound>

// MS-DOC, FibRgFcLcb97.fcPlcfBteChpx. Decline revisions/hidden text:
// never try to recover runs from deleted data or unused sectors.
function checkFormatting(doc: Binary, table: Binary) {
  const bins = table.part(doc.long(250), doc.long(254))
  const count = (bins.byteLength - 4) / 8
  check(Number.isInteger(count) && count > 0 && count <= 4096)
  let budget = 200_000
  for (let i = 0; i < count; i++) {
    const page = doc.part(bins.long(4 * (count + 1 + i)) * 512, 512)
    const runs = page.byte(511)
    check(runs > 0 && runs <= 101)
    for (let j = 0; j < runs; j++) {
      const start = page.byte(4 * (runs + 1) + j) * 2
      if (!start) continue
      const props = page.part(start + 1, page.byte(start))
      for (let p = 0; p < props.byteLength;) {
        check(--budget > 0)
        const op = props.short(p)
        check(![0x0800, 0x0802, 0x083c, 0x0811].includes(op))
        p += 2
        const width = [1, 1, 2, 4, 2, 2, 0, 3][op >>> 13]
        p += width || 1 + props.byte(p)
        check(p <= props.byteLength)
      }
    }
  }
}

// Word 97+: use only the current piece table and main story's CP range.
// Reject encrypted, obfuscated or complex piece formatting rather than guessing.
function word(stream: Stream): OfficePage[] {
  const doc = stream("WordDocument")
  const flags = doc.short(10)
  check(doc.short(0) === 0xa5ec && doc.short(2) >= 0xc1 && !(flags & 0x8100))
  check(doc.short(32) === 14 && doc.short(62) === 22 && doc.short(152) >= 34)
  const length = doc.long(76)
  check(length > 0 && length <= 1024 * 1024)
  const table = stream(flags & 512 ? "1Table" : "0Table")
  checkFormatting(doc, table)
  const clx = table.part(doc.long(418), doc.long(422))
  check(clx.byte(0) === 2 && clx.long(1) + 5 === clx.byteLength)
  const pieces = (clx.long(1) - 4) / 12
  check(Number.isInteger(pieces) && pieces > 0 && pieces <= 8192 && clx.long(5) === 0)
  const chunks: string[] = []
  let cp = 0
  for (let i = 0; i < pieces && cp < length; i++) {
    const end = Math.min(length, clx.long(9 + 4 * i))
    const pcd = 9 + 4 * pieces + i * 8
    const fc = clx.long(pcd + 2)
    const narrow = Boolean(fc & 0x40000000)
    const offset = narrow ? (fc & 0x3fffffff) / 2 : fc
    check(end > cp && Number.isInteger(offset) && offset >= doc.long(24) && !clx.short(pcd + 6))
    const part = doc.part(offset, (end - cp) * (narrow ? 1 : 2))
    chunks.push(narrow ? new TextDecoder("windows-1252").decode(part) : part.text(true))
    cp = end
  }
  check(cp === length)
  const text = chunks.join("")
  // Field instructions may contain private locations. Only show plain stories.
  check(!text.includes("\u0013") && !text.includes("\0"))
  const rows = text.replaceAll("\u0007", "\t").split(/[\r\n\v\f]/, 200).filter(Boolean).map(line => [line.slice(0, 4096)])
  return rows.length ? [{ name: "", rows }] : []
}

function sharedStrings(record: Binary) {
  const values: string[] = []
  let pos = 8
  const count = record.long(4)
  check(count <= 50_000)
  for (let i = 0; i < count; i++) {
    const n = record.short(pos)
    const flags = record.byte(pos + 2)
    pos += 3
    const formats = flags & 8 ? record.short(pos) * 4 : 0
    if (flags & 8) pos += 2
    const extension = flags & 4 ? record.long(pos) : 0
    if (flags & 4) pos += 4
    const wide = !!(flags & 1)
    const size = n * (wide ? 2 : 1)
    // A string spanning CONTINUE records is outside this excerpt.
    if (pos + size > record.byteLength) break
    values.push(record.part(pos, size).text(wide).slice(0, 4096))
    pos += size + formats + extension
    if (pos >= record.byteLength) break
  }
  return values
}

function rk(bits: number) {
  const value = new DataView(new ArrayBuffer(8))
  value.setUint32(4, bits & ~3, true)
  const n = bits & 2 ? bits >> 2 : value.getFloat64(0, true)
  return String(bits & 1 ? n / 100 : n)
}

const formulaErrors: Record<number, string> = {
  0: "#NULL!", 7: "#DIV/0!", 15: "#VALUE!", 23: "#REF!", 29: "#NAME?", 36: "#NUM!", 42: "#N/A",
}

// The BIFF8 FormulaValue field is a double or a tagged result. A string
// result's text lives in a separate STRING record, never in the expression.
function formulaCache(item: Binary) {
  if (item.short(12) !== 0xffff) {
    const value = item.getFloat64(6, true)
    return Number.isFinite(value) ? String(value) : ""
  }
  switch (item.byte(6)) {
    case 0: return null
    case 1: return item.byte(8) ? "TRUE" : "FALSE"
    case 2: return formulaErrors[item.byte(8)] ?? "#ERROR!"
    default: return ""
  }
}

// BIFF8. BoundSheet8 points at active worksheet substreams. Unreferenced
// strings, chart streams, hidden sheets, formula tokens and macros are ignored.
function workbook(stream: Stream): OfficePage[] {
  const book = stream("Workbook")
  let budget = 200_000
  function* records(offset: number, kind: number) {
    check(book.short(offset) === 0x809 && book.short(offset + 4) === 0x600 && book.short(offset + 6) === kind)
    let depth = 0
    while (--budget > 0) {
      const type = book.short(offset)
      const item = book.part(offset + 4, book.short(offset + 2))
      offset += 4 + item.byteLength
      check(type !== 0x2f && item.byteLength <= 8224)
      if (type === 0x809) depth++
      else if (type === 0xa) {
        if (!--depth) return
      } else if (depth === 1) yield { type, item }
    }
    throw new Error("Too many workbook records")
  }

  const sheets: { offset: number; name: string }[] = []
  let strings: string[] = []
  for (const { type, item } of records(0, 5)) {
    if (type === 0xfc) strings = sharedStrings(item)
    if (type !== 0x85 || item.short(4) !== 0 || sheets.length >= 100) continue
    const wide = !!(item.byte(7) & 1)
    const name = item.part(8, item.byte(6) * (wide ? 2 : 1)).text(wide)
    sheets.push({ offset: item.long(0), name })
  }
  const pages: OfficePage[] = []
  let remaining = 1_000_000
  for (const sheet of sheets) {
    const rows: string[][] = []
    let pendingString: ((value: string) => void) | undefined
    for (const { type, item } of records(sheet.offset, 0x10)) {
      if (pendingString) {
        // Shared/array formula metadata may precede the cached STRING.
        if ([0x4bc, 0x221, 0x236].includes(type)) continue
        if (type === 0x207) {
          const wide = !!(item.byte(2) & 1)
          const size = item.short(0) * (wide ? 2 : 1)
          if (size <= item.byteLength - 3) pendingString(item.part(3, size).text(wide).slice(0, 4096))
        }
        pendingString = undefined
      }
      if (![0x06, 0xfd, 0x203, 0x27e, 0xbd, 0x205].includes(type)) continue
      const row = item.short(0)
      const col = item.short(2)
      if (row >= 200 || col >= 32) continue
      const set = (c: number, value: string) => {
        check((remaining -= value.length) >= 0)
        while (rows.length <= row) rows.push([])
        while (rows[row].length <= c) rows[row].push("")
        rows[row][c] = value
      }
      if (type === 0x06) {
        const value = formulaCache(item)
        if (value === null) pendingString = text => set(col, text)
        else set(col, value)
      }
      if (type === 0xfd) set(col, strings[item.long(6)] ?? "")
      if (type === 0x203) set(col, String(item.getFloat64(6, true)))
      if (type === 0x27e) set(col, rk(item.long(6)))
      if (type === 0x205 && !item.byte(7)) set(col, item.byte(6) ? "TRUE" : "FALSE")
      if (type === 0xbd) {
        const last = item.short(item.byteLength - 2)
        check(item.byteLength === 6 + 6 * (last - col + 1))
        for (let c = col; c <= last && c < 32; c++) set(c, rk(item.long(6 + 6 * (c - col))))
      }
    }
    if (rows.some(row => row.some(Boolean))) pages.push({ name: sheet.name, rows })
  }
  return pages
}

export function legacyOffice(bytes: Uint8Array, mime: string): OfficePage[] {
  try {
    const stream = compound(bytes)
    if (mime === "application/msword") return word(stream)
    if (mime === "application/vnd.ms-excel") return workbook(stream)
    if (mime === "application/vnd.ms-powerpoint") return presentation(stream)
  } catch {
    // Malformed, encrypted and unsupported files have no safe text fallback.
  }
  return []
}
