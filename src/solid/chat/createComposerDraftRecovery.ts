import { createEffect, createMemo, createSignal, onSettled, untrack, type Accessor } from "solid-js"
import { appStore } from "@shared/store/appStore/state"
import { discardComposerDraftForSession, readComposerDraft, saveComposerDraft } from "@/lib/composer/recoverableDrafts"

const writeDelayMs = 300

export type ComposerDraftMode = "ordinary" | "unresolved" | "work"

// A confirmed replacement of the same session must discard its editor
// history and side panel. An initial or temporarily missing read must not
// interrupt typing or move focus.
export function createDraftLifetime(session: Accessor<string | null>, birthToken: Accessor<string | undefined>) {
  const observed = createMemo<{ id: string | null; birth?: string; version: number }>(previous => {
    const id = session()
    const birth = birthToken()
    if (!previous || previous.id !== id) return { id, birth, version: 0 }
    if (!birth || birth === previous.birth) return previous
    return { id, birth, version: previous.version + Number(!!previous.birth) }
  })
  return () => observed().version
}

// Each editor and the shell outbox own independent lifetimes. Share one
// browser prompt and keep all draft keys, text and attachments out of it.
const unloadOwners = new Set<symbol>()
function confirmUnload(event: BeforeUnloadEvent) {
  event.preventDefault()
  event.returnValue = true
}

export function createDraftUnloadGuard() {
  const owner = Symbol()
  let disposed = false
  const protect = (active: boolean) => {
    if (disposed || unloadOwners.has(owner) === active) return
    if (active) {
      if (!unloadOwners.size) window.addEventListener("beforeunload", confirmUnload)
      unloadOwners.add(owner)
    } else {
      unloadOwners.delete(owner)
      if (!unloadOwners.size) window.removeEventListener("beforeunload", confirmUnload)
    }
  }
  onSettled(() => () => { protect(false); disposed = true })
  return protect
}

// New and local chats have no Actor birth token. Keep the text in memory
// and protect each dirty input until it is cleared, even after switching away.
export function protectTransientDrafts(
  active: Accessor<string | null>,
  unsaved: (key: string) => boolean,
) {
  const guarded = new Set<string>()
  const protect = createDraftUnloadGuard()
  // A late acknowledgement can clear a background draft. Observe only
  // protected inputs, without scanning the session list on each keystroke.
  createEffect(() => ({
    key: active(),
    cleared: Array.from(guarded).filter(id => !unsaved(id)),
  }), ({ key, cleared }) => {
    for (const id of cleared) guarded.delete(id)
    if (key !== null) guarded.add(key)
    protect(guarded.size > 0)
  })
}

