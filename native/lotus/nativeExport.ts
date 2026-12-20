import { product } from "./Product"
// These modules are provided by NSH's native runtime. File access is limited
// by nsh.json and each destination is chosen in the AppKit save panel.
import { writeFile } from "fs/promises"
import { homedir } from "os"
import { pickSavePath } from "nsh/desktop"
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
  ext: "pdf" | "md" | "jpg",
  data: string | Uint8Array,
  valid?: () => boolean | Promise<boolean>,
) {
  const downloads = homedir() + "/Downloads"
  const path = await pickSavePath({
    fileName: exportName(name, ext),
    directory: downloads,
    title: "保存到下载文件夹",
    filters: [{ name: ext === "md" ? "Markdown" : ext === "jpg" ? "JPEG" : "PDF", extensions: [ext] }],
  })
  if (!path) return false
  if (!path.startsWith(downloads + "/") || !path.toLowerCase().endsWith("." + ext))
    throw Error("请选择下载文件夹中的 ." + ext + " 文件")
  if (valid && !(await valid())) throw Error("页面或会话已变化，请重新保存")
  await writeFile(path, data)
  return true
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
