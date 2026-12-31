import { fileBlock } from "./fileBlock"

export const selectionLimit = 256 * 1024
export const memberLimit = 256

export function safeLabel(label: string) {
  return (
    !!label && label.length <= 512 &&
    !/[\\:\p{Cc}\p{Cf}\u2028\u2029]/u.test(label) &&
    label.split("/").every((part) => !!part && part !== "." && part !== ".." && part === part.trim())
  )
}

export const textLimit = 2 * 1024 * 1024
export const countLimit = 8
export const extensions = (
  "txt md mdx markdown rst log csv tsv json jsonl toml yaml yml xml sql rs py ts tsx js jsx mjs cjs css scss " +
  "go swift sh bash zsh fish c h cpp hpp cs java kt rb php lua vue svelte dart diff patch htm html svg"
).split(" ")
export const archive = (name: string) => /\.zip$/i.test(name)
export const textFile = (name: string) => extensions.includes(name.slice(name.lastIndexOf(".") + 1).toLowerCase()) && name.includes(".")
const byteCount = (text: string) => new TextEncoder().encode(text).length

export type FilePart = { path: string; text: string }
export type DraftFile = { name: string; parts: FilePart[] }

export function fileLabel(file: DraftFile, part: FilePart) {
  return part.path ? file.name + "/" + part.path : file.name
}

export function fileMessage(draft: string, files: DraftFile[]) {
  if (!files.length) return draft
  const blocks = files.flatMap((file) => file.parts.map((part) => fileBlock(fileLabel(file, part), part.text)))
  return (draft ? [draft, ...blocks] : blocks).join("\n\n")
}

// Applies equally to confirmed picker data and explicitly restored local copies.
// The only retained fields are display labels and reviewed text, never a grant.
export function validFiles(value: unknown): value is DraftFile[] {
  if (!Array.isArray(value) || value.length > countLimit) return false
  let remaining = textLimit
  const names = new Set<string>()
  for (const file of value) {
    if (!file || typeof file.name !== "string" || !safeLabel(file.name) || file.name.includes("/") ||
      names.has(file.name) || !Array.isArray(file.parts) || !file.parts.length || file.parts.length > memberLimit) return false
    names.add(file.name)
    const paths = new Set<string>()
    let total = 0
    for (const part of file.parts) {
      if (!part || typeof part.path !== "string" || typeof part.text !== "string" || part.text.includes("\0") ||
        paths.has(part.path)) return false
      paths.add(part.path)
      if (archive(file.name) ? !safeLabel(part.path) || !textFile(part.path) : part.path !== "" || !textFile(file.name))
        return false
      total += byteCount(part.text)
    }
    if (archive(file.name) && total > selectionLimit) return false
    remaining -= total
    if (remaining < 0) return false
  }
  return true
}