export function createComposerDraftRecovery(
  origin: Accessor<string | null | undefined>,
  session: Accessor<string | null>,
  birthToken: Accessor<string | undefined>,
  mode: Accessor<ComposerDraftMode>,
  originalDraftText?: (sessionId: string, revision: number) => string | undefined,
  desktopOwns?: (sessionId: string) => boolean,
) {
  const admittedOrigin = createMemo(origin)
  const [lifetime, setLifetime] = createSignal(0)
  const context = createMemo(() => {
    const local = admittedOrigin()
    const id = session()
    const birth = birthToken()
    return id ? { origin: local, sessionId: id, birthToken: birth, mode: mode() } : null
  }, { equals: (a, b) => a?.origin === b?.origin && a?.sessionId === b?.sessionId
    && a?.birthToken === b?.birthToken && a?.mode === b?.mode })
  let record: { suppress: (revision: number) => void; retrySave: (revision: number) => void } | undefined
  const lastInput = new Map<string, { birthToken: string; revision: number }>()
  const submitted = new Map<string, number>()
  // Clearing a Work reference can leave its text in the editor.
  const workDrafts = new Set<string>()
  let mounted = true
  onSettled(() => () => { mounted = false })
  createEffect(admittedOrigin, () => { submitted.clear() })

  createEffect(context, (current) => {
    if (!current) return
    const id = current.sessionId
    // A reused id must not inherit text, attachments or an undo stack
    // from a previous actor, even when local recovery is unavailable.
    const last = lastInput.get(id)
    const recycled = !!(last && current.birthToken && last.birthToken !== current.birthToken)
    if (recycled) {
      appStore.getState().clearInputState(id)
      submitted.delete(id)
      workDrafts.delete(id)
      setLifetime(value => value + 1)
    }
    if (current.birthToken) lastInput.set(id, {
      birthToken: current.birthToken, revision: appStore.getState().inputStates[id]?.contentRevision ?? 0,
    })
    if (!current.origin) return
    if (current.mode === "work") {
      workDrafts.add(id)
      submitted.delete(id)
      discardComposerDraftForSession(current.origin, id)
      return
    }
    if (current.mode !== "ordinary" || !current.birthToken) return
    const scope = { origin: current.origin, sessionId: id, birthToken: current.birthToken }
    const canSave = () => untrack(() => admittedOrigin() === scope.origin && !workDrafts.has(id)
      && (session() !== id || (mode() === "ordinary" && birthToken() === scope.birthToken)))
    const input = appStore.getState().getInputState(id)
    const prior = !recycled && !workDrafts.has(id) && input.contentRevision === 0 ? readComposerDraft(scope) : undefined
    if (prior !== undefined) appStore.getState().setInputContentIfRevision(id, 0, prior)
    lastInput.set(id, { birthToken: scope.birthToken, revision: appStore.getState().getInputState(id).contentRevision })

    let timer: ReturnType<typeof setTimeout> | undefined
    let pending = !recycled && !workDrafts.has(id) && input.contentRevision !== 0
    const recoverableText = (draft: { contentRevision: number; content: string; protectedDraft?: boolean }) =>
      draft.protectedDraft ? "" : originalDraftText?.(id, draft.contentRevision) ?? draft.content
    const cancel = () => {
      clearTimeout(timer)
      timer = undefined
    }
    const flush = () => {
      cancel()
      if (!pending || !canSave()) return
      pending = false
      const state = appStore.getState().inputStates[id]
      saveComposerDraft(scope, !desktopOwns?.(id) && state && state.contentRevision !== submitted.get(id) ? recoverableText(state) : "")
    }
    const schedule = (delay = writeDelayMs) => {
      pending = true
      if (timer === undefined) timer = setTimeout(flush, delay)
    }
    const unsubscribe = appStore.subscribe((state) => state.inputStates[id]?.contentRevision, (revision) => {
      lastInput.set(id, { birthToken: scope.birthToken, revision: revision ?? 0 })
      if (revision !== submitted.get(id)) submitted.delete(id)
      if (!revision || !appStore.getState().inputStates[id]?.content) {
        pending = true
        if (revision && originalDraftText) {
          // The editor records the recall's new revision after the store write.
          cancel()
          schedule(0)
        } else flush()
      } else schedule()
    })
    if (pending) schedule()
    window.addEventListener("pagehide", flush)
    const active = {
      suppress(revision: number) {
        if (!canSave() || appStore.getState().inputStates[id]?.contentRevision !== revision) return
        submitted.set(id, revision)
        pending = true
        flush()
      },
      retrySave(revision: number) {
        if (revision !== submitted.get(id)) return
        submitted.delete(id)
        if (!mounted || !canSave()) return
        if (active === record) schedule()
        else {
          const state = appStore.getState().inputStates[id]
          const last = lastInput.get(id)
          if (state?.contentRevision === revision && last?.revision === revision && last.birthToken === scope.birthToken) {
            saveComposerDraft(scope, desktopOwns?.(id) ? "" : recoverableText(state))
          }
        }
      },
    }
    record = active
    return () => {
      unsubscribe()
      window.removeEventListener("pagehide", flush)
      // A known authorization change wins over old pending writes.
      if (untrack(admittedOrigin) === current.origin) flush()
      else {
        cancel()
        const latest = appStore.getState().inputStates[id]
        if (latest?.content) appStore.getState().setInputContentIfRevision(id, latest.contentRevision, "")
      }
      if (record === active) record = undefined
    }
  })

  return {
    lifetime,
    noteEditorInput(id: string, content: string) {
      if (workDrafts.has(id) && session() === id && mode() === "ordinary" && birthToken()
        && content !== appStore.getState().inputStates[id]?.content) workDrafts.delete(id)
    },
    captureSubmission() {
      const source = record
      return (revision: number) => {
        source?.suppress(revision)
        return (rejected: boolean) => {
          if (rejected) source?.retrySave(revision)
        }
      }
    },
  }
}
