const wordNamespaces = new Set([
  "http://schemas.openxmlformats.org/wordprocessingml/2006/main",
  "http://purl.oclc.org/ooxml/wordprocessingml/main",
])

// Only the main document part is returned by the Host. Never mount XML nodes,
// follow relationships, evaluate fields or expose deleted revision text.
export function wordPreview(xml: string): string | null {
  if (/<!DOCTYPE|<!ENTITY|<\?xml-stylesheet/i.test(xml)) return null
  const doc = new DOMParser().parseFromString(xml, "application/xml")
  const root = doc.documentElement
  const ns = root.namespaceURI
  if (root.localName !== "document" || !ns || !wordNamespaces.has(ns)) return null
  const body = root.getElementsByTagNameNS(ns, "body")[0]
  if (!body) return null
  const walker = doc.createTreeWalker(body, NodeFilter.SHOW_ELEMENT, {
    acceptNode(node) {
      const el = node as Element
      if (el.namespaceURI !== ns) return NodeFilter.FILTER_SKIP
      return ["del", "moveFrom"].includes(el.localName) ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT
    },
  })
  const runs: string[] = []
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    switch ((node as Element).localName) {
      case "p": case "br": case "cr": runs.push("\n"); break
      case "tab": runs.push("\t"); break
      case "t": if (!(node as Element).childElementCount) runs.push(node.textContent ?? ""); break
    }
  }
  return runs.join("").trim() || null
}
