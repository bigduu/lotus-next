import { sendRequest } from "./Transport"
import { cleanup, effect, keymap, signal, type InputRef } from "nsh"
import type { Conversation } from "./conversation"

/** Restrict predictions to a focused, committed draft at the insertion point. */
export function createDraftCompletion(chat: Conversation) {
  const paused = signal(false),
    focused = signal(false),
    composing = signal(false)
  const cursor = signal(-1)
  const suffix = signal("")
  let input: InputRef | undefined
  const active = () =>
    !chat.localText?.() &&
    !chat.protectedDraft?.() &&
    !chat.firstDelivery?.() &&
    !chat.supervisor?.blocked() &&
    !chat.executionBlocked?.() &&
    !paused() &&
    chat.preferences.prefs().completion &&
    focused() &&
    !composing() &&
    !chat.busy() &&
    !chat.retention?.editingBlocked() &&
    !chat.running() &&
    !chat.connecting() &&
    !chat.panel() &&
    !chat.loading() &&
    !chat.info()?.waiting
  effect(() => {
    suffix.set("")
    if (!active()) return
    const draft = chat.draft(),
      trimmed = draft.trim(),
      base = chat.base(),
      session = chat.selected()
    if (
      !base ||
      cursor() !== draft.length ||
      trimmed.startsWith("/") ||
      Array.from(trimmed).length < 2 ||
      Array.from(draft).length > 1600
    )
      return
    const abort = new AbortController()
    let timeout: ReturnType<typeof setTimeout> | undefined
    const timer = setTimeout(async () => {
      if (abort.signal.aborted || !active()) return
      timeout = setTimeout(() => abort.abort(), 7500)
      try {
        const response = await sendRequest(base + "/api/v1/chat/draft-completion", {
          credentials: "omit",
          redirect: "error",
          signal: abort.signal,
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ draft, session_id: session || undefined }),
        })
        if (!response.ok) return
        const value = await response.json()
        if (
          !abort.signal.aborted &&
          typeof value?.suffix === "string" &&
          value.suffix.trim() &&
          draft === chat.draft() &&
          base === chat.base() &&
          session === chat.selected() &&
          active() &&
          cursor() === draft.length
        ) {
          suffix.set(value.suffix)
        }
      } catch {
        // A prediction is optional. Cancellation and offline Fast models must never interrupt typing.
      } finally {
        clearTimeout(timeout)
      }
    }, 700)
    cleanup(() => {
      clearTimeout(timer)
      clearTimeout(timeout)
      abort.abort()
    })
  })
  const accept = () => {
    const completion = suffix()
    if (!completion || !active() || cursor() !== chat.draft().length) return
    suffix.set("")
    input?.insertText(completion)
  }
  effect(() => {
    if (suffix() && active())
      cleanup(
        keymap.bind({ right: accept, tab: accept, escape: () => suffix.set("") }, { when: "always", forFocus: true }),
      )
  })
  return {
    reset() {
      input = undefined
      focused.set(false)
      composing.set(false)
      cursor.set(-1)
      suffix.set("")
    },
    paused,
    suffix,
    accept,
    focused,
    composing,
    ref: (node: InputRef) => {
      input = node
    },
    selection: ({ start, end }: { start: number; end: number }) => cursor.set(start === end ? end : -1),
  }
}
