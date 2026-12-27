import { createEffect, createMemo, createSignal, type Accessor } from "solid-js"

import { renderProbe } from "@/lib/renderProbe"
import { mergeSubAgentView, type SubAgentCard } from "@services/chat/actorInlineStatus"
import { collectSubAgentOrigins, indexSubAgentOrigins, placeSubAgents } from "@services/chat/subAgentGroups"
import { selectChildren } from "@shared/store/appStore/selectors/executionSelectors"
import { appStore } from "@shared/store/appStore/state"
import type { ChatItem, Message } from "@shared/types/chatMessages"

import { createUiText } from "../../shell/uiText"
import { createStoreSelector } from "../../state/createStoreSelector"
import { createActorSnapshot } from "../../workbench/subagents/createActorSnapshot"
import type { RenderItem } from "../history/historyProjection"

const REFRESH_NOTICE_DELAY_MS = 750

type RecentHistoryBoundary = {
  at: string | null
  anchor?: { sessionId: string; birth: string | number; startIndex: number; firstId: string }
}

function subAgentToolGroups(items: readonly RenderItem[]) {
  return items.flatMap((item) => {
    if (item.kind !== "process") return []
    const messages = item.parts.flatMap((part) => part.kind === "tools" ? part.items : [])
    return messages.length ? [{ key: item.key, messages }] : []
  })
}

export function createInlineActorStatus(options: {
  session: Accessor<ChatItem | null | undefined>
  chats: Accessor<readonly ChatItem[]>
  active: Accessor<boolean>
  history: Accessor<readonly RenderItem[]>
  live: Accessor<readonly RenderItem[]>
  messages: Accessor<readonly Message[]>
}) {
  const text = createUiText()
  const parentId = createMemo(() => options.session()?.id ?? null)
  const rootId = createMemo(() => options.session()?.rootSessionId || parentId())
  const count = createMemo(() => options.session()?.subagentCount ?? null)
  const live = createStoreSelector(appStore, (store) => selectChildren(parentId())(store))
  const active = createMemo(() => {
    const id = parentId()
    return Boolean(options.active() && id && (count() || Object.keys(live()).length ||
      options.chats().some((chat) => chat.parentSessionId === id)))
  })
  // The transcript needs public topology only. Child content is authorized by
  // the Workbench when the user explicitly opens that conversation.
  const { state, refresh, motionReady } = createActorSnapshot(rootId, active, () => null, count)
  const lifecycleHint = createMemo(() => JSON.stringify(Object.entries(live())
    .map(([id, child]) => [id, child.status]).sort(([left], [right]) => (left ?? "").localeCompare(right ?? ""))))
  let previousHint: { parentId: string | null; value: string } | undefined
  createEffect(() => ({ parentId: parentId(), value: lifecycleHint() }), (hint) => {
    const previous = previousHint
    previousHint = hint
    if (active() && previous?.parentId === hint.parentId && previous.value !== hint.value) void refresh()
  })

  const visibleSnapshot = createMemo(() => {
    const snapshot = state().snapshot
    const root = rootId()
    return active() && snapshot?.root_actor_id === root && snapshot.subtree_actor_id === root ? snapshot : null
  })
  const view = createMemo<{ parentId: string | null; rootId: string | null; ids: string[]; agents: Record<string, SubAgentCard> }>((previous) => {
    const parent = parentId()
    const root = rootId()
    const sameOwner = previous?.parentId === parent && previous.rootId === root
    // A stream gap can leave the last authorized read usable. The snapshot
    // reader retains it through a retry and clears it if authority is lost.
    const agents = mergeSubAgentView(parent, options.chats(), live(), visibleSnapshot(),
      sameOwner ? previous.ids : [], sameOwner ? previous.agents : undefined)
    return sameOwner && previous.agents === agents ? previous : { parentId: parent, rootId: root, ids: Object.keys(agents), agents }
  })
  const historyOrigins = createMemo(() => indexSubAgentOrigins(subAgentToolGroups(options.history())))
  const origins = createMemo(() => collectSubAgentOrigins(subAgentToolGroups(options.live()), historyOrigins()))
  const recentBoundary = createMemo<RecentHistoryBoundary>((previous) => {
    const session = options.session()
    const window = session?.historyWindow
    const messages = options.messages()
    const firstAt = () => messages.find((message) => message.role !== "system")?.createdAt ?? null
    if (!session || !window || window.invalidated || !window.messageIds[0] || !messages.length) return { at: firstAt() }
    const birth = session.createdAtExact ?? session.createdAt
    // Older pages can reveal a creation call without making unmatched children recent.
    // Check the raw occurrence since one history message can render as several rows.
    if (previous?.anchor) {
      const anchor = previous.anchor
      if (anchor.sessionId === session.id && anchor.birth === birth
        && window.messageIds[anchor.startIndex - window.startIndex] === anchor.firstId) return previous
    }
    const at = firstAt()
    return at ? { at, anchor: { sessionId: session.id, birth, startIndex: window.startIndex, firstId: window.messageIds[0] } } : { at }
  })
  const firstMessageAt = createMemo(() => recentBoundary().at)
  const groups = createMemo(() => {
    renderProbe.count("subagent.place")
    return placeSubAgents(origins(), view().agents, firstMessageAt())
  })
  const deferredNotice = createMemo(() => {
    const { error, gapReason } = state()
    return visibleSnapshot() && (error || gapReason) ? rootId() : null
  })
  const [noticeReady, setNoticeReady] = createSignal(false)
  createEffect(deferredNotice, (root) => {
    setNoticeReady(false)
    if (!root) return
    const timer = setTimeout(() => setNoticeReady(true), REFRESH_NOTICE_DELAY_MS)
    return () => clearTimeout(timer)
  })
  const error = createMemo(() => {
    if (!active() || (deferredNotice() && !noticeReady())) return null
    return state().error || (state().gapReason
      ? text("agent_structure_cannot_be_confirmed_right_now_reload_st_2ba610a7") : null)
  })
  // The conversation overview covers the entire tree only in its root chat.
  const progressSnapshot = createMemo(() => parentId() === rootId() ? visibleSnapshot() : null)
  const hasChildren = createMemo(() => progressSnapshot()?.nodes.some(node => node.role === "child")
    ?? Boolean(parentId() === rootId() && count()))
  return { groups, error, refresh, motionReady, progressSnapshot, hasChildren, unconfirmed: () => Boolean(deferredNotice()) }
}
