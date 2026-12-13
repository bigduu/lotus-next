import type { Message } from "@shared/types/chatMessages"
import { parseFileChangeResultPayload } from "@shared/utils/resultFormatters"
import { displayFileChangePath } from "@/lib/chat/fileChangePresentation"
import { isViewImageTool, safeViewImageSource } from "@/lib/chat/viewImageSources"
import { groupSessionFileChanges, type SessionFileChange, type SessionFileChangeGroup } from "@/lib/sessionFileChanges"
import { buildEntries } from "./toolPresentation"

type Result =
  | { kind: "file"; id: string; group: SessionFileChangeGroup }
  | { kind: "image"; id: string; src: string; name?: string; number: number }

const editTool = /^(?:edit|write|multi_?edit|apply_?patch|edit_?file|write_?file|notebook_?edit)$/i

/** Project just the mounted reply. Pair calls within the same activity as ToolActivity
 * does, so a reused call ID in a later round cannot supply another call's result. */
export function turnResults(sources: Message[][], workspace?: string): Result[] {
  const files: SessionFileChange[] = []
  const images = new Map<string, Result>()
  for (const source of sources) {
    const relevant = source.some(message => message.role === "assistant" && message.type === "tool_call" &&
      message.toolCalls.some(call => editTool.test(call.toolName) || isViewImageTool(call.toolName)))
    if (!relevant) continue
    // The activity renderer indexes by call ID. Ambiguous IDs cannot establish
    // which result belongs to which tool, so omit those shortcuts.
    const calls = new Set<string>()
    const results = new Set<string>()
    const ambiguous = new Set<string>()
    for (const message of source) {
      if (message.role !== "assistant") continue
      if (message.type === "tool_call") for (const { toolCallId } of message.toolCalls) {
        if (calls.has(toolCallId)) ambiguous.add(toolCallId)
        calls.add(toolCallId)
      }
      if (message.type === "tool_result") {
        if (!calls.has(message.toolCallId) || results.has(message.toolCallId)) ambiguous.add(message.toolCallId)
        results.add(message.toolCallId)
      }
    }
    for (const entry of buildEntries(source)) {
      if (ambiguous.has(entry.id) || !entry.result || entry.result.isError) continue
      if (editTool.test(entry.toolName)) {
        const payload = parseFileChangeResultPayload(entry.result.text)
        if (payload) files.push({ id: entry.id, payload })
      }
      for (const image of entry.images ?? []) {
        const src = safeViewImageSource(image)
        if (!src || images.has(src)) continue
        const path = entry.params?.path ?? entry.params?.file_path
        const name = typeof path === "string" ? displayFileChangePath(path, "basename") : undefined
        const number = images.size + 1
        images.set(src, { kind: "image", id: "image-" + number, src, name, number })
      }
    }
  }
  const groups = groupSessionFileChanges(files, workspace)
  const results: Result[] = groups.map(group => ({ kind: "file", id: group.id, group }))
  // Give each available kind a place in the first two slots.
  const [first, ...rest] = images.values()
  if (first) results.splice(1, 0, first)
  return results.concat(rest)
}
