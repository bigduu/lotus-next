import { TextView, type TextViewDocument } from "nsh/base"

/** Match the settled Markdown renderer. Parsing never loads images. */
export function parseMarkdown(content: string, images = false): TextViewDocument {
  return TextView.parse(content, { html: false, images })
}

/** Use the same plain text for accessibility and selection checks. */
export function markdownText(content: string, images = false) {
  return TextView.plainText(parseMarkdown(content, images))
}
