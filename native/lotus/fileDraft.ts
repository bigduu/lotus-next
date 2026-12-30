import { batch, Picker, signal } from "nsh"
import { fileBlock } from "../../src/shared/utils/fileBlock"
import { localize as l, text as tr } from "./preferences"
import { archiveLimit, memberLimit, readText, safeLabel, selectionLimit, zipIndex } from "./zipText"

const textLimit = 2 * 1024 * 1024
const countLimit = 8
const extensions = (
  "txt md mdx markdown rst log csv tsv json jsonl toml yaml yml xml sql rs py ts tsx js jsx mjs cjs css scss " +
  "go swift sh bash zsh fish c h cpp hpp cs java kt rb php lua vue svelte dart diff patch htm html svg"
).split(" ")
const archive = (name: string) => /\.zip$/i.test(name)
const textFile = (name: string) => extensions.includes(name.slice(name.lastIndexOf(".") + 1).toLowerCase()) && name.includes(".")
const byteCount = (text: string) => new TextEncoder().encode(text).length
const capacity = () => l("最多 8 个文件，文本合计不超过 2 MiB。", "Choose up to 8 files and 2 MiB of text in total.")
const invalidText = () => l("无法读取，请选择 UTF-8 文本文件。", "Could not read this file. Choose UTF-8 text.")
export const unverifiedFiles = () => l("无法核对该会话身份，请刷新会话或升级 Bamboo。", "Could not verify this session. Refresh it or update Bamboo.")

export type FilePart = { path: string; text: string }
export type ReviewedFile = { name: string; parts: FilePart[]; destination?: string }
type Review = { name: string; index?: ReturnType<typeof zipIndex>; preview?: ReviewedFile; attached?: boolean }

export function fileLabel(file: ReviewedFile, part: FilePart) {
  return part.path ? file.name + "/" + part.path : file.name
}

export function fileMessage(draft: string, files: ReviewedFile[]) {
  if (!files.length) return draft
  const blocks = files.flatMap((file) => file.parts.map((part) => fileBlock(fileLabel(file, part), part.text)))
  return (draft ? [draft, ...blocks] : blocks).join("\n\n")
}

// Applies equally to confirmed picker data and explicitly restored local copies.
// The only retained fields are display labels and reviewed text, never a grant.
export function validFiles(value: unknown): value is ReviewedFile[] {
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

export function fileDraft(identity: () => string, locked: () => boolean, report: (message: string) => void) {
  const items = signal<ReviewedFile[]>([])
  const review = signal<Review | null>(null)
  const loading = signal(false)
  const error = signal("")
  let revision = 0, target = ""
  const pending = () => loading() || !!review()
  function cancel() {
    revision++
    batch(() => {
      loading.set(false)
      review.set(null)
      error.set("")
    })
  }
  function replace(next: ReviewedFile[]) {
    batch(() => {
      cancel()
      items.set(next)
    })
  }
  const current = () => target === identity() && !locked()
  const verified = (file: ReviewedFile) => file.destination === identity()
  async function pick(choose: typeof Picker.pickFiles = (options) => Picker.pickFiles(options)) {
    if (locked() || pending()) return
    if (items().length >= countLimit) return report(capacity())
    const seq = ++revision
    target = identity()
    loading.set(true)
    report("")
    let reading = false, zip = false
    try {
      const result = await choose({
        multiple: false,
        filters: [{ name: tr("analysis_choose"), extensions: [...extensions, "zip"] }],
        maxSize: archiveLimit,
      })
      if (!result.length || seq !== revision || !current()) return
      const { file, name, size, status } = result[0]
      zip = archive(name)
      if (status !== "read" || !file || size > archiveLimit || (!zip && size > textLimit))
        return report(zip ? tr("analysis_large") : capacity())
      if (result.length !== 1 || file.name !== name || !safeLabel(name) || name.includes("/") || file.size !== size)
        return report(tr("analysis_denied"))
      if (!zip && !textFile(name)) return report(invalidText())
      if (items().some((item) => item.name === name))
        return report(l("草稿中已有同名文件，请先移除。", "Remove the file with this name from the draft first."))
      const bytes = new Uint8Array(await file.arrayBuffer())
      if (seq !== revision || !current()) return
      if (bytes.length !== size) return report(tr("analysis_denied"))
      reading = true
      if (zip) {
        const index = zipIndex(bytes, textFile)
        if (!index.entries.length) return report(tr("analysis_empty"))
        review.set({ name, index })
      } else {
        review.set({ name, preview: { name, parts: [{ path: "", text: readText(bytes) }] } })
      }
    } catch {
      if (seq === revision && current()) report(!reading ? tr("analysis_denied") : zip ? tr("analysis_bad_zip") : invalidText())
    } finally {
      if (seq === revision) loading.set(false)
    }
  }
  function preview(names: string[]) {
    const source = review()
    if (!source?.index || !current()) return
    error.set("")
    try {
      const parts = source.index.read(names)
      review.set({ ...source, preview: { name: source.name, parts } })
    } catch {
      error.set(tr("analysis_bad_zip"))
    }
  }
  function confirm() {
    const source = review()
    if (!source?.preview) return
    if (!current()) {
      cancel()
      return report(unverifiedFiles())
    }
    const confirmed = { ...source.preview, destination: target }
    const next = source.attached
      ? items().map((item) => item === source.preview ? confirmed : item)
      : [...items(), confirmed]
    if (!validFiles(next)) return error.set(capacity())
    replace(next)
  }
  return {
    items, loading, review, error, locked, current, verified, pending, pick, preview, confirm, cancel, replace,
    back() {
      const source = review()
      if (source?.index) {
        error.set("")
        review.set({ name: source.name, index: source.index })
      }
    },
    view(file: ReviewedFile) {
      if (pending() || locked() || !items().includes(file)) return
      target = identity()
      review.set({ name: file.name, preview: file, attached: true })
    },
    remove(file: ReviewedFile) {
      if (!locked() && !pending()) replace(items().filter((item) => item !== file))
    },
  }
}
