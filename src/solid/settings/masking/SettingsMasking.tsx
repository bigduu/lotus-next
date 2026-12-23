import { ChevronRight, Plus, Trash2 } from "@lucide/solid"
import { createMemo, createSignal, For, onSettled, Show, useContext } from "solid-js"
import { getBackendHost, getBackendStorageScope, isApiError } from "@services/api"
import { serviceFactory } from "@services/common/ServiceFactory"
import { experienceModeStore } from "@shared/store/experienceModeState"
import { createStoreSelector } from "../../state/createStoreSelector"
import { SettingsLeaveContext } from "../../shell/settingsLeave"
import { createUiText } from "../../shell/uiText"
import { Button } from "../../ui/button"
import { Input } from "../../ui/input"
import { Select } from "../../ui/select"
import { Switch } from "../../ui/switch"
import { Textarea } from "../../ui/textarea"
import { TaskLink } from "../SettingsTasks"
import { createPreviewRequest, readPresetPreview, readPreview, receipt, type Preview } from "./preview"
import { readActivity, type Activity } from "./activity"
import { MaskingActivity } from "./MaskingActivity"
import { PresetFields } from "./PresetFields"
import { blank, enabledCount, object, parsePresets, policyPayload, readPolicy, samePresets, type Policy, type Presets } from "./presets"
import { illustrateLiterals, readRules, sameRules, type MaskRule } from "./rules"

const groups = [
  ["mask_credentials", "mask_credentials_detail", "DEMO_TOKEN"],
  ["mask_contact", "mask_contact_detail", "alex@example.invalid"],
  ["mask_identity", "mask_identity_detail", "ID-DEMO-0000"],
  ["mask_paths", "mask_paths_detail", "/Users/demo/notes.txt"],
] as const

const read = async () => readRules(await serviceFactory.getKeywordMaskingConfig())

