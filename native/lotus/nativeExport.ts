import { product } from "./Product"
import { saveDownload } from "./saveDownload"
import type { TranscriptRow } from "./messageProjection"
import { conversationPdf } from "./pdf"

export function exportName(title: string, format: string) {
  const safe =
    Array.from(title, (c) => (c.charCodeAt(0) < 32 || c.charCodeAt(0) === 127 ? "-" : c))
      .join("")
      .replace(/[\\/:]/g, "-")
      .replace(/^\.+/, "")
      .trim()
      .slice(0, 85) || product()
  return safe.endsWith("." + format) ? safe : safe + "." + format
}
export async function saveFile(
  name: string,
  ext: "pdf" | "md" | "jpg" | "json",
  data: string | Uint8Array,
  valid: () => boolean | Promise<boolean>,
) {
  return saveDownload({
    name: exportName(name, ext),
    data,
    valid,
    title: "保存到下载文件夹",
    format: { name: ext === "md" ? "Markdown" : ext === "jpg" ? "JPEG" : ext === "json" ? "JSON" : "PDF", extension: ext },
  })
}
export function exportMessages(rows: TranscriptRow[]) {
  return rows.flatMap((m) =>
    m.role === "user" || m.role === "assistant"
      ? [{ label: m.role === "user" ? "你" : product(), text: m.content }]
      : [],
  )
}
export async function saveTranscript(title: string, rows: TranscriptRow[], kind: "pdf" | "md", valid: () => boolean) {
  const messages = exportMessages(rows)
  if (!messages.length) throw Error("当前没有可导出的消息")
  const doc =
    kind === "pdf"
      ? await conversationPdf(title, messages, valid)
      : "# " + title + "\n\n" + messages.map((m) => "## " + m.label + "\n\n" + m.text).join("\n\n") + "\n"
  if (!valid()) throw Error("会话已切换，未导出")
  return saveFile(title, kind, doc, valid)
}
