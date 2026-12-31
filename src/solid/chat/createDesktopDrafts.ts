import { createEffect, createSignal, type Accessor } from "solid-js"
import { getBackendStorageScope } from "@services/api"
import { newChatRequestId } from "@services/chat/requestId"
import { checkFirstImageReceipt, type FirstImageRequest } from "@services/chat/firstImageReceipt"
import { draftLifetime, expireAttempt, readDesktopDrafts, removeDesktopDraft, writeDesktopDraft, type DesktopDraft } from "@services/storage/desktopDrafts"
import { discardComposerDraftForSession } from "@/lib/composer/recoverableDrafts"
import { appStore } from "@shared/store/appStore/state"
import type { InputState } from "@shared/store/appStore/slices/inputStateSlice"
import { createStoreSelector } from "../state/createStoreSelector"

type Input = Pick<InputState, "contentRevision" | "attachments" | "content">
// Reference identity distinguishes two requests with the same text. Never
// serialize this object or keep attachments in it.
type Delivery = { readonly text: string; readonly quick?: boolean }
type Review = "expired" | "retained" | { key: string; delivery: Delivery }
type Entry = {
  row: DesktopDraft
  input?: Input
  // Only a copy actually bound to this Quick editor can be reclaimed on Undo.
  // Never infer ownership from a saved row loaded from another window.
  quickSource?: true
  // In-memory ownership follows edits to this retained copy. Deletion,
  // replacement or another submission severs an earlier receipt's authority.
  delivery?: Delivery
  state: "memory" | "saving" | "saved" | "failed" | "delete-failed"
}

const same = (a: Input | undefined, b: Input) =>
  a?.contentRevision === b.contentRevision && a.attachments === b.attachments

const sameQuickContent = (row: DesktopDraft, input: Input) =>
  row.content === input.content && row.attachments.length === input.attachments.length &&
  row.attachments.every((image, i) => image.base64 === input.attachments[i]?.base64)

