import { createSignal } from "solid-js"
import { isDefaultSupervisor } from "@/lib/supervisor"
import { getBackendStorageScope, getErrorMessage } from "@services/api"
import { appStore } from "@shared/store/appStore/state"
import type { ChatItem } from "@shared/types/chatMessages"
import { createUiText } from "./uiText"

type DeletionTarget = { id: string; title: string; birth: string }
type Selection = { scope: string; targets: readonly DeletionTarget[] }
type Confirmation = Selection & { batch: boolean; removed: number; failures: ReadonlyMap<string, string> }

const birth = (chat: ChatItem) => chat.createdAtExact ?? String(chat.createdAt)
const eligible = (chat: ChatItem) => chat.kind !== "child" && !chat.parentSessionId && !isDefaultSupervisor(chat)
const targetFor = (chat: ChatItem): DeletionTarget => ({ id: chat.id, title: chat.title, birth: birth(chat) })

export function createSessionDeletion() {
  const text = createUiText()
  const [selection, setSelection] = createSignal<Selection | null>(null)
  const [confirmation, setConfirmation] = createSignal<Confirmation | null>(null)
  const [busy, setBusy] = createSignal(false)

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
    if (!busy()) setConfirmation(null)
  }

  const confirm = async () => {
    const request = confirmation()
    if (!request || busy()) return
    setBusy(true)
    const failures = new Map<string, string>()
    try {
      for (const target of request.targets) {
        const store = appStore.getState()
        const latest = store.chats.find((chat) => chat.id === target.id)
        if (getBackendStorageScope() !== request.scope || (latest && (!eligible(latest) || birth(latest) !== target.birth))) {
          failures.set(target.id, text("session_delete_selection_changed"))
          continue
        }
        try {
          await store.deleteSession(target.id)
        } catch (error) {
          failures.set(target.id, getErrorMessage(error))
        }
      }
      const targets = request.targets.filter((target) => failures.has(target.id))
      if (request.batch) setSelection(targets.length ? { scope: request.scope, targets } : null)
      const removed = request.removed + request.targets.length - targets.length
      setConfirmation(targets.length ? { ...request, targets, removed, failures } : null)
    } finally {
      setBusy(false)
    }
  }

  return {
    selection, confirmation, busy, startSelection, cancelSelection, isSelected, toggle,
    openSingle, openBatch, close, confirm,
  }
}

export type SessionDeletion = ReturnType<typeof createSessionDeletion>
