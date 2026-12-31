import { parseConversationHistory } from "./ConversationHistory"
import { isRecord, type TranscriptRow, type History } from "./messageProjection"
import { BambooResponseError } from "./BambooSession"
import { sessionFileLocation, type SubagentFileChangeSource } from "../../src/lib/sessionFileLocation"
import type { SessionItem } from "./BambooChat"
import { safeId, requireRecord, type withPanel } from "./WorkbenchParts"

interface Evidence {
  id: string
  result?: string
  resultTruncated?: boolean
  failed?: boolean
  hidden?: boolean
}
const maxResult = 1_048_576
function resemblesEdit(name: string, result: string) {
  return result.trimStart().startsWith("{") &&
    (/^(?:edit|write|apply_patch|multiedit)$/i.test(name) || /"(?:file_path|unified|diff)"\s*:/.test(result.slice(0, 16000)))
}
// A shortened tool preview cannot establish a complete file list. Never parse
// the excerpt as a patch or retain the full tool output just for this panel.
export function rootEditsClipped(rows: TranscriptRow[]) {
  return rows.some((row) => row.tools?.some((tool) =>
    !tool.hidden && !tool.failed && !!tool.result &&
    (tool.resultTruncated || tool.result.length > maxResult) && resemblesEdit(tool.name, tool.result)))
}
export function changedFile(call: Evidence) {
  if (
    call.failed ||
    call.hidden ||
    call.resultTruncated ||
    !call.result ||
    !call.result.trimStart().startsWith("{") ||
    call.result.length > maxResult
  )
    return null
  try {
    const data = JSON.parse(call.result)
    if (
      typeof data.file_path !== "string" ||
      !data.file_path.trim() ||
      (data.workspace != null && typeof data.workspace !== "string") ||
      typeof data.operation !== "string" ||
      typeof data.diff?.unified !== "string" ||
      !data.diff.unified ||
      data.display_preference === "Hidden"
    )
      return null
    const lines = (data.diff.unified as string).split("\n")
    return {
      id: call.id,
      path: data.file_path as string,
      operation: data.operation as string,
      workspace: (data.workspace as string | undefined) || "",
      diff: data.diff.unified as string,
      lines,
      partial: data.diff.truncated === true,
      plus: lines.filter((l) => l.startsWith("+") && !l.startsWith("+++")).length,
      minus: lines.filter((l) => l.startsWith("-") && !l.startsWith("---")).length,
    }
  } catch {
    return null
  }
}
type Patch = NonNullable<ReturnType<typeof changedFile>>
export type Edit = Patch & {
  fileId: string
  filePath: string
  source: string
  actor?: string
  created?: string
}
type Child = SessionItem & { placement?: { kind?: string } | null }

function located(patch: Patch, workspace: string, created?: string, source?: SubagentFileChangeSource): Edit {
  const location = sessionFileLocation({ file_path: patch.path, workspace: patch.workspace }, workspace, source)
  return {
    ...patch, fileId: location.id, filePath: location.filePath, workspace: patch.workspace || workspace,
    created, source: source?.title ?? "", actor: source?.sessionId,
  }
}

// The visible row offset changes on every prepend. Only durable message and
// tool identities participate in selection and in a review acknowledgement.
export function rootEdits(rows: TranscriptRow[], workspace: string) {
  return rows.flatMap((row) => (row.tools ?? []).flatMap((tool) => {
    const patch = changedFile(tool)
    if (!patch) return []
    const id = JSON.stringify(["root", row.id || row.created_at, tool.id])
    return [located({ ...patch, id }, workspace, row.created_at)]
  }))
}

export function projectEdits(child: Child, history: unknown) {
  return projectHistory(child, history).edits
}

type FileHistory = {
  child: Child
  edits: Edit[]
  window?: History["window"]
  total?: number
  clipped?: boolean
  incomplete: boolean
  failed?: boolean
}
function projectHistory(child: Child, history: unknown): FileHistory {
  requireRecord(isRecord(history) && Array.isArray(history.messages) &&
    (!child.created_at || !history.session_created_at || history.session_created_at === child.created_at))
  const messages = history.messages, start = Number(history.history_start_index ?? 0)
  const source = {
    sessionId: child.id, title: child.title || child.id, workspace: child.workspace_path || "",
    separateFileLocation: !!child.placement && child.placement.kind !== "local",
  }
  const edits: Edit[] = []
  let clipped = false
  const page = parseConversationHistory({ base: "", session: child.id }, history, (call, result, index) => {
    if (result.length > maxResult && resemblesEdit(call.name, result)) clipped = true
    const message = messages[index - start]
    const id = JSON.stringify(["child", child.id, child.created_at, message.id, call.id])
    const patch = changedFile({ id, result })
    if (patch) edits.push(located(patch, source.workspace, typeof message.created_at === "string" ? message.created_at : undefined, source))
  })
  const total = history.total_message_count
  if (total != null) requireRecord(Number.isSafeInteger(total) && Number(total) >= start + messages.length)
  return {
    child, edits, window: page.window, total: typeof total === "number" ? total : undefined, clipped,
    incomplete: clipped || page.truncated || start > 0 || (total != null && Number(total) !== messages.length),
  }
}

