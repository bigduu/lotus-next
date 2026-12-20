import { createSignal, type Accessor } from "solid-js"
import { getBackendStorageScope } from "@services/api"
import { AgentClient, type TaskItem, type TaskList } from "@services/chat/AgentService"
import { appStore } from "@shared/store/appStore/state"
import type { MarkdownText } from "../markdown/text"
import { createStoreSelector } from "../state/createStoreSelector"
import type { createChat } from "./createChat"
import { canRetryTask, eligibleTask, taskPayload, type TaskChange } from "./taskPlan"

type Target = { item: TaskItem; items: readonly TaskItem[]; version: number; birth: string; id: string; backend: string; visit: object }
type Result = "sent" | "stale" | "failed" | "unconfirmed"

export function matchesTask(target: Pick<Target, "id" | "version" | "item">, list: TaskList | null, retry: boolean) {
  if (list?.session_id !== target.id || list.version !== target.version || !Array.isArray(list.items) ||
      new Set(list.items.map(step => step.id)).size !== list.items.length) return false
  const item = list.items.find(step => step.id === target.item.id)
  const blockers = (step: TaskItem) => step.blockers?.map(b => [b.kind, b.summary, b.waiting_on]) ?? []
  const evidence = (step: TaskItem) => step.evidence?.map(e => [e.kind, e.summary]) ?? []
  return !!item && eligibleTask(item) && item.status === target.item.status &&
    item.description === target.item.description && item.active_form === target.item.active_form &&
    item.priority === target.item.priority && item.phase === target.item.phase &&
    item.parent_id === target.item.parent_id && JSON.stringify(item.depends_on) === JSON.stringify(target.item.depends_on) &&
    (!retry || (canRetryTask(item, list.items) &&
      JSON.stringify(blockers(item)) === JSON.stringify(blockers(target.item)) &&
      JSON.stringify(evidence(item)) === JSON.stringify(evidence(target.item))))
}

export function createTaskRequests(chat: ReturnType<typeof createChat>, session: Accessor<string | null>,
  visit: Accessor<object>, available: Accessor<boolean>, onSent?: () => void) {
  // Multiple historical cards can confirm before Solid commits its next render.
  let inFlight = false
  const [busy, setBusy] = createSignal(false)
  function committed(state: ReturnType<typeof appStore.getState>) {
    const id = session()
    const list = id && state.taskLists[id]
    if (!list || state.currentSessionId !== id || list.session_id !== id || list.version === undefined ||
        list.version !== state.taskListVersions[id] || !Number.isSafeInteger(list.version) || list.version < 0) return null
    return list.version
  }
  const version = createStoreSelector(appStore, committed)
  const ready = () => !!session() && chat.currentChat?.id === session() && chat.currentSessionId === session() &&
    !!chat.currentChat?.createdAtExact && available() && !chat.sending && !chat.submissionPending && !chat.sendFailure &&
    !chat.modelSelectionPending && !chat.executionCompatibility.blocked && !chat.pendingApproval &&
    !chat.pendingQuestion && !chat.questionSubmitting && !chat.questionLoading && !chat.questionUnavailable && !chat.questionCanRetry
  const capture = (item: TaskItem): Target | null => {
    const id = session()
    const birth = chat.currentChat?.createdAtExact
    const state = appStore.getState()
    const list = id && state.taskLists[id]
    const observed = committed(state)
    if (!id || !birth || !list || observed === null || !ready() || !eligibleTask(item) || !list.items.includes(item)) return null
    return { id, birth, version: observed, item, items: list.items, backend: getBackendStorageScope(), visit: visit() }
  }
  const current = (target: Target, retry: boolean) => {
    const state = appStore.getState()
    return ready() && session() === target.id && visit() === target.visit && chat.currentChat?.createdAtExact === target.birth &&
      committed(state) === target.version && getBackendStorageScope() === target.backend &&
      matchesTask(target, state.taskLists[target.id] ?? null, retry)
  }
  const submit = async (target: Target, change: TaskChange, text: MarkdownText, mounted: () => boolean): Promise<Result> => {
    const payload = taskPayload(target.item, target.version, change)
    if (!payload || inFlight || !current(target, change.kind === "retry") || !mounted()) return "stale"
    inFlight = true
    setBusy(true)
    try {
      const client = AgentClient.getInstance()
      const [{ session: live }, list, question] = await Promise.all([
        client.getSession(target.id), client.getTaskList(target.id), client.getPendingQuestion(target.id),
      ])
      if (!mounted() || !current(target, change.kind === "retry") || live.id !== target.id || live.created_at !== target.birth ||
          live.kind !== "root" || live.parent_session_id || live.chat_transport === "local-jsonl" ||
          live.is_running !== false || live.has_pending_question || question.has_pending_question ||
          (live.activity && live.activity !== "idle" && live.activity !== "terminal") ||
          live.execution_compatibility?.execution_allowed === false) return "stale"
      if (!matchesTask(target, list, change.kind === "retry")) {
        if (list?.session_id === target.id && list.version !== undefined && list.version > target.version)
          await appStore.getState().loadTaskList(target.id)
        return "stale"
      }
      const prompt = text(change.kind === "retry" ? "task_retry_instruction" : "task_edit_instruction")
      const result = await chat.send(prompt + "\n" + JSON.stringify(payload), {
        isOriginCurrent: () => appStore.getState().currentSessionId === target.id && session() === target.id && visit() === target.visit &&
          chat.currentChat?.createdAtExact === target.birth && target.backend === getBackendStorageScope(),
      })
      if (result.kind === "unconfirmed") return "unconfirmed"
      if (result.kind !== "accepted" || result.sessionId !== target.id) return "failed"
      if (visit() === target.visit && target.backend === getBackendStorageScope()) onSent?.()
      return "sent"
    } catch {
      return "failed"
    } finally {
      inFlight = false
      setBusy(false)
    }
  }
  return { capture, submit, enabled: () => !busy() && ready() && Number.isSafeInteger(version()) }
}

export type TaskRequests = ReturnType<typeof createTaskRequests>
export type TaskTarget = Target
