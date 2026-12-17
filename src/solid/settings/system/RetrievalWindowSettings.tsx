import { createSignal, Show } from "solid-js"
import type { RetrievalWindowConfig } from "@shared/types/systemConfig"
import { createUiText } from "../../shell/uiText"
import { Input } from "../../ui/input"
import { MiniLMPanel } from "../plugins/MiniLMPanel"
import { createField } from "./draft"
import { SettingToggle } from "./SystemFields"

export function createRetrievalWindow(initial?: RetrievalWindowConfig) {
  const [persisted, setPersisted] = createSignal(initial)
  const [ready, setReady] = createSignal(false)
  const rounds = createField(() => persisted()?.adaptive_remaining_rounds?.toString())
  const semantic = createField(() => persisted()?.semantic_recovery === true)
  const adaptive = () => rounds.value() !== undefined
  const valid = () => !adaptive() || (Number.isInteger(Number(rounds.value()))
    && Number(rounds.value()) >= 1 && Number(rounds.value()) <= 65535)
  const dirty = () => rounds.dirty() || semantic.dirty()

  function requiredPolicy(): RetrievalWindowConfig {
    return {
      ...((!persisted() || persisted()?.history_tool_required === false) && { history_tool_required: true }),
      ...(!persisted() && { fallback_strategy: "none" as const }),
    }
  }

  function changes(activating: boolean): RetrievalWindowConfig {
    // Include unchanged rounds on opt-in so the section's base and readback
    // both guard against another client disabling adaptive retrieval.
    const enabling = semantic.value() && (semantic.dirty() || activating)
    return {
      ...requiredPolicy(),
      ...((rounds.dirty() || enabling) && { adaptive_remaining_rounds: adaptive() ? Number(rounds.value()) : null }),
      ...((semantic.dirty() || enabling || (rounds.dirty() && !adaptive())) && { semantic_recovery: semantic.value() }),
    }
  }
  function confirmed(patch: RetrievalWindowConfig, result?: RetrievalWindowConfig) {
    return (!patch.history_tool_required || result?.history_tool_required !== false)
      && (patch.adaptive_remaining_rounds === undefined || patch.adaptive_remaining_rounds === (result?.adaptive_remaining_rounds ?? null))
      && (patch.semantic_recovery === undefined || patch.semantic_recovery === (result?.semantic_recovery ?? false))
  }
  return {
    rounds, semantic, adaptive, valid, dirty, ready, setReady, setPersisted, requiredPolicy, changes, confirmed,
    canSave: (alreadyActive: boolean) => valid() && (!semantic.value() || (adaptive() && (ready() || (alreadyActive && !semantic.dirty())))),
    accept(result?: RetrievalWindowConfig) {
      setPersisted(result)
      rounds.clear()
      semantic.clear()
    },
  }
}

export function RetrievalWindowSettings(props: {
  draft: ReturnType<typeof createRetrievalWindow>; disabled: boolean; onEdit: () => void
}) {
  const text = createUiText()
  const draft = props.draft
  return (
    <div class="space-y-3 rounded-lg border p-3">
      <SettingToggle label={text("context_adaptive_label")} description={text("context_adaptive_description")}
        checked={draft.adaptive()} disabled={props.disabled}
        onChange={(enabled) => {
          props.onEdit()
          draft.rounds.set(enabled ? draft.rounds.base() ?? "3" : undefined)
          if (!enabled) draft.semantic.set(false)
        }} />
      <Show when={draft.adaptive()}>
        <label class="flex flex-wrap items-center justify-between gap-2 text-sm">
          {text("context_adaptive_rounds")}
          <Input class="w-28" type="number" min={1} max={65535} step={1} required
            disabled={props.disabled} value={draft.rounds.value() ?? ""} aria-invalid={draft.valid() ? "false" : "true"}
            onInput={(event) => { props.onEdit(); draft.rounds.set(event.currentTarget.value) }} />
        </label>
        <Show when={!draft.valid()}><p role="alert" class="text-xs text-destructive">{text("context_adaptive_invalid")}</p></Show>
      </Show>
      <SettingToggle label={text("context_semantic_label")} description={text("context_semantic_description")}
        checked={draft.semantic.value()} disabled={props.disabled || (!draft.semantic.value() && (!draft.adaptive() || !draft.valid() || !draft.ready()))}
        onChange={(enabled) => { props.onEdit(); draft.semantic.set(enabled) }} />
      <Show when={draft.adaptive() || draft.semantic.value()}>
        <MiniLMPanel onReadyChange={draft.setReady} />
      </Show>
    </div>
  )
}