export function SettingsMasking() {
  const text = createUiText()
  const advanced = createStoreSelector(experienceModeStore, (state) => state.isAdvanced)
  const scope = getBackendStorageScope()
  const current = () => mounted && getBackendStorageScope() === scope
  const [policy, setPolicy] = createSignal<Policy>()
  const [runtime, setRuntime] = createSignal(receipt(null))
  const [presets, setPresets] = createSignal(blank())
  const [media, setMedia] = createSignal(false)
  const valid = createMemo(() => {
    try { parsePresets(presets()); return true } catch { return false }
  })
  const [saved, setSaved] = createSignal<MaskRule[] | null>(null)
  const [draft, setDraft] = createSignal<MaskRule[]>([])
  const [loading, setLoading] = createSignal(true)
  const [saving, setSaving] = createSignal(false)
  const [message, setMessage] = createSignal<"mask_saved" | "mask_conflict" | "mask_invalid" | "mask_failed">()
  const [pattern, setPattern] = createSignal("")
  const [matchType, setMatchType] = createSignal<MaskRule["match_type"]>("exact")
  const [sample, writeSample] = createSignal("")
  const request = createPreviewRequest(getBackendStorageScope)
  const activityRequest = createPreviewRequest(getBackendStorageScope)
  const [activity, setActivity] = createSignal<Activity>(null)
  // A failed counter refresh must not hide an unsaved restoration choice.
  const [restorationSupported, setRestorationSupported] = createSignal(false)
  const updateActivity = (value: unknown) => {
    const counts = readActivity(value)
    setActivity(counts)
    if (counts) setRestorationSupported(true)
  }
  const [refreshing, setRefreshing] = createSignal(false)
  const resetActivity = () => {
    activityRequest.reset()
    setRefreshing(false)
    setActivity(null)
  }
  const [result, setResult] = createSignal<Preview | "checking" | "failed">()
  const checked = createMemo(() => {
    const value = result()
    return typeof value === "object" ? value : null
  })
  // Keep the entire pasted sample. A character cap would silently discard a
  // matching suffix before we could enforce the Host's UTF-8 byte limit.
  const tooLong = createMemo(() => sample().length > 4096 || new TextEncoder().encode(sample()).length > 4096)
  const invalidate = () => {
    request.reset()
    setResult(undefined)
  }
  // A Host read supersedes earlier publication evidence, including any revision
  // shown beside a previous preview. Keep the editable sample and draft intact.
  const readStatus = async (stored: Policy | undefined) => {
    invalidate()
    setRefreshing(true)
    await activityRequest.run(
      (signal) => serviceFactory.getKeywordMaskingConfig(signal),
      (value) => {
        setRefreshing(false)
        setRuntime(receipt(null))
        updateActivity(object(value) ? value.activity : null)
        if (!stored || !object(value) || value.policy_version !== 2) return
        const evidence = receipt(value.provider_runtime)
        if (evidence.published_revision !== stored.revision) return
        try {
          if (sameRules(readRules(value), stored.rules)) setRuntime(evidence)
        } catch {
          // Malformed rules cannot confirm the policy or invalidate an acknowledged write.
        }
      },
    )
  }
  const refreshActivity = () => {
    if (current() && !disabled() && !refreshing()) void readStatus(policy())
  }
  const setSample = (value: string) => {
    invalidate()
    writeSample(value)
  }
  const editPresets = (next: Presets) => {
    invalidate()
    setPresets(next)
    if (!needsReload()) setMessage(undefined)
  }
  const changed = createMemo(() => !sameRules(draft(), saved() ?? []) || !samePresets(presets(), policy()?.presets ?? blank()))
  const dirty = () => changed() || !!pattern()
  const needsReload = () => message() === "mask_conflict" || message() === "mask_failed"
  const disabled = () => !saved() || loading() || saving()
  const canSave = () => current() && valid() && !disabled() && changed() && !pattern() && message() !== "mask_conflict"
  const enabled = () => saved()?.filter((rule) => rule.enabled).length ?? 0
  const active = () => draft().some((rule) => rule.enabled) || !!enabledCount(presets())
  const applied = () => !needsReload() && (policy()
    ? runtime().state === "applied" && runtime().published_revision === policy()!.revision
    : !changed() && !!enabled() && checked()?.matches && checked()?.runtime.state === "applied")
  const savedActive = () => {
    const savedPresets = policy()?.presets
    return enabled() > 0 || !!(savedPresets && (enabledCount(savedPresets) || savedPresets.strict))
  }
  const statusTitle = () => {
    if (loading()) return text("loading_4927a53b")
    if (!saved()) return text("mask_unavailable")
    if (saving()) return text("saving_ff509c9b")
    const stored = policy()
    if (!stored) return text(applied() ? "mask_applied" : "mask_unknown")
    if (needsReload()) return text("mask_unknown")
    if (runtime().state === "pending") return text("mask_pending")
    if (runtime().state === "failed") return text("mask_apply_failed")
    if (!applied()) return text("mask_unknown")
    return text(savedActive() ? "mask_presets_loaded" : "mask_policy_off")
  }
  const illustration = createMemo(() => saved() && sample() ? illustrateLiterals(draft(), sample()) : null)
  useContext(SettingsLeaveContext)?.watch(dirty)
  let mounted = true

  const check = () => {
    if (!current() || !valid() || disabled() || refreshing() || !sample() || pattern() || tooLong() || result() === "checking" || needsReload()) return
    const original = sample()
    const entries = draft()
    const selected = presets()
    const hasMedia = media()
    setResult("checking")
    void request.run(
      (signal) => policy()
        ? serviceFactory.previewPresetPolicy({ text: original, entries, presets_v2: selected, has_media: hasMedia }, signal)
        : serviceFactory.previewKeywordMasking(original, entries, signal),
      (value) => {
        const preview = policy() ? readPresetPreview(value, entries, original, selected, hasMedia) : readPreview(value, entries, original)
        const stored = policy()
        const revision = preview?.runtime.published_revision
        // Host publication evidence outlives a single sample, even for a draft.
        // A denial or a malformed reply invalidates any earlier success.
        if (stored) setRuntime(preview && revision === stored.revision ? preview.runtime : receipt(null))
        if (preview && ((!changed() && !preview.matches) || (stored && revision != null && revision !== stored.revision))) {
          setMessage("mask_conflict")
          invalidate()
        } else {
          setResult(preview ?? "failed")
        }
      },
    )
  }

  const load = async () => {
    invalidate()
    resetActivity()
    setRestorationSupported(false)
    setLoading(true)
    setSaved(null)
    setPolicy(undefined)
    setPresets(blank())
    setRuntime(receipt(null))
    setDraft([])
    setMessage(undefined)
    try {
      const response = await serviceFactory.getKeywordMaskingConfig()
      if (!current()) return
      if (response.policy_version !== undefined && ![1, 2].includes(response.policy_version)) throw new Error("Unsupported policy")
      const loaded = response.policy_version === 2 ? readPolicy(await serviceFactory.readMaskingPolicy()) : undefined
      const entries = loaded?.rules ?? readRules(response)
      if (current()) {
        updateActivity(response.activity)
        setPolicy(loaded)
        setPresets(loaded?.presets ?? blank())
        const evidence = receipt(response.provider_runtime)
        if (loaded && evidence.published_revision === loaded.revision && sameRules(entries, readRules(response))) setRuntime(evidence)
        setSaved(entries)
        setDraft(entries)
      }
    } catch {
      // Never convert an inaccessible policy to an empty, writable list.
    } finally {
      if (mounted) setLoading(false)
    }
  }

  onSettled(() => {
    void load()
    const guard = (event: BeforeUnloadEvent) => {
      if (dirty()) {
        event.preventDefault()
        event.returnValue = true
      }
    }
    window.addEventListener("beforeunload", guard)
    return () => {
      mounted = false
      activityRequest.reset()
      request.reset()
      window.removeEventListener("beforeunload", guard)
    }
  })

  const edit = (next: MaskRule[]) => {
    invalidate()
    setDraft(next)
    if (!needsReload()) setMessage(undefined)
  }

  const cancel = () => {
    invalidate()
    setPattern("")
    setMatchType("exact")
    if (needsReload()) void load()
    else {
      setDraft(saved() ?? [])
      setPresets(policy()?.presets ?? blank())
      setMessage(undefined)
    }
  }

  const save = async () => {
    if (!canSave()) return
    activityRequest.reset()
    setRefreshing(false)
    invalidate()
    const next = draft()
    const before = saved()!
    setSaving(true)
    setMessage(undefined)
    try {
      // Saving never includes the preview sample.
      const validation = await serviceFactory.validateKeywordEntries(next)
      if (!mounted) return
      if (validation.valid !== true) {
        setMessage("mask_invalid")
        return
      }
      if (!current()) return
      const existing = policy()
      if (existing) {
        const selected = presets()
        const result = readPolicy(await serviceFactory.saveMaskingPolicy(policyPayload(existing, next, selected)))
        if (!current()) return
        if (result.revision <= existing.revision || !sameRules(result.rules, next) || !samePresets(result.presets, selected)) {
          setMessage("mask_conflict")
          return
        }
        resetActivity()
        setPolicy(result)
        setRuntime(receipt(null))
        setSaved(result.rules)
        setMessage("mask_saved")
        await readStatus(result)
        return
      }
      // Legacy Hosts do not offer CAS. Check for an intervening edit immediately before replacing the list.
      const latest = await read()
      if (!current()) return
      if (!sameRules(latest, next)) {
        if (!sameRules(latest, before)) {
          setMessage("mask_conflict")
          return
        }
        const response = await serviceFactory.updateKeywordMaskingConfig(next)
        if (!mounted) return
        if (!sameRules(readRules(response), next)) {
          setMessage("mask_failed")
          return
        }
      }
      setSaved(next)
      setMessage("mask_saved")
      if (current() && restorationSupported()) await readStatus(undefined)
    } catch (error) {
      if (current()) {
        setRuntime(receipt(null))
        setMessage(isApiError(error) && error.status === 409 ? "mask_conflict" : "mask_failed")
      }
    } finally {
      if (mounted) setSaving(false)
    }
  }

  return (
    <div class="mask-settings space-y-6">
      <details>
        <summary class="flex cursor-pointer items-center gap-2">
          <span aria-hidden="true" class={`size-2 shrink-0 rounded-full ${applied() && savedActive()
            ? "bg-[var(--mask-green)]" : runtime().state === "failed" ? "bg-destructive" : "bg-muted-foreground"}`} />
          <h3 aria-live="polite" class="text-sm font-medium">{statusTitle()}</h3>
          <Show when={policy() && applied()}>
            <span class="text-xs text-muted-foreground" title={text("mask_revision", { n: policy()!.revision })}>
              {text("mask_revision_short", { n: policy()!.revision })}
            </span>
          </Show>
          <span class="ml-auto min-w-0 truncate text-xs text-muted-foreground">{getBackendHost()}</span>
          <ChevronRight aria-hidden="true" class="mask-chevron size-4 shrink-0 text-muted-foreground" />
        </summary>
        <div class="settings-help mt-2">
          <Show when={saved()}>{(rules) => <p>{text("mask_scope", { saved: rules().length, enabled: enabled() })}</p>}</Show>
          <Show when={policy()}>{(stored) => <p>{text("mask_enabled_status", { n: enabledCount(stored().presets) })}</p>}</Show>
          <p>{text("mask_local")}</p>
        </div>
      </details>
      <Show when={!loading() && !saved()}>
        <div class="flex flex-wrap items-center gap-2">
          <p role="alert" class="text-sm text-destructive">{text("mask_load_failed")}</p>
          <Button size="sm" variant="secondary" onClick={() => { void load() }}>{text("retry_b8784c8d")}</Button>
        </div>
      </Show>
      <Show when={saved()}>
        <MaskingActivity activity={activity()} disabled={disabled()} refreshing={refreshing()} refresh={refreshActivity} />
      </Show>
      <section class="space-y-2">
        <Show when={policy()} fallback={<>
        <h3 class="settings-subheading">{text("mask_presets")}</h3>
        <p class="settings-help">{text("mask_presets_unavailable")}</p>
        <For each={groups}>{([label, description, example]) =>
          <details class="py-1">
            <summary class="settings-field-label cursor-pointer"><ChevronRight class="mask-chevron mr-2 inline size-4" aria-hidden="true" />{text(label)}
              <span class="ml-2 font-mono text-xs font-normal text-muted-foreground [overflow-wrap:anywhere]">{example}</span>
            </summary>
            <p class="settings-help mt-1">{text(description)}</p>
          </details>
        }</For>
        </>}>
          <Show when={changed()}><p role="status" class="settings-help">{text("mask_privacy_draft")}</p></Show>
          <PresetFields draft={presets()} editable={advanced()} disabled={disabled()} edit={editPresets}
            restorationSupported={restorationSupported()} />
          <Show when={!valid()}><p role="alert" class="settings-help">{text("mask_context_invalid")}</p></Show>
        </Show>
      </section>
      <Show when={advanced()} fallback={
        <Button variant="secondary" onClick={() => experienceModeStore.getState().setMode("advanced")}>
          {text("mask_open_advanced")}
        </Button>
      }>
        <section class="space-y-3">
          <div class="flex flex-wrap items-center justify-between gap-2">
            <h3 class="settings-subheading">{text(changed() ? "mask_draft_preview" : "mask_example_preview")}</h3>
            <Button size="sm" variant="secondary" disabled={!saved()} onClick={() => setSample(text(policy() ? "mask_preset_sample" : "mask_sample"))}>
              {text("mask_try")}
            </Button>
          </div>
          <p class="settings-help">{text(policy() ? "mask_check_scope" : "mask_sample_scope", { host: getBackendHost() })}</p>
          <div class="grid min-w-0 gap-3 md:grid-cols-2">
            <label class="min-w-0 space-y-1">
              <span class="settings-field-label">{text("mask_original")}</span>
              <Textarea class="min-h-24 resize-y border px-2.5 py-2 text-sm"
                spellcheck={false} autocomplete="off" disabled={!saved()} value={sample()}
                onInput={(event) => setSample(event.currentTarget.value)} />
            </label>
            <div class="min-w-0 space-y-1">
              <p class="settings-field-label">{text(policy() ? "mask_output" : result() ? "mask_host_result" : "mask_local_example")}</p>
              <div role="status" aria-atomic="true" class="settings-help whitespace-pre-wrap [overflow-wrap:anywhere]">
                <Show when={result()} keyed fallback={policy() ? text("mask_check_prompt") :
                  <Show when={illustration()} keyed fallback={text(saved() ? "mask_enter_sample" : "mask_unavailable")}>{(value) => {
                  return typeof value === "string" ? text(value) : <For each={value} keyed={false}>{(part, i) =>
                    <><Show when={i > 0}><mark class="bg-primary/15 text-foreground">[MASKED]</mark></Show>{part()}</>
                  }</For>
                  }}</Show>
                }>{(value) => {
                  if (value === "checking") return text("mask_checking")
                  if (value === "failed") return text("mask_check_failed")
                  const runtime = value.runtime
                  return <>
                    <Show when={value.checks && active()}><p>{text("mask_text_checked")}</p></Show>
                    <Show when={value.roles}>{(roles) => <>
                      <p>{text("mask_chat_default", { model: roles().chat ?? text("mask_target_unknown") })}</p>
                      <p>{text("mask_vision_default", { model: roles().vision ?? text("mask_target_unknown") })}</p>
                      <p>{text("mask_role_hint")}</p>
                    </>}</Show>
                    <For each={value.checks}>{(hit) =>
                      <p>{text("mask_category_hits", { name: text(`mask_cat_${hit.category}`), n: hit.count, action: text(`mask_rule_${hit.action}`) })}</p>
                    }</For>
                    <Show when={!value.hold} fallback={<p class="text-destructive">{text(media() && !presets().strict ? "mask_text_hold_with_image" : "mask_held")} {value.hold === "unchecked_media" && text("mask_held_media")}</p>}>
                      <p>{!active() ? text("mask_no_rules") : value.replacements
                        ? text("mask_checked", { n: value.replacements }) : text(value.checks?.some((hit) => hit.count) ? "mask_no_replacements" : "mask_checked_none")}</p>
                      <p class="my-1 text-foreground"><Show when={value.checks && value.replacements} fallback={value.text}>
                        <For each={value.text.split(/(\[(?:(?:CREDENTIAL|CN_ID|EMAIL|PHONE|ADDRESS|PERSON|USER|PATH)_[a-f0-9]{24}|MASKED)\])/g)} keyed={false}>
                          {(part, index) => index % 2 ? <mark class="bg-primary/15 text-foreground">{part()}</mark> : part()}
                        </For>
                      </Show></p>
                      <Show when={value.checks && value.replacements > 0}><p>{text("mask_placeholder_preview")}</p></Show>
                    </Show>
                    <p>{changed() ? text("mask_only_draft") : runtime.state === "applied"
                      ? text("mask_revision", { n: runtime.applied_revision! }) : runtime.state === "pending"
                        ? text("mask_pending") : runtime.state === "failed" ? text("mask_apply_failed") : text("mask_unknown")}</p>
                  </>
                }}</Show>
              </div>
            </div>
          </div>
          <Show when={policy()}>
            <div class="flex items-center gap-2">
              <Switch checked={media()} aria-label={text("mask_media_test")} disabled={disabled()}
                onCheckedChange={(checked) => { invalidate(); setMedia(checked) }} />
              <span class="settings-field-label">{text("mask_media_test")}</span>
            </div>
            <Show when={media()}><p class="settings-help">{text("mask_unchecked_pixels")}</p></Show>
          </Show>
          <Button size="sm" variant="secondary" disabled={!valid() || disabled() || refreshing() || !sample() || !!pattern() || tooLong() || needsReload()}
            aria-disabled={result() === "checking" ? "true" : "false"} onClick={check}>{text("mask_check")}</Button>
          <Show when={tooLong()}><p role="alert" class="settings-help">{text("mask_too_large")}</p></Show>
          <p class="settings-help">{text(policy() ? "mask_preset_scope" : "mask_media")}</p>
          <TaskLink task="images" />
        </section>
        <section class="space-y-3">
          <details>
            <summary class="settings-subheading flex items-center gap-2 cursor-pointer"><ChevronRight class="mask-chevron size-4" aria-hidden="true" />{text("mask_custom")}</summary>
            <p class="settings-help mt-2">{text("mask_custom_hint")}</p>
            <form class="my-3 flex flex-wrap gap-2" onSubmit={(event) => {
              event.preventDefault()
              if (disabled() || !pattern().trim()) return
              edit([...draft(), { pattern: pattern(), match_type: matchType(), enabled: true }])
              setPattern("")
            }}>
              <Input class="min-w-0 flex-[1_1_14rem]" aria-label={text("content_pattern_to_mask_d870245d")}
                placeholder={text("content_pattern_to_mask_d870245d")} disabled={disabled()} spellcheck={false} autocomplete="off"
                value={pattern()} onInput={(event) => { invalidate(); setPattern(event.currentTarget.value) }} />
              <Select class="w-32" label={text("masking_match_type")} disabled={disabled()}
                options={[{ value: "exact", label: text("mask_literal") }, { value: "regex", label: text("mask_regex") }]}
                value={matchType()} onValueChange={(value) => setMatchType(value === "regex" ? "regex" : "exact")} />
              <Button size="sm" type="submit" disabled={disabled() || !pattern().trim()} variant="secondary">
                <Plus aria-hidden="true" class="size-4" />{text("add_rule_83009fcf")}
              </Button>
            </form>
            <ul>
              <For each={draft()} keyed={false}>{(rule, index) =>
                <li class="flex items-center gap-2 py-1.5">
                  <Switch checked={rule().enabled} disabled={disabled()} aria-label={text("mask_enable", { n: index + 1 })}
                    onCheckedChange={(enabled) => edit(draft().map((entry, pos) => pos === index ? { ...entry, enabled } : entry))} />
                  <span class="min-w-0 flex-1 whitespace-pre-wrap font-mono text-sm [overflow-wrap:anywhere]">{rule().pattern}</span>
                  <span class="text-xs text-muted-foreground">{text(rule().match_type === "regex" ? "mask_regex" : "mask_literal")}</span>
                  <Button type="button" variant="ghost" size="sm" disabled={disabled()} aria-label={text("mask_delete", { n: index + 1 })}
                    onClick={() => edit(draft().filter((_, pos) => pos !== index))}>
                    <Trash2 aria-hidden="true" class="size-4" />
                  </Button>
                </li>
              }</For>
            </ul>
          </details>
          <Show when={message() !== "mask_saved" || (!dirty() && !applied()) ? message() : undefined}>{(key) =>
            <p class="settings-help" role={key() === "mask_saved" ? "status" : "alert"}>{text(key())}</p>
          }</Show>
          <div class="flex flex-wrap items-center gap-2">
            <Show when={dirty()}><p class="mr-auto text-sm" role="status">{text(pattern() ? "mask_add_first" : "mask_unsaved")}</p></Show>
            <Button variant="secondary" disabled={saving() || (!dirty() && !needsReload())} onClick={cancel}>{text("cancel_2cd0f3be")}</Button>
            <Button disabled={!canSave()} onClick={() => { void save() }}>{text(saving() ? "saving_ff509c9b" : "save_a3030bf8")}</Button>
          </div>
        </section>
      </Show>
    </div>
  )
}
