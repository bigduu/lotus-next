import { getBackendStorageScope } from "@services/api"
import { agentClient } from "@services/chat/AgentService"
import { appStore, selectSessionById } from "@shared/store/appStore/state"
import { mergeSessionsList } from "@shared/store/appStore/slices/chatSessionSlice/refreshChats"

// A yielded session can outlive its originating stream. Both the account feed
// and the passive subscription may stay open without reporting the next run.
export function observeBackgroundWait(id: string, birth: string, stillSelected: () => boolean) {
  const backend = getBackendStorageScope()
  const lifetime = new AbortController()
  const selected = () => !lifetime.signal.aborted && !document.hidden && stillSelected()
    && getBackendStorageScope() === backend && appStore.getState().agentAvailability !== false
  const sessionById = selectSessionById(id)
  const initial = sessionById(appStore.getState())
  // A list refresh can advance the summary while retaining an older command
  // card. Advance this cursor only after the transcript has caught up.
  let historyCount = initial?.config.syncCursor?.messageCount ?? initial?.messageCount ?? 0
  let historyActivity = initial?.lastActivityAt
  let delay = 5_000
  let timer: ReturnType<typeof setTimeout>
  const check = async () => {
    try {
      if (!selected()) return
      const state = appStore.getState()
      const before = sessionById(state)
      const binding = state.managedHistoryBindings[id]
      if (!before || before.createdAtExact !== birth || binding?.status === "stale") return
      // Every authoritative summary replaces backend, even for two successive
      // waits. Do not publish an older observation over a newer feed snapshot.
      const current = () => selected()
        && appStore.getState().pendingSessionActivityRefresh === state.pendingSessionActivityRefresh
        && appStore.getState().executionBySession[id]?.backend === state.executionBySession[id]?.backend
        && appStore.getState().managedHistoryBindings[id] === binding
      const unchanged = () => current() && sessionById(appStore.getState()) === before
      const { session } = await agentClient.getSession(id)
      if (!unchanged() || session.id !== id || session.created_at !== birth) return
      // History hydration can bump updatedAt locally. Compare the server's
      // activity clock and only read history again when the session advances.
      if (session.activity === before.activity && session.is_running === before.isRunning
          && session.last_run_status === before.lastRunStatus && session.message_count <= historyCount
          && session.last_activity_at === historyActivity) return
      // Keep recovery armed if history cannot be confirmed. A successful
      // monotonic read replaces the chat object but leaves the summary intact.
      await state.loadChatHistory(id, {
        mode: "monotonic", throwOnError: true, canApply: unchanged, signal: lifetime.signal,
      })
      if (current() && sessionById(appStore.getState())?.createdAtExact === birth) {
        historyCount = session.message_count
        historyActivity = session.last_activity_at
        appStore.setState((latest) => mergeSessionsList(latest, [session], { kind: "upsert" }))
      }
    } catch { /* A later observation or the feed can still recover this wait. */ }
    finally {
      if (!lifetime.signal.aborted) {
        delay = Math.min(30_000, delay * 2)
        timer = setTimeout(check, delay)
      }
    }
  }
  timer = setTimeout(check, delay)
  return () => {
    lifetime.abort()
    clearTimeout(timer)
  }
}
