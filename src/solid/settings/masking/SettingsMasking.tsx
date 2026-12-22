import { Plus, Trash2 } from "@lucide/solid"
import { createMemo, createSignal, For, onSettled, Show, useContext } from "solid-js"
import { getBackendHost } from "@services/api"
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
import { illustrateLiterals, readRules, sameRules, sampleLimit, type MaskRule } from "./rules"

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
  const [saved, setSaved] = createSignal<MaskRule[] | null>(null)
  const [draft, setDraft] = createSignal<MaskRule[]>([])
  const [loading, setLoading] = createSignal(true)
  const [saving, setSaving] = createSignal(false)
  const [message, setMessage] = createSignal<"mask_saved" | "mask_conflict" | "mask_invalid" | "mask_failed">()
  const [pattern, setPattern] = createSignal("")
  const [matchType, setMatchType] = createSignal<MaskRule["match_type"]>("exact")
  const [sample, setSample] = createSignal("")
  const changed = createMemo(() => !sameRules(draft(), saved() ?? []))
  const dirty = () => changed() || !!pattern()
  const needsReload = () => message() === "mask_conflict" || message() === "mask_failed"
  const disabled = () => !saved() || loading() || saving()
  const canSave = () => !disabled() && changed() && !pattern() && message() !== "mask_conflict"
  const enabled = () => saved()?.filter((rule) => rule.enabled).length ?? 0
  const illustration = createMemo(() => saved() && sample() ? illustrateLiterals(draft(), sample()) : null)
  useContext(SettingsLeaveContext)?.watch(dirty)
  let mounted = true

  const load = async () => {
    setLoading(true)
    setSaved(null)
    setDraft([])
    setMessage(undefined)
    try {
      const entries = await read()
      if (mounted) {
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
      window.removeEventListener("beforeunload", guard)
    }
  })

  const edit = (next: MaskRule[]) => {
    setDraft(next)
    if (!needsReload()) setMessage(undefined)
  }

  const cancel = () => {
    setPattern("")
    setMatchType("exact")
    if (needsReload()) void load()
    else {
      setDraft(saved() ?? [])
      setMessage(undefined)
    }
  }

  const save = async () => {
    if (!canSave()) return
    const next = draft()
    const before = saved()!
    setSaving(true)
    setMessage(undefined)
    try {
      // Validate rules only on explicit Save. The sample never enters a request.
      const validation = await serviceFactory.validateKeywordEntries(next)
      if (!mounted) return
      if (validation.valid !== true) {
        setMessage("mask_invalid")
        return
      }
      // Legacy Hosts do not offer CAS. Check for an intervening edit immediately before replacing the list.
      const latest = await read()
      if (!mounted) return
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
    } catch {
      if (mounted) setMessage("mask_failed")
    } finally {
      if (mounted) setSaving(false)
    }
  }

  return (
    <div class="settings-groups space-y-5">
      <section class="space-y-2">
        <div class="flex flex-wrap items-center justify-between gap-2" role="status">
          <h3 class="settings-subheading">{text(loading() ? "loading_4927a53b" : saved() ? "mask_unknown" : "mask_unavailable")}</h3>
          <span class="settings-help">{getBackendHost()}</span>
        </div>
        <Show when={!loading()}>
          <Show when={saved()} fallback={
            <div class="flex flex-wrap items-center gap-2">
              <p role="alert" class="text-sm text-destructive">{text("mask_load_failed")}</p>
              <Button size="sm" variant="secondary" onClick={() => { void load() }}>{text("retry_b8784c8d")}</Button>
            </div>
          }>{(rules) =>
            <p class="settings-help">{text("mask_scope", { saved: rules().length, enabled: enabled() })}</p>
          }</Show>
        </Show>
        <p class="settings-help">{text("mask_local")}</p>
      </section>
      <section class="space-y-2">
        <h3 class="settings-subheading">{text("mask_presets")}</h3>
        <p class="settings-help">{text("mask_presets_unavailable")}</p>
        <For each={groups}>{([label, description, example]) =>
          <details class="py-1">
            <summary class="settings-field-label cursor-pointer">{text(label)}
              <span class="ml-2 font-mono text-xs font-normal text-muted-foreground [overflow-wrap:anywhere]">{example}</span>
            </summary>
            <p class="settings-help mt-1">{text(description)}</p>
          </details>
        }</For>
      </section>
      <Show when={advanced()} fallback={
        <Button variant="secondary" onClick={() => experienceModeStore.getState().setMode("advanced")}>
          {text("mask_open_advanced")}
        </Button>
      }>
        <section class="space-y-3">
          <div class="flex flex-wrap items-center justify-between gap-2">
            <h3 class="settings-subheading">{text(changed() ? "mask_draft_preview" : "mask_example_preview")}</h3>
            <Button size="sm" variant="secondary" disabled={!saved()} onClick={() => setSample(text("mask_sample"))}>
              {text("mask_try")}
            </Button>
          </div>
          <p class="settings-help">{text("mask_sample_scope")}</p>
          <div class="grid min-w-0 gap-3 md:grid-cols-2">
            <label class="min-w-0 space-y-1">
              <span class="settings-field-label">{text("mask_original")}</span>
              <Textarea class="min-h-24 resize-y border px-2.5 py-2 text-sm" maxlength={sampleLimit}
                spellcheck={false} autocomplete="off" disabled={!saved()} value={sample()}
                onInput={(event) => setSample(event.currentTarget.value)} />
            </label>
            <div class="min-w-0 space-y-1">
              <p class="settings-field-label">{text("mask_local_example")}</p>
              <div role="status" aria-atomic="true" class="settings-help whitespace-pre-wrap [overflow-wrap:anywhere]">
                <Show when={illustration()} keyed fallback={text(saved() ? "mask_enter_sample" : "mask_unavailable")}>{(value) => {
                  return typeof value === "string" ? text(value) : <For each={value} keyed={false}>{(part, i) =>
                    <><Show when={i > 0}><mark class="bg-primary/15 text-foreground">[MASKED]</mark></Show>{part()}</>
                  }</For>
                }}</Show>
              </div>
            </div>
          </div>
          <p class="settings-help">{text("mask_media")}</p>
          <TaskLink task="images" />
        </section>
        <section class="space-y-3">
          <details>
            <summary class="settings-subheading cursor-pointer">{text("mask_custom")}</summary>
            <p class="settings-help mt-2">{text("mask_custom_hint")}</p>
            <form class="my-3 flex flex-wrap gap-2" onSubmit={(event) => {
              event.preventDefault()
              if (disabled() || !pattern().trim()) return
              edit([...draft(), { pattern: pattern(), match_type: matchType(), enabled: true }])
              setPattern("")
            }}>
              <Input class="min-w-0 flex-[1_1_14rem]" aria-label={text("content_pattern_to_mask_d870245d")}
                placeholder={text("content_pattern_to_mask_d870245d")} disabled={disabled()} spellcheck={false} autocomplete="off"
                value={pattern()} onInput={(event) => setPattern(event.currentTarget.value)} />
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
          <Show when={message() !== "mask_saved" || !dirty() ? message() : undefined}>{(key) =>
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