export function createDesktopDrafts(origin: Accessor<string | null>, forgetRequest: (id: string) => void) {
  const [owner, setOwner] = createSignal<string>()
  const [entries, setEntries] = createSignal(new Map<string, Entry>())
  const [unavailable, setUnavailable] = createSignal(false)
  const [checking, setChecking] = createSignal<string>()
  // Expired first-image receipts and restored ordinary deliveries need an
  // explicit new-draft decision before the editor may submit again.
  const [reviewRequired, setReviewRequired] = createSignal(new Map<string, Review>())
  const [reviewed, setReviewed] = createSignal(new WeakSet<object>(), { equals: false })
  const inputs = createStoreSelector(appStore, state => state.inputStates)
  const requireReview = (scope: string, review: Review = "retained") =>
    setReviewRequired(current => new Map(current).set(scope, review))
  // A local deletion removes the persistent copy, not its delivery status.
  // Quick and the editor share this input. Keep only its last unresolved
  // text in this owner, so Undo or refilling it cannot release a new request.
  function needsReview(scope: string) {
    const review = reviewRequired().get(scope)
    if (typeof review !== "object") return !!review
    const text = inputs()[review.key]?.content.trim()
    return !text || text === review.delivery.text
  }
  function releaseReview(scope: string) {
    if (!reviewRequired().has(scope)) return
    const next = new Map(reviewRequired())
    next.delete(scope)
    setReviewRequired(next)
  }
  const get = (scope: string) => entries().get(scope)
  function keepReview(scope: string) {
    const entry = get(scope)
    if (entry?.input && entry.row.unconfirmed)
      requireReview(scope, { key: entry.row.key, delivery: entry.delivery ?? { text: entry.row.content.trim() } })
  }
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
  const save = async (row: DesktopDraft, input: Input | undefined, memory = false, delivery?: Delivery) => {
    const { scope } = row
    if (!row.content && !row.attachments.length && !row.attempt) {
      keepReview(scope)
      await discard(scope)
      return true
    }
    const pending: Entry = { row, input, delivery, state: memory ? "memory" : "saving" }
    // Rolling back an interrupted preflight can leave the Quick editor on
    // different content. Keep its original binding only for this same row.
    const previous = get(scope)
    if (!input && previous?.quickSource && previous.row.revision === row.revision) pending.quickSource = true
    publish(scope, pending)
    if (memory) return true
    try {
      await writeDesktopDraft(row)
      const entry = get(scope)
      if (entry?.row === row) publish(scope, { ...entry, state: "saved" })
      return true
    } catch {
      const entry = get(scope)
      if (entry?.row === row) publish(scope, { ...entry, state: "failed" })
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
            requireReview(scope, "expired")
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
      setReviewRequired(new Map())
      setReviewed(new WeakSet())
    }
  })

  const scopeFor = (source: string, birth?: string) => {
    const backend = owner()
    if (!backend || !origin() || backend !== getBackendStorageScope() || source && !birth) return
    return JSON.stringify(["local_bypass", backend, source, birth])
  }
  function edit(scope: string, key: string, input: Input, unconfirmed = false) {
    const previous = get(scope)
    if (previous && !previous.input) return
    const admitted = origin()
    if (!previous && key && admitted) discardComposerDraftForSession(admitted, key)
    // A first-image attempt has its own receipt protocol and cannot reuse
    // the pending text request. Review that request before converting it.
    const pending = unconfirmed || previous?.row.unconfirmed
    const delivery = previous?.delivery ?? (pending ? { text: input.content.trim() } : undefined)
    if (pending && !key && input.attachments.length && !previous?.row.attempt) requireReview(scope)
    return save({
      scope, key, revision: newChatRequestId(), updatedAt: Date.now(),
      content: input.content, attachments: input.attachments, attempt: previous?.row.attempt,
      unconfirmed: !previous?.row.attempt && (pending || needsReview(scope)) ? true : undefined,
    }, input, previous?.state === "memory", delivery)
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
    scopeFor, get, unavailable, edit, checking, needsReview,
    expired(scope: string) { return reviewRequired().get(scope) === "expired" },
    reviewed(failure: object) { return reviewed().has(failure) },
    acknowledge(failure: object) { setReviewed(current => current.add(failure)) },
    revisit(scope: string) {
      const entry = get(scope)
      if (entry?.input && entry.row.unconfirmed) requireReview(scope)
    },
    async startFresh(scope: string) {
      if (!needsReview(scope) || !origin() || owner() !== getBackendStorageScope()) return false
      const entry = get(scope)
      if (entry?.state === "saving" || entry?.state === "delete-failed") return false
      if (entry?.input && entry.row.unconfirmed) {
        const fresh = { ...entry.row, unconfirmed: undefined, revision: newChatRequestId() }
        const ok = await save(fresh, entry.input)
        if (get(scope)?.row !== fresh || !origin() || owner() !== getBackendStorageScope()) return false
        if (!ok) {
          publish(scope, { ...entry, state: "failed" })
          return false
        }
      }
      releaseReview(scope)
      return true
    },
    forget(scope: string) {
      keepReview(scope)
      return discard(scope, true)
    },
    blocksQuick() {
      const scope = scopeFor("")
      if (!scope) return false
      const entry = get(scope)
      // A Quick task can retry its own key in this window. A restored copy
      // has no in-memory delivery owner and always needs review first.
      return needsReview(scope) || !!(entry?.input &&
        (entry.row.attempt || entry.row.unconfirmed && !entry.delivery?.quick))
    },
    // Quick can submit the exact saved New Session revision, including its
    // images. Editing it as a separate task leaves that saved copy alone.
    separateQuick(input: Input) {
      const scope = scopeFor("")
      if (!scope) return
      const entry = get(scope)
      if (!entry?.input || entry.row.key || same(entry.input, input)) return
      keepReview(scope)
      publish(scope, { ...entry, input: undefined, quickSource: true })
    },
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
      // A manually saved import must stay protected when restored, too.
      if (!store.fillEmptyDraft(key, target, entry.row)) return false
      const delivery = entry.row.unconfirmed ? { text: entry.row.content.trim() } : undefined
      if (delivery) requireReview(scope)
      publish(scope, { ...entry, delivery, quickSource: undefined, input: store.getInputState(key), row: { ...entry.row, key } })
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
          void save({ ...entry.row, key: to }, input, entry.state === "memory", entry.delivery)
        }
      }
    },
    submission(scope: string, key: string, input: Input, recalled: boolean, quick = false) {
      let requestId: string | undefined
      const original = get(scope)
      const previousReview = reviewRequired().get(scope)
      const delivery = { text: input.content.trim(), quick }
      let marked: DesktopDraft | undefined
      const matches = (entry?: Entry) => entry?.row.key === key && same(entry.input, input)
      const returned = quick && original?.quickSource && !original.row.key && sameQuickContent(original.row, input)
      const retained = !recalled && original?.row.content === input.content && (matches(original) || returned)
      if (quick && (key || !retained)) return
      const current = () => {
        const entry = get(scope)
        return matches(entry) && entry?.row === marked && owner() === getBackendStorageScope() && !!origin()
      }
      async function mark() {
        if (!original || !owner() || owner() !== getBackendStorageScope() || !origin() || original.row.attempt ||
          needsReview(scope) || original.state === "delete-failed") return false
        marked = { ...original.row, unconfirmed: true }
        const ok = await save(marked, input, false, delivery)
        if (!ok && current()) {
          if (!original.row.unconfirmed && reviewRequired().get(scope) === "retained") releaseReview(scope)
          publish(scope, { ...original, state: "failed" })
        }
        return ok && current()
      }
      return {
        // Mark only the exact copy the user chose to keep, before dispatch.
        // Unrelated or unsaved inputs must not create records.
        markSaved: () => retained && original.state !== "memory" ? mark() : undefined,
        ownsFailure: () => !recalled && (!marked || get(scope)?.delivery === delivery),
        async prepare(request: FirstImageRequest) {
          const entry = get(scope)
          if (!owner() || needsReview(scope) || entry?.row.attempt || entry && !entry.input) return false
          if (entry?.row.unconfirmed) {
            requireReview(scope)
            return false
          }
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
          const entry = get(scope)
          if (recalled) {
            // Recall borrows the editor's revision but displaces its retry.
            // Keep the hidden original when the history message is cleared.
            if (!original || !entry?.input || entry.row.key !== key ||
              entry.row !== original.row && (!original.delivery || entry.delivery !== original.delivery)) return
            if (result === "accepted" && matches(entry)) publish(scope, { ...entry, input: undefined })
            else if (entry.row.unconfirmed) requireReview(scope)
            return
          }
          if (result === "unknown") return
          const review = reviewRequired().get(scope)
          if (typeof review === "object") {
            if (result === "accepted" && review === previousReview) releaseReview(scope)
            else if (review.delivery === delivery) {
              if (original?.row.unconfirmed && original.delivery) requireReview(scope, { key, delivery: original.delivery })
              else releaseReview(scope)
            }
          }
          if (requestId) void settle(scope, requestId, result === "accepted")
          else if (marked) {
            if (!original || !entry || entry.delivery !== delivery || owner() !== getBackendStorageScope() || !origin()) return
            // Editing a Quick photo may detach the exact row during the preflight
            // write or while waiting for the server. Settle that row only.
            const detached = quick && entry.quickSource && entry.row === marked
            if (!entry.input && !detached) return
            if (result === "accepted" && (current() || detached)) {
              releaseReview(scope)
              void discard(scope)
            } else if (!original.row.unconfirmed) {
              if (reviewRequired().get(scope) === "retained") releaseReview(scope)
              void save({ ...entry.row, unconfirmed: undefined }, entry.input)
            } else {
              publish(scope, { ...entry, delivery: original.delivery })
              requireReview(scope)
            }
          } else if (result === "accepted" && original && entry?.row === original.row &&
            matches(entry) && entry.row.content === input.content) void discard(scope)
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
