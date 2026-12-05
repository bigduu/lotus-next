import { createSignal } from "solid-js"
import { isDefaultSupervisor } from "@/lib/supervisor"
import { getBackendStorageScope, getErrorMessage, isApiError } from "@services/api"
import { appStore } from "@shared/store/appStore/state"
import type { ChatItem } from "@shared/types/chatMessages"
import { createStoreSelector } from "../state/createStoreSelector"
import { createUiText } from "./uiText"

type DeletionTarget = { id: string; title: string; birth: string }
type DeletionFailure = { message: string; retryable: boolean }
type Selection = { scope: string; targets: readonly DeletionTarget[] }
type Confirmation = Selection & { batch: boolean; removed: number; failures: ReadonlyMap<string, DeletionFailure> }

const birth = (chat: ChatItem) => chat.createdAtExact ?? String(chat.createdAt)
const eligible = (chat: ChatItem) => chat.kind !== "child" && !chat.parentSessionId && !isDefaultSupervisor(chat)
const targetFor = (chat: ChatItem): DeletionTarget => ({ id: chat.id, title: chat.title, birth: birth(chat) })
const matchesTarget = (chats: readonly ChatItem[], target: DeletionTarget) => chats.some((chat) =>
  chat.id === target.id && eligible(chat) && birth(chat) === target.birth,
)

function canRetryDeletion(error: unknown): boolean {
  if (!isApiError(error)) return true
  if (error.status === 404) return false
  if (error.status !== 500 || !error.body) return true
  try {
    const receipt = JSON.parse(error.body) as {
      storage_deletion_failed?: boolean; browser_cleanup_pending_session_ids?: unknown
    } | null
    const pending = receipt?.browser_cleanup_pending_session_ids
    // Bamboo reports this receipt after removing the Session from storage.
    return receipt?.storage_deletion_failed === true || !Array.isArray(pending) || pending.length === 0
  } catch {
    return true
  }
}

export function createSessionDeletion() {
  const text = createUiText()
  const chats = createStoreSelector(appStore, (state) => state.chats)
  const [selection, setSelection] = createSignal<Selection | null>(null)
  const [confirmation, setConfirmation] = createSignal<Confirmation | null>(null)
  const [busy, setBusy] = createSignal(false)
  const retryTargets = (request: Confirmation, currentChats: readonly ChatItem[]) => (
    request.scope === getBackendStorageScope()
      ? request.targets.filter((target) => request.failures.get(target.id)?.retryable && matchesTarget(currentChats, target))
      : []
  )
  const canConfirm = () => {
    const request = confirmation()
    return Boolean(request && (!request.failures.size || retryTargets(request, chats()).length))
  }
  const retainRetrySelection = (request: Confirmation) => {
    const targets = retryTargets(request, appStore.getState().chats)
    setSelection(targets.length ? { scope: request.scope, targets } : null)
  }

  const startSelection = () => {
    if (!confirmation()) setSelection({ scope: getBackendStorageScope(), targets: [] })
  }
  const cancelSelection = () => {
    if (!confirmation()) setSelection(null)
  }
  const isSelected = (chat: ChatItem) => Boolean(selection()?.targets.some((target) =>
    target.id === chat.id && target.birth === birth(chat),
  ))
  const toggle = (chat: ChatItem) => {
    const current = selection()
    if (!current || confirmation() || current.scope !== getBackendStorageScope() || !eligible(chat)) return
    const targets = current.targets.filter((target) => target.id !== chat.id)
    setSelection({ ...current, targets: isSelected(chat) ? targets : [...targets, targetFor(chat)] })
  }
  const open = (current: Selection, batch: boolean) => {
    if (confirmation() || !current.targets.length) return false
    setConfirmation({ ...current, batch, removed: 0, failures: new Map() })
    return true
  }
  const openSingle = (chat: ChatItem) => {
    if (eligible(chat)) open({ scope: getBackendStorageScope(), targets: [targetFor(chat)] }, false)
  }
  const openBatch = () => {
    const current = selection()
    return Boolean(current && open(current, true))
  }
  const close = () => {
    if (busy()) return
    const request = confirmation()
    if (request?.batch && request.failures.size) retainRetrySelection(request)
    setConfirmation(null)
  }

  const confirm = async () => {
    const request = confirmation()
    if (!request || busy() || !canConfirm()) return
    setBusy(true)
    const failures = new Map<string, DeletionFailure>()
    try {
      for (const target of request.targets) {
        const previous = request.failures.get(target.id)
        if (previous && !previous.retryable) {
          failures.set(target.id, previous)
          continue
        }
        const store = appStore.getState()
        if (getBackendStorageScope() !== request.scope || !matchesTarget(store.chats, target)) {
          failures.set(target.id, { message: previous?.message ?? text("session_delete_selection_changed"), retryable: false })
          continue
        }
        try {
          await store.deleteSession(target.id)
        } catch (error) {
          failures.set(target.id, { message: getErrorMessage(error), retryable: canRetryDeletion(error) })
        }
      }
      const targets = request.targets.filter((target) => failures.has(target.id))
      const removed = request.removed + request.targets.length - targets.length
      const result = { ...request, targets, removed, failures }
      if (request.batch) retainRetrySelection(result)
      setConfirmation(targets.length ? result : null)
    } finally {
      setBusy(false)
    }
  }

  return {
    selection, confirmation, busy, canConfirm, startSelection, cancelSelection, isSelected, toggle,
    openSingle, openBatch, close, confirm,
  }
}

export type SessionDeletion = ReturnType<typeof createSessionDeletion>
