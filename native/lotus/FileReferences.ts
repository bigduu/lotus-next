import { batch, effect, signal } from "nsh"
import { localize as l } from "./preferences"

export function filePath(uri: string) {
  // Inspect the original spelling before URL parsers can resolve dot segments.
  const raw = /^file:\/\/(?:localhost)?(\/[^?#]+)$/i.exec(uri)?.[1]
  if (!raw || /%2f|%5c/i.test(raw)) return
  try {
    const path = decodeURIComponent(raw)
    if (path.length > 4096 || /[\\\u061c\u200e\u200f\u2028-\u202e\u2066-\u2069]/.test(path)) return
    for (const c of path) {
      const code = c.charCodeAt(0)
      if (code < 32 || (code >= 127 && code <= 159)) return
    }
    if (path.slice(1).split("/").some(part => !part || part === "." || part === "..")) return
    return path
  } catch {
    return
  }
}

/** Format local references as text. This never opens a dropped path. */
export function pathReferences(uris: string[], workspace: string) {
  const result: string[] = []
  const root = workspace.startsWith("/") ? workspace.replace(/\/+$/, "") + "/" : ""
  let length = 0
  for (const uri of uris) {
    const path = filePath(uri)
    if (!path) continue
    const item = "@" + (root && path.startsWith(root) ? path.slice(root.length) : path)
    if (result.length >= 100 || (length += item.length + 1) > 32768) return []
    result.push(item)
  }
  return result
}

export function referenceInsertion(value: string, end: number, names: string[]) {
  const at = end >= 0 && end <= value.length ? end : value.length
  const left = value.slice(0, at), right = value.slice(at)
  if (/[\ud800-\udbff]$/.test(left) && /^[\udc00-\udfff]/.test(right)) return
  const existingSpace = /^[ \t]/.test(right)
  const insert = (left && !/\s$/.test(left) ? " " : "") + names.join(" ") + (existingSpace ? "" : " ")
  return { at, insert, caret: at + insert.length + Number(existingSpace), text: left + insert + right }
}

type Review = { target: string; names: string[]; before: string; end: number }
type Edit = NonNullable<ReturnType<typeof referenceInsertion>>

/** A drop is a local review. Recheck the destination after the owner read,
 * including edits and navigation during either in-flight request. */
export function createPathReview(input: {
  text(): string
  workspace(): string
  target(): string
  verify(): Promise<boolean>
  protect(): void
  report(value: string): void
}) {
  const pending = signal<Review | undefined>(undefined)
  const saving = signal(false)
  const current = (item: Review) => item === pending() && item.target === input.target() && item.before === input.text()
  effect(() => {
    const item = pending()
    if (item && !current(item)) pending.set(undefined)
  })
  function drop(uris: string[], end: number) {
    cancel()
    if (saving()) return
    const target = input.target(), names = pathReferences(uris, input.workspace())
    if (!target || !names.length) return
    pending.set({ target, names, before: input.text(), end })
  }
  function cancel() { pending.set(undefined) }
  async function insert(item: Review, active: () => boolean, edit: (e: Edit) => void) {
    if (saving() || !current(item) || !active()) return
    saving.set(true)
    try {
      const verified = await input.verify().catch(() => false)
      if (!current(item)) return
      cancel()
      const result = referenceInsertion(item.before, item.end, item.names)
      if (!active() || !verified || !result) {
        input.report(l(
          "无法核对路径和会话。刷新后请重新拖入文件。",
          "Could not confirm the path and chat. Refresh, then drop the files again.",
          "無法核對路徑與對話。重新整理後請再拖入檔案。",
          "パスとチャットを確認できません。更新してもう一度ドロップしてください。",
          "Chemin et discussion non confirmés. Actualisez et déposez de nouveau les fichiers.",
          "पथ और चैट की पुष्टि नहीं हुई। रीफ़्रेश करके फ़ाइलें फिर से डालें।",
        ))
        return
      }
      batch(() => {
        // The native insertion emits onChange and owns its undo step.
        // Never also assign a controlled value for the same insertion.
        input.protect()
        edit(result)
      })
    } finally {
      saving.set(false)
    }
  }
  return { pending, saving, drop, insert, cancel }
}
