import { appStore } from "@shared/store/appStore/state"
import { getSessionSection, reorderProjectSection, setSessionSection } from "@/lib/projectSidebarPreferences"
import type { SectionUpdate } from "@/lib/projectSidebarWrites"
import { commitSessionOrder, compareSidebarSessions, rankSessionAt, sessionOrderSnapshot } from "@/lib/sidebarSessionOrderState"
import {
  validSidebarDrop, type SidebarDragPickup, type SidebarDragState, type SidebarDropTarget,
} from "@/lib/workbench/sidebarDrag"

interface Options {
  state: () => SidebarDragState
  bucketSessionIds: (projectId: string, sectionId: string | null, movedId?: string) => string[]
  update: (projectId: string, transform: SectionUpdate) => Promise<boolean>
  onMovedSection?: (projectId: string, sectionId: string | null, index: number) => void
}

const NO_BUSY: ReadonlySet<string> = new Set()

export function createSidebarProjectDragMoves(options: Options) {
  const current = (): SidebarDragState => ({ ...options.state(), projects: appStore.getState().projects })

  async function moveSession(source: SidebarDragPickup, target: SidebarDropTarget, after = false): Promise<boolean> {
    const state = current()
    if (source.kind !== "session" || !validSidebarDrop(source, target, state)) return false
    const { projectId, sectionId, sessionId: targetId } = target
    const project = state.projects[projectId]!
    if (targetId && (targetId === source.id || !options.bucketSessionIds(projectId, sectionId).includes(targetId))) return false

    const differentSection = getSessionSection(state.preferences, projectId, source.id, project.section) !== sectionId
    if (!differentSection && !targetId) return false
    if (differentSection) {
      let applied = false
      const saved = await options.update(projectId, (previous) => {
        // The writer is allowed to hold its own busy flag. Check the fresh
        // server revision, membership, and destination again inside it.
        const fresh = { ...current(), preferences: previous, busy: NO_BUSY }
        if (!validSidebarDrop(source, target, fresh)) return previous
        const latestProject = fresh.projects[projectId]!
        const next = setSessionSection(previous, projectId, source.id, sectionId, latestProject.section)
        applied = next !== previous
        return next
      })
      if (!saved || !applied) return false
    }

    const destination = options.bucketSessionIds(projectId, sectionId, source.id)
    let ordered = destination
    if (targetId) {
      const latest = sessionOrderSnapshot()
      // A submission or creation may have landed during the section write.
      // Reapply the same comparator the sidebar uses, including creation time.
      const ids = new Set(destination)
      const rows = current().chats.filter(chat => ids.has(chat.id))
      const sortedIds = (order: typeof latest) =>
        rows.sort((a, b) => compareSidebarSessions(a, b, order)).map(chat => chat.id)
      const committed = commitSessionOrder(rankSessionAt(latest, sortedIds(latest), source.id, targetId, after))
      // The rendered group can still be in recency order until Solid flushes.
      if (differentSection) ordered = sortedIds(committed)
    }
    if (differentSection) options.onMovedSection?.(projectId, sectionId, ordered.indexOf(source.id))
    return true
  }

  function moveSection(source: SidebarDragPickup, target: SidebarDropTarget, after: boolean) {
    if (source.kind !== "section" || !validSidebarDrop(source, target, current())) return
    void options.update(source.projectId, (previous) => {
      const fresh = { ...current(), preferences: previous, busy: NO_BUSY }
      return validSidebarDrop(source, target, fresh)
        ? reorderProjectSection(previous, source.projectId, source.id, target.sectionId, after)
        : previous
    })
  }

  return { moveSession, moveSection }
}
