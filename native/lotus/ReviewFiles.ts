import { compareRfc3339Instants } from "../../src/shared/utils/compareRfc3339Instants"
import type { Edit } from "./ReviewSources"

export type FileGroup = {
  id: string
  path: string
  edits: Edit[]
  plus: number
  minus: number
  partial: boolean
}

export function groupFiles(edits: Edit[]) {
  const groups = new Map<string, FileGroup>(), seen = new Map<string, Edit>()
  const ordered = edits.slice().sort((a, b) =>
    a.created && b.created ? compareRfc3339Instants(a.created, b.created) || 0 : 0,
  )
  for (const edit of ordered) {
    const previous = seen.get(edit.id)
    if (previous) {
      if (!sameEdit(previous, edit)) groups.get(previous.fileId)!.partial = true
      continue
    }
    seen.set(edit.id, edit)
    const group: FileGroup = groups.get(edit.fileId) ?? {
      id: edit.fileId, path: edit.filePath, edits: [], plus: 0, minus: 0, partial: false,
    }
    group.edits.push(edit)
    group.plus += edit.plus
    group.minus += edit.minus
    group.partial ||= edit.partial
    // Preserve chronological patches while ordering groups by most recent edit.
    groups.delete(group.id)
    groups.set(group.id, group)
  }
  return Array.from(groups.values()).reverse()
}

export function sameEdit(a: Edit, b: Edit) {
  return a.id === b.id && a.fileId === b.fileId && a.operation === b.operation &&
    a.diff === b.diff && a.partial === b.partial && a.workspace === b.workspace
}

export function reviewed(group: FileGroup, saved?: Edit[]) {
  return !group.partial && !!saved && saved.length === group.edits.length &&
    group.edits.every((item, index) => sameEdit(item, saved[index]))
}

export const safeName = (label: string) => label.replace(/[\p{Cc}\u202a-\u202e\u2066-\u2069]/gu, "�")
export function actorName(item: Edit, root: string) {
  return item.actor ? safeName(item.source === item.actor ? item.actor : item.source + " · " + item.actor) : root
}

export function searchFiles(groups: FileGroup[], query: string) {
  const term = query.trim().toLowerCase().replaceAll("\\", "/")
  return groups.flatMap((group) => {
    const path = !term || group.path.toLowerCase().includes(term)
    const match = path ? undefined : group.edits.findLast((edit) =>
      edit.source.toLowerCase().includes(term) || edit.actor?.toLowerCase().includes(term),
    )
    return path || match ? [{ group, match: match?.id }] : []
  })
}

export const fileSize = 5, editSize = 10
export function pageOf(index: number, size: number) {
  return Math.floor(Math.max(0, index) / size) * size
}
