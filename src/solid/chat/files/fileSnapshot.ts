import { readPickedFilePreview, readPickedZipText } from "@shared/services/FileOperationsService"

export const zipTextLimit = 256 * 1024

export async function fileSnapshot(path: string, selected?: string[]) {
  const label = path.split(/[\\/]/).at(-1) ?? path
  if (selected) {
    if (!selected.length) throw new Error("No selection")
    const entries = await readPickedZipText(path, selected)
    if (entries.length !== selected.length) throw new Error("Incomplete selection")
    return selected.map(name => {
      const entry = entries.find(item => item.name === name)
      if (typeof entry?.text !== "string") throw new Error("Missing file")
      return block(label + "/" + name, entry.text)
    }).join("\n\n")
  }
  const preview = await readPickedFilePreview(path)
  if (preview.mime !== "text/plain") throw new Error("Unsupported file")
  const bytes = Uint8Array.from(atob(preview.base64), char => char.charCodeAt(0))
  return block(label, new TextDecoder("utf-8", { fatal: true }).decode(bytes))
}

function block(name: string, content: string) {
  let length = 3
  for (const match of content.matchAll(/`+/g)) length = Math.max(length, match[0].length + 1)
  const fence = "`".repeat(length)
  return `[File] ${JSON.stringify(name)}\n${fence}text\n${content}\n${fence}`
}
