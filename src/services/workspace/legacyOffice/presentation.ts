import type { OfficePage } from "../officePreview"
import { Binary, check, type compound } from "./compound"

// MS-PPT: follow CurrentUserAtom -> UserEditAtom -> PersistDirectoryAtom.
// Support a single complete save. Never scan old saves or orphan slide data.
export function presentation(stream: ReturnType<typeof compound>): OfficePage[] {
  const ppt = stream("PowerPoint Document")
  let budget = 50_000
  function record(source: Binary, pos = 0) {
    check(--budget > 0)
    return {
      type: source.short(pos + 2), instance: source.short(pos) >>> 4,
      body: source.part(pos + 8, source.long(pos + 4)),
    }
  }
  function* children(source: Binary) {
    for (let pos = 0; pos < source.byteLength;) {
      const item = record(source, pos)
      yield item
      pos += 8 + item.body.byteLength
    }
  }
  const user = record(stream("Current User"))
  check(user.type === 4086 && user.body.long(4) === 0xe391c05f)
  const edit = record(ppt, user.body.long(8))
  check(edit.type === 4085 && !edit.body.long(8) && edit.body.byteLength === 28)
  const directory = record(ppt, edit.body.long(12))
  check(directory.type === 6002 || directory.type === 6001)
  const offsets = new Map<number, number>()
  for (let p = 0; p < directory.body.byteLength;) {
    const run = directory.body.long(p)
    p += 4
    const count = run >>> 20
    check(count && offsets.size + count <= 8192)
    for (let i = 0; i < count; i++, p += 4) {
      const id = (run & 0xfffff) + i
      check(!offsets.has(id))
      offsets.set(id, directory.body.long(p))
    }
  }
  function resolve(id: number, type: number) {
    const pos = offsets.get(id)
    check(pos !== undefined && pos < edit.body.long(12))
    const item = record(ppt, pos)
    check(item.type === type)
    return item.body
  }

  const pages: OfficePage[] = []
  let rows: string[][] | undefined
  let remaining = 1_000_000
  function addText(type: number, body: Binary) {
    if (!rows || rows.length >= 200 || (type !== 4000 && type !== 4008)) return
    check((remaining -= body.byteLength) >= 0)
    const value = body.text(type === 4000).slice(0, 4096).trim()
    if (value) rows.push([value])
  }
  function drawing(data: Binary, depth: number) {
    check(depth < 16)
    for (const { type, body } of children(data)) {
      if (type === 0xf00a && body.long(4) & 8) return // deleted OfficeArt shape
      if ([0xf002, 0xf003, 0xf004].includes(type)) drawing(body, depth + 1)
      if (type === 0xf00d) {
        for (const text of children(body)) addText(text.type, text.body)
      }
    }
  }
  const document = resolve(edit.body.long(16), 1000)
  for (const list of children(document)) {
    if (list.type !== 4080 || list.instance !== 0) continue // exclude notes and masters
    for (const { type, body } of children(list.body)) {
      if (type !== 1011) {
        addText(type, body)
        continue
      }
      if (pages.length >= 100) break
      const slide = resolve(body.long(0), 1006)
      rows = []
      for (const atom of children(slide)) {
        if (atom.type === 1017 && atom.body.byte(10) & 4) {
          rows = undefined
          break
        }
        if (atom.type === 1036) drawing(atom.body, 0)
      }
      if (rows) pages.push({ name: "", rows })
    }
    break
  }
  return pages.filter(page => page.rows.length)
}