export function validateChildren(root: string, rows: Child[]) {
  const seen = new Set([root])
  for (const row of rows) {
    requireRecord(
      row?.kind === "child" && row.root_session_id === root &&
      typeof row.id === "string" && !!row.id.trim() && !seen.has(row.id) &&
      (row.title == null || typeof row.title === "string") &&
      (row.created_at == null || typeof row.created_at === "string") &&
      (row.workspace_path == null || typeof row.workspace_path === "string"),
    )
    safeId(row.id)
    seen.add(row.id)
  }
  return rows
}

type Reader = ReturnType<typeof withPanel> & { forget(actor?: string): void }

// A denied index invalidates all child edits. A denial for one history
// must leave the parent and other children's notes intact.
async function read<T>(io: Reader, url: string, init: RequestInit, actor?: string) {
  try {
    return await io.read<T>(url, init)
  } catch (error) {
    if (error instanceof BambooResponseError && [401, 403, 404].includes(error.status)) io.forget(actor)
    throw error
  }
}
export type Descendants = { histories: FileHistory[]; total: number }
export const childLimit = 1000
const batchSize = 5

function readHistory(io: Reader, child: Child, before?: string) {
  const older = before ? "?limit=100&before_message_id=" + encodeURIComponent(before) : ""
  return read<unknown>(io, io.root + "history/" + safeId(child.id) + older, {
    cache: "no-store",
    headers: { Prefer: "bamboo-reasoning=defer", Accept: before ? "application/json" : "application/json; bamboo-history-limit=100" },
  }, child.id)
}

// One explicit action reads one page of the persisted descendant index.
// Stop on a denied read. Never use session references embedded in a tool result.
export async function loadEdits(io: Reader, previous?: Descendants): Promise<Descendants> {
  const rows = previous?.histories ?? [], offset = rows.length
  const limit = Math.min(batchSize, childLimit - offset)
  requireRecord(limit > 0 && io.alive())
  const page = await read<{ sessions: Child[]; total: number; offset: number }>(
    io, io.root + "sessions?limit=" + limit + "&offset=" + offset + "&kind=child&root_session_id=" + safeId(io.ref.session),
    { cache: "no-store" },
  )
  requireRecord(
    io.alive() && Array.isArray(page?.sessions) && page.sessions.length <= limit &&
    Number.isSafeInteger(page.total) && page.offset === offset && offset + page.sessions.length <= page.total &&
    (page.sessions.length > 0 || page.total === offset) && (!previous || page.total === previous.total),
  )
  validateChildren(io.ref.session, [...rows.map((entry) => entry.child), ...page.sessions])
  const next: FileHistory[] = []
  for (const child of page.sessions) {
    requireRecord(io.alive())
    try {
      const history = await readHistory(io, child)
      requireRecord(io.alive())
      next.push(projectHistory(child, history))
    } catch (error) {
      if (!io.alive() || (error instanceof BambooResponseError && [401, 403, 404].includes(error.status))) throw error
      next.push({ child, edits: [], failed: true, incomplete: true })
    }
  }
  return { histories: [...rows, ...next], total: page.total }
}

export async function earlierEdits(io: Reader, source: FileHistory): Promise<FileHistory> {
  const window = source.window
  requireRecord(window?.before && io.alive())
  const earlier = projectHistory(source.child, await readHistory(io, source.child, window.before))
  const page = earlier.window
  requireRecord(io.alive() && page && page.ids.length && page.before !== window.before && earlier.total === source.total &&
    page.start + page.ids.length === window.start)
  const ids = [...page.ids, ...window.ids]
  requireRecord(ids.every(Boolean) && new Set(ids).size === ids.length)
  const clipped = source.clipped || earlier.clipped
  return {
    ...source, window: { ...page, ids }, edits: [...earlier.edits, ...source.edits], clipped,
    incomplete: !!clipped || !!page.before || ids.length !== source.total,
  }
}
