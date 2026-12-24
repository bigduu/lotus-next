// A read-only excerpt. Neither formulas nor embedded resources are evaluated.
export type OfficePage = { name: string; rows: string[][] }
type Parts = Record<string, string>
const maxRows = 200
const maxColumns = 32
const maxPages = 100

function parse(xml?: string) {
  if (!xml || /<!DOCTYPE|<!ENTITY|<\?xml-stylesheet/i.test(xml)) throw new Error("Invalid XML")
  const doc = new DOMParser().parseFromString(xml, "application/xml")
  if (doc.getElementsByTagName("parsererror").length) throw new Error("Malformed XML")
  return doc.documentElement
}

const elements = (root: Element, tag: string, limit: number) => {
  const nodes = root.getElementsByTagNameNS("*", tag)
  const list: Element[] = []
  for (let i = 0; i < limit && nodes[i]; i++) list.push(nodes[i])
  return list
}

function attribute(el: Element, key: string) {
  return Array.from(el.attributes).find(attr => attr.localName === key)?.value ?? ""
}

function runs(el: Element) {
  return elements(el, "t", 512)
    .filter(node => node.parentElement?.localName !== "rPh")
    .map(node => node.textContent).join("").slice(0, 4096)
}

function sheetRows(root: Element, shared: string[], odf = false) {
  const rows: string[][] = []
  for (const row of elements(root, odf ? "table-row" : "row", maxRows)) {
    if (rows.length === maxRows) break
    const cells: string[] = []
    if (/^(1|true|on)$/.test(attribute(row, "hidden"))) continue
    for (const cell of Array.from(row.children)) {
      if (cells.length >= maxColumns) break
      if (odf) {
        if (!["covered-table-cell", "table-cell"].includes(cell.localName)) continue
        const count = Math.min(maxColumns - cells.length, Math.max(1, Number(attribute(cell, "number-columns-repeated")) || 1))
        const text = (cell.textContent ?? "").slice(0, 4096)
        for (let i = 0; i < count; i++) cells.push(text)
        continue
      }
      if (cell.localName !== "c") continue
      const label = /^([A-Z]{1,3})\d+$/.exec(attribute(cell, "r"))?.[1]
      const col = label ? Array.from(label).reduce((n, c) => n * 26 + c.charCodeAt(0) - 64, 0) - 1 : cells.length
      if (col >= maxColumns || col < cells.length) continue
      while (cells.length < col) cells.push("")
      const value = elements(cell, "v", 1)[0]?.textContent ?? ""
      const type = attribute(cell, "t")
      cells.push(type === "s" ? (/^\d+$/.test(value) ? shared[Number(value)] ?? "" : "")
        : type === "inlineStr" ? runs(cell) : value.slice(0, 4096))
    }
    const count = odf ? Math.max(1, Number(attribute(row, "number-rows-repeated")) || 1) : 1
    for (let i = 0; i < count && rows.length < maxRows; i++) rows.push(cells)
  }
  return rows
}

function odfPages(xml: string): OfficePage[] {
  const root = parse(xml)
  const body = elements(root, "body", 1)[0]?.firstElementChild
  if (!body) return []
  // Remove non-content subtrees before reading any text, including text in cells.
  const ignored = new Set(["notes", "tracked-changes", "deletion", "annotation", "hidden-text"])
  for (const el of Array.from(body.getElementsByTagName("*"))) {
    if (ignored.has(el.localName) || ["hidden", "collapse", "filter"].includes(attribute(el, "visibility"))
      || attribute(el, "display") === "false") el.remove()
  }
  const paragraphs = (el: Element) => elements(el, "p", maxRows).map(p => [(p.textContent ?? "").slice(0, 4096)])
  if (body.localName === "text") return [{ name: "", rows: paragraphs(body) }]
  const sheet = body.localName === "spreadsheet"
  return elements(body, sheet ? "table" : "page", maxPages).map(el => ({
    name: attribute(el, "name"), rows: sheet ? sheetRows(el, [], true) : paragraphs(el),
  }))
}

export function officePreview(parts: Parts): OfficePage[] {
  if (parts["content.xml"]) return odfPages(parts["content.xml"])
  const slides = Boolean(parts["ppt/presentation.xml"])
  const dir = slides ? "ppt" : "xl"
  const file = slides ? "presentation.xml" : "workbook.xml"
  const root = parse(parts[dir + "/" + file])
  const rels = parse(parts[dir + "/_rels/" + file + ".rels"])
  const targets = new Map<string,string>()
  for (const rel of elements(rels, "Relationship", 1024)) {
    const target = attribute(rel, "Target")
    if (attribute(rel, "TargetMode") === "External") continue
    const path = target.startsWith("/") ? target.slice(1) : dir + "/" + target
    if ((slides ? /^ppt\/slides\/slide\d+\.xml$/ : /^xl\/worksheets\/sheet\d+\.xml$/).test(path)) {
      targets.set(attribute(rel, "Id"), path)
    }
  }
  const strings = parts["xl/sharedStrings.xml"]
  const shared = strings && !slides ? elements(parse(strings), "si", 50000).map(runs) : []
  const pages: OfficePage[] = []
  const seen = new Set<string>()
  for (const item of elements(root, slides ? "sldId" : "sheet", maxPages)) {
    if (["hidden", "veryHidden"].includes(attribute(item, "state"))) continue
    const id = Array.from(item.attributes).find(attr => attr.localName === "id" && attr.namespaceURI)?.value
    const path = id && targets.get(id)
    if (!path || seen.has(path) || !parts[path]) continue
    seen.add(path)
    const page = parse(parts[path])
    if (slides && /^(0|false|off)$/.test(attribute(page, "show"))) continue
    const rows = slides ? elements(page, "p", maxRows).map(p => [runs(p)]).filter(row => row[0]) : sheetRows(page, shared)
    pages.push({name: attribute(item, "name"), rows})
  }
  return pages
}
