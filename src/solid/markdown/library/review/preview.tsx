import { createMemo, createSignal, Show } from "solid-js"
import type { MarkdownText } from "../../text"

const elements = new Set([
  "article", "aside", "header", "footer", "main", "nav", "section", "div", "span", "p", "strong",
  "b", "em", "i", "small", "mark", "del", "sub", "sup", "u", "pre", "code", "blockquote", "br", "hr",
  "h1", "h2", "h3", "h4", "h5", "h6", "ol", "ul", "li", "dl", "dt", "dd", "table", "caption",
  "thead", "tbody", "tfoot", "th", "td", "tr", "figure", "figcaption",
])
const properties = new Set([
  "display", "flex-direction", "flex-wrap", "align-items", "justify-content", "gap", "padding",
  "margin", "border", "border-radius", "background-color", "background", "color", "font-size",
  "font-weight", "text-align", "line-height", "width", "max-width",
])

function safeStyle(style: string) {
  return style.split(";").flatMap(rule => {
    const colon = rule.indexOf(":")
    const name = rule.slice(0, colon).trim().toLowerCase()
    const value = rule.slice(colon + 1).trim()
    // No functions, strings, escapes or URLs. Only bounded flat CSS tokens.
    return colon > 0 && properties.has(name) && /^[a-zA-Z0-9#.% -]{1,64}$/.test(value) ? [name + ":" + value] : []
  }).join(";")
}

/** Parse in an inert template document. Never mount its nodes or copy input attributes. */
export function previewDocument(html: string): string | null {
  if (html.length > 32_768) return null
  const template = document.createElement("template")
  template.innerHTML = html
  let remaining = 1024
  function render(node: Node, depth: number): string {
    if (--remaining < 0 || depth > 24) throw new RangeError()
    if (node.nodeType === Node.TEXT_NODE) {
      return (node.textContent ?? "").replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")
    }
    if (node.nodeType !== Node.ELEMENT_NODE) return ""
    const element = node as Element
    if (element.namespaceURI !== "http://www.w3.org/1999/xhtml") return ""
    const tag = ["a", "button", "label"].includes(element.localName) ? "span" : element.localName
    if (!elements.has(tag)) return ""
    const style = safeStyle(element.getAttribute("style") || "")
    const start = "<" + tag + (style ? ' style="' + style + '"' : "") + ">"
    if (tag === "br" || tag === "hr") return start
    return start + Array.from(node.childNodes, child => render(child, depth + 1)).join("") + "</" + tag + ">"
  }
  try {
    const body = Array.from(template.content.childNodes, child => render(child, 0)).join("")
    if (!body.trim()) return null
    return `<!doctype html><html><head><meta charset="utf-8">
      <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">
      <style>
        *{box-sizing:border-box}body{margin:1rem;font:15px/1.5 system-ui,sans-serif;color:#172334;background:#fff;overflow-wrap:anywhere}
        h1,h2,h3{line-height:1.2}table{border-collapse:collapse}td,th{border:1px solid #d9dce0;padding:.5rem}
        blockquote{margin:1em 0;padding:.5rem 1rem;border-left:3px solid #63778f}pre{white-space:pre-wrap}
      </style></head><body>${body}</body></html>`
  } catch {
    return null
  }
}

export function PagePreview(props: { html: string; text: MarkdownText }) {
  const [phone, setPhone] = createSignal(false)
  const content = createMemo(() => previewDocument(props.html))
  return <Show when={content()} fallback={<span role="status">{props.text("ui_review_no_html")}</span>}>
    {page => <>
      <div class="lv-controls">
        <button type="button" aria-pressed={!phone() ? "true" : "false"} onClick={() => setPhone(false)}>{props.text("ui_review_desktop")}</button>
        <button type="button" aria-pressed={phone() ? "true" : "false"} onClick={() => setPhone(true)}>{props.text("ui_review_phone")}</button>
        <span>{props.text("ui_review_preview")}</span>
      </div>
      <div class="lv-viewport">
        <iframe title={props.text("preview_read_only")} sandbox="" referrerpolicy="no-referrer"
          width={phone() ? 375 : 1024} height={phone() ? 480 : 360} srcdoc={page()} />
      </div>
    </>}
  </Show>
}
