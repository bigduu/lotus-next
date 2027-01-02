import { cleanup, computed, effect, signal } from "nsh"
import { blank, enabledCount, parsePresets, type Presets } from "../../src/services/masking/presets"
import { createPreviewRequest, readPresetPreview, readPreview, receipt, type Preview } from "../../src/services/masking/preview"
import type { MaskRule } from "../../src/services/masking/rules"
import { MaskFailure, maskingHost, sameDraft, unknownObservation, type MaskDraft, type MaskSnapshot } from "./MaskingHost"
import { sampleTooLong } from "./MaskingLabels"
import { text } from "./preferences"

type Notice = "mask_load_failed" | "mask_failed" | "mask_conflict" | "mask_invalid" | "mask_unavailable"
type Editor = MaskRule & { index: number }
export type MaskProps = {
  base: string
  advanced: boolean
  onAdvanced: () => void
  onWriting?: (writing: boolean) => void
  onDirty?: (dirty: boolean) => void
}
export type MaskController = ReturnType<typeof createMaskController>

export function createMaskController(props: MaskProps) {
  const base = props.base
  let alive = true
  const visible = () => alive && props.base === base
  let host = maskingHost(base, visible)
  const request = createPreviewRequest(() => props.base)
  const saved = signal<MaskSnapshot | null>(null)
  const draft = signal<MaskDraft>({ rules: [], presets: blank() })
  const observed = signal(unknownObservation()), restoration = signal(false)
  const editor = signal<Editor | undefined>(undefined)
  const review = signal<"publish" | "discard" | null>(null)
  const working = signal<"load" | "refresh" | "save" | null>(null)
  const busy = () => !!working()
  const notice = signal<Notice | null>(null)
  const committed = signal(false)
  const needsReload = () => notice() === "mask_conflict" || notice() === "mask_failed"
  const changed = computed(() => !!saved() && !sameDraft(saved()!, draft()))
  const valid = computed(() => {
    try { parsePresets(draft().presets); return true } catch { return false }
  })
  const sample = signal(""), media = signal(false)
  const answer = signal<Preview | "checking" | "failed" | null>(null)
  const result = () => {
    const value = answer()
    return value && typeof value === "object" ? value : null
  }
  const tooLong = computed(() => sampleTooLong(sample()))
  const enabled = () => saved()?.rules.filter(r => r.enabled).length ?? 0
  const presets = () => draft().presets
  const policy = () => saved()?.policy
  const canCheck = () => props.advanced && !!saved() && !busy() && !needsReload() && !editor() && valid()
  const canPreview = () => canCheck() && !!sample() && !tooLong() && answer() !== "checking"
  const canPublish = () => canCheck() && changed()
  const dirty = () => {
    const field = editor()
    if (changed() || field?.pattern) return true
    if (!field) return false
    const old = draft().rules[field.index]
    return field.enabled !== (old?.enabled ?? true) || field.match_type !== (old?.match_type ?? "exact")
  }
  effect(() => props.onDirty?.(dirty()))
  cleanup(() => {
    alive = false
    request.reset()
    if (working() === "save") props.onWriting?.(false)
    props.onDirty?.(false)
  })

  function invalidate() {
    request.reset()
    answer.set(null)
  }
  function reset() {
    invalidate()
    sample.set("")
    media.set(false)
    saved.set(null)
    draft.set({ rules: [], presets: blank() })
    editor.set(undefined)
    observed.set(unknownObservation())
    restoration.set(false)
    committed.set(false)
    review.set(null)
    notice.set(null)
  }
  function denied(error?: unknown) {
    if (host.current() && !(error instanceof MaskFailure && error.reason === "denied")) return false
    reset()
    notice.set("mask_load_failed")
    return true
  }
  function accept(data: Awaited<ReturnType<typeof host.load>>) {
    saved.set(data.stored)
    draft.set({ rules: data.stored.rules, presets: data.stored.presets })
    observed.set(data.observed)
    if (data.observed.activity) restoration.set(true)
  }
  async function reload() {
    if (busy() || !visible()) return
    if (dirty() && review() !== "discard") return review.set("discard")
    working.set("load")
    reset()
    host = maskingHost(base, visible)
    try {
      const data = await host.load()
      if (visible() && !denied()) accept(data)
    } catch {
      if (visible()) notice.set("mask_load_failed")
    } finally {
      if (visible()) working.set(null)
    }
  }
  async function refresh() {
    if (busy() || !saved() || !visible()) return
    working.set("refresh")
    invalidate()
    observed.set(unknownObservation())
    try {
      const data = await host.observe(saved()!)
      if (visible() && !denied()) {
        observed.set(data)
        if (data.activity) restoration.set(true)
        if (notice() === "mask_unavailable") notice.set(null)
      }
    } catch (error) {
      if (visible() && !denied(error) && !needsReload()) notice.set("mask_unavailable")
    } finally {
      if (visible()) working.set(null)
    }
  }
  function setSample(value: string) {
    invalidate()
    sample.set(value)
  }
  function setMedia(value: boolean) {
    invalidate()
    media.set(value)
  }
  function preview() {
    if (!canPreview() || denied()) return
    const value = sample(), hasMedia = media(), stored = policy()
    const { rules, presets } = draft()
    answer.set("checking")
    void request.run(
      signal => host.preview(stored
        ? { version: 2, text: value, entries: rules, presets_v2: presets, has_media: hasMedia }
        : { text: value, entries: rules }, signal).catch(error => error),
      response => {
        if (!visible() || denied(response)) return
        const parsed = stored ? readPresetPreview(response, rules, value, presets, hasMedia) : readPreview(response, rules, value)
        const revision = parsed?.runtime.published_revision
        const runtime = parsed && (!stored || revision === stored.revision) ? parsed.runtime : receipt(null)
        observed.update(previous => ({ ...previous, runtime }))
        if (parsed && ((!changed() && !parsed.matches) || (stored && revision != null && revision !== stored.revision))) {
          notice.set("mask_conflict")
          invalidate()
        } else answer.set(parsed ?? "failed")
      },
    )
  }
  function edit(next: MaskDraft) {
    if (!props.advanced || !saved() || busy() || review() || denied()) return
    invalidate()
    draft.set(next)
    if (!needsReload()) notice.set(null)
  }
  function setPresets(value: Presets) { edit({ ...draft(), presets: value }) }
  function openRule(index = -1) {
    if (!props.advanced || busy() || editor() || !saved() || denied()) return
    invalidate()
    const old = draft().rules[index]
    editor.set({ index, enabled: old?.enabled ?? true, match_type: old?.match_type ?? "exact", pattern: "" })
  }
  function proposedRule(): MaskRule | undefined {
    const value = editor()
    if (!value) return
    const pattern = value.pattern || draft().rules[value.index]?.pattern
    if (!pattern?.trim() || draft().rules.some((r, i) =>
      i !== value.index && r.pattern === pattern && r.match_type === value.match_type)) return
    return { pattern, enabled: value.enabled, match_type: value.match_type }
  }
  function stage(publish: boolean) {
    const next = proposedRule(), index = editor()?.index
    if (!next || index === undefined || busy() || denied()) return
    const rules = draft().rules.slice()
    rules[index < 0 ? rules.length : index] = next
    edit({ ...draft(), rules })
    editor.set(undefined)
    if (publish && canPublish()) review.set("publish")
  }
  function remove(index: number) {
    if (!editor()) edit({ ...draft(), rules: draft().rules.filter((_, i) => i !== index) })
  }
  async function confirm() {
    if (review() === "discard") return reload()
    if (review() !== "publish" || !canPublish() || denied()) return
    working.set("save")
    invalidate()
    notice.set(null)
    props.onWriting?.(true)
    try {
      const data = await host.save(saved()!, draft())
      if (visible() && !denied()) {
        accept(data)
        committed.set(true)
      }
    } catch (error) {
      if (!visible() || denied(error)) return
      const reason = error instanceof MaskFailure ? error.reason : "unavailable"
      notice.set(reason === "uncertain" ? "mask_failed" : reason === "changed" ? "mask_conflict"
        : reason === "invalid" ? "mask_invalid" : "mask_unavailable")
    } finally {
      if (visible()) {
        props.onWriting?.(false)
        working.set(null)
        review.set(null)
      }
    }
  }
  function title() {
    if (working() === "load") return text("loading_4927a53b")
    if (working() === "save") return text("saving_ff509c9b")
    if (!saved()) return text("mask_unavailable")
    if (needsReload()) return text("mask_unknown")
    const state = observed().runtime.state
    const unknown = () => text(committed() && !dirty() ? "mask_saved" : "mask_unknown")
    if (!policy()) return !changed() && enabled() && result()?.matches && state === "applied" ? text("mask_applied") : unknown()
    if (state === "pending") return text("mask_pending")
    if (state === "failed") return text("mask_apply_failed")
    if (state !== "applied") return unknown()
    const active = enabled() || enabledCount(saved()!.presets) || saved()!.presets.strict
    return text(active ? "mask_presets_loaded" : "mask_policy_off")
  }
  void reload()
  return { saved, draft, observed, restoration, editor, review, busy, notice, needsReload,
    changed, valid, dirty, sample, setSample, media, setMedia, answer, result, tooLong, enabled, presets, policy,
    canPreview, canPublish, reload, refresh, preview, setPresets, openRule, proposedRule, stage, remove, confirm, title }
}
