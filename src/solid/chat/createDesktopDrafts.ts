import { createEffect, createSignal, type Accessor } from "solid-js"
import { getBackendStorageScope } from "@services/api"
import { newChatRequestId } from "@services/chat/requestId"
import { checkFirstImageReceipt, type FirstImageRequest } from "@services/chat/firstImageReceipt"
import { draftLifetime, expireAttempt, readDesktopDrafts, removeDesktopDraft, writeDesktopDraft, type DesktopDraft } from "@services/storage/desktopDrafts"
import { discardComposerDraftForSession } from "@/lib/composer/recoverableDrafts"
import { appStore } from "@shared/store/appStore/state"
import type { InputState } from "@shared/store/appStore/slices/inputStateSlice"

type Input = Pick<InputState, "contentRevision" | "attachments" | "content">
type Entry = {
  row: DesktopDraft
  input?: Input
  state: "memory" | "saving" | "saved" | "failed" | "delete-failed"
}

const same = (a: Input | undefined, b: Input) =>
  a?.contentRevision === b.contentRevision && a.attachments === b.attachments

export function createDesktopDrafts(origin: Accessor<string | null>, forgetRequest: (id: string) => void) {
  const [owner, setOwner] = createSignal<string>()
  const [entries, setEntries] = createSignal(new Map<string, Entry>())
  const [unavailable, setUnavailable] = createSignal(false)
  const [checking, setChecking] = createSignal<string>()
  const [expiredDeliveries, setExpiredDeliveries] = createSignal(new Set<string>())
  const get = (scope: string) => entries().get(scope)
  const publish = (scope: string, entry?: Entry) => {
    const next = new Map(entries())
    if (entry) next.set(scope, entry)
    else next.delete(scope)
    setEntries(next)
  }
  const discard = async (scope: string, keepReceipt = false) => {
    const current = get(scope)
    if (!current) return
    const retained: Entry | undefined = keepReceipt && current.row.attempt ? { ...current, state: "memory" } : undefined
    publish(scope, retained)
    if (current.state === "memory") return
    const identity = owner()
    try { await removeDesktopDraft(scope) }
    catch {
      if (identity === owner() && get(scope) === retained) publish(scope, { ...current, state: "delete-failed" })
    }
  }
  const save = async (row: DesktopDraft, input: Input | undefined, memory = false) => {
    const { scope } = row
    if (!row.content && !row.attachments.length && !row.attempt) {
      await discard(scope)
      return true
    }
    const pending: Entry = { row, input, state: memory ? "memory" : "saving" }
    publish(scope, pending)
    if (memory) return true
    try {
      await writeDesktopDraft(row)
      if (get(scope) === pending) publish(scope, { ...pending, state: "saved" })
      return true
    } catch {
      if (get(scope) === pending) publish(scope, { ...pending, state: "failed" })
      return false
    }
  }

  createEffect(origin, admitted => {
    if (!admitted) return
    const backend = getBackendStorageScope()
    setUnavailable(false)
    let closed = false
    let release: (() => void) | undefined
    const close = () => {
      closed = true
      release?.()
      setOwner(undefined)
    }
    const expired = () => {
      const now = Date.now()
      for (const [scope, entry] of entries()) {
        const retained = expireAttempt(entry.row, now)
        if (entry.row.attempt && !retained?.attempt) {
          forgetRequest(entry.row.attempt.id)
          if (!retained && same(entry.input, appStore.getState().getInputState(entry.row.key))) {
            setExpiredDeliveries(current => new Set(current).add(scope))
          }
        }
        if (!retained || retained.updatedAt <= now - draftLifetime) void discard(scope)
        else if (retained !== entry.row) void save(retained, entry.input, entry.state === "memory")
      }
    }
    const acquire = async () => {
      await navigator.locks.request("lotus-next.desktop-drafts", { ifAvailable: true }, async lock => {
        if (!lock || closed) return
        const rows = await readDesktopDrafts().catch(() => {
          if (!closed) setUnavailable(true)
          return []
        })
        if (closed || origin() !== admitted || backend !== getBackendStorageScope()) return
        for (const row of rows) publish(row.scope, { row, state: "saved" })
        setOwner(backend)
        await new Promise<void>(resolve => { release = resolve })
      })
    }
    void acquire().catch(() => { if (!closed) setUnavailable(true) })
    const timer = setInterval(expired, 60_000)
    window.addEventListener("pagehide", close)
    return () => {
      window.removeEventListener("pagehide", close)
      clearInterval(timer)
      close()
      // pagehide also flushes the text-only store. Keep ownership until disposal.
      setEntries(new Map())
      setExpiredDeliveries(new Set<string>())
    }
  })

  const scopeFor = (source: string, birth?: string) => {
    const backend = owner()
    if (!backend || !origin() || backend !== getBackendStorageScope() || source && !birth) return
    return JSON.stringify(["local_bypass", backend, source, birth])
  }
  function edit(scope: string, key: string, input: Input) {
    const previous = get(scope)
    if (previous && !previous.input) return
    const admitted = origin()
    if (!previous && key && admitted) discardComposerDraftForSession(admitted, key)
    return save({
      scope, key, revision: newChatRequestId(), updatedAt: Date.now(),
      content: input.content, attachments: input.attachments, attempt: previous?.row.attempt,
    }, input, previous?.state === "memory")
  }
  const settle = async (scope: string, requestId: string, accepted: boolean) => {
    const entry = get(scope)
    if (!entry || entry.row.attempt?.id !== requestId) return
    const { row, input } = entry
    if (entry.state === "memory" || accepted && row.revision === row.attempt?.revision) {
      await discard(scope)
    } else {
      await save({ ...row, attempt: undefined }, input)
    }
  }

  return {
    scopeFor, get, unavailable, edit, checking,
    expired(scope: string) { return expiredDeliveries().has(scope) },
    startFresh(scope: string) {
      const next = new Set(expiredDeliveries())
      next.delete(scope)
      setExpiredDeliveries(next)
    },
    forget(scope: string) { return discard(scope, true) },
    detach(key: string) {
      for (const [scope, entry] of entries()) {
        if (entry.input && entry.row.key === key) publish(scope, { ...entry, input: undefined })
      }
    },
    owns(key: string) {
      return Array.from(entries().values()).some(entry => entry.row.key === key && entry.input)
    },
    saved(key: string, input: Input) {
      return Array.from(entries().values()).some(entry => entry.row.key === key && entry.state === "saved"
        && same(entry.input, input))
    },
    restore(scope: string, key: string) {
      const entry = get(scope)
      const store = appStore.getState()
      const target = store.getInputState(key)
      if (!entry || entry.input || target.content || target.attachments.length || target.referenceText
        || entry.row.updatedAt + draftLifetime <= Date.now() || entry.row.attempt?.revision === entry.row.revision) return false
      if (!store.setInputContentIfRevision(key, target.contentRevision, entry.row.content)) return false
      store.setAttachments(key, entry.row.attachments)
      publish(scope, { ...entry, input: store.getInputState(key), row: { ...entry.row, key } })
      return true
    },
    track(scope: string, key: string, input: Input) {
      const entry = get(scope)
      if (entry?.input && entry.state !== "delete-failed" && entry.row.key === key && !same(entry.input, input)) void edit(scope, key, input)
    },
    move(from: string, to: string, previous: Input) {
      for (const entry of entries().values()) {
        if (same(entry.input, previous) && entry.row.key === from) {
          const input = appStore.getState().getInputState(to)
          void save({ ...entry.row, key: to }, input, entry.state === "memory")
        }
      }
    },
    submission(scope: string, key: string, input: Input) {
      let requestId: string | undefined
      return {
        async prepare(request: FirstImageRequest) {
          const entry = get(scope)
          if (!owner() || expiredDeliveries().has(scope) || entry?.row.attempt || entry && !entry.input) return false
          const revision = entry && same(entry.input, input) ? entry.row.revision : newChatRequestId()
          const attempt = { ...request, revision, startedAt: Date.now() }
          requestId = request.id
          const ok = await save(entry ? { ...entry.row, attempt, updatedAt: attempt.startedAt } : {
            scope, key, revision, attempt, content: input.content, attachments: input.attachments, updatedAt: Date.now(),
          }, entry?.input ?? input, !entry)
          if (!ok) {
            const failed = get(scope)
            if (failed?.row.attempt === attempt) publish(scope, { ...failed, state: "failed", row: { ...failed.row, attempt: undefined } })
            requestId = undefined
          }
          return ok && get(scope)?.row.attempt?.id === request.id && owner() === getBackendStorageScope()
        },
        finish(result: "accepted" | "unknown" | "rejected") {
          if (result === "unknown") return
          if (requestId) void settle(scope, requestId, result === "accepted")
          else if (result === "accepted" && same(get(scope)?.input, input)) void discard(scope)
        },
      }
    },
    async check(scope: string) {
      const attempt = get(scope)?.row.attempt
      if (!attempt || checking() || owner() !== getBackendStorageScope() || !origin()
        || attempt.startedAt + draftLifetime <= Date.now()) return
      setChecking(scope)
      try {
        const receipt = await checkFirstImageReceipt(attempt)
        const entry = get(scope)
        if (!entry || entry.row.attempt !== attempt || !origin() || owner() !== getBackendStorageScope()) return
        if (receipt.status === "committed" && entry.input && entry.row.revision === attempt.revision) {
          const store = appStore.getState()
          const key = entry.row.key
          if (same(entry.input, store.getInputState(key))) {
            store.setInputContentIfRevision(key, entry.input.contentRevision, "")
            store.setAttachments(key, [])
          }
        }
        if (receipt.status !== "unknown") await settle(scope, attempt.id, receipt.status === "committed")
        return { receipt, id: attempt.id }
      } finally {
        setChecking(undefined)
      }
    },
  }
}
