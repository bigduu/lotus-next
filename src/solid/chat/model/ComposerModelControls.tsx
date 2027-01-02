import { Show } from "solid-js"
import { Check, Info, ToggleLeft, ToggleRight, Users } from "@lucide/solid"
import { createUiText } from "../../shell/uiText"
import { Popover, PopoverContent, PopoverTrigger } from "../../ui/popover"
import { ModelEffortPicker } from "./ModelEffortPicker"
import { ModelFailureNotice } from "./ModelFailureNotice"
import type { createComposerModelControls } from "./createComposerModelControls"

export function ComposerModelControls(props: {
  controls: ReturnType<typeof createComposerModelControls>
  compact: boolean
  onRestoreFocus: () => void
}) {
  const text = createUiText()
  const root = () => props.controls.root
  const thinking = () => props.controls.thinking
  const error = () => thinking().error
  const teamTiming = () => text(thinking().teamForNewChat ? "chat_team_first"
    : thinking().teamPending ? "chat_team_pending" : "chat_team_confirmed")
  const teamHint = () => [
    thinking().teamPending && text("chat_team_pending"),
    text(thinking().teamEnabled ? "chat_team_on" : "chat_team_off"),
  ].filter(Boolean).join(" · ")
  const status = () => {
    const state = root()
    if (state.unsafe && props.controls.busy && !error()) return text("waiting_for_server_confirmation_71efb37a")
    if (state.unsafe) return text(state.recovering ? "recovering_permission_result_7a4a9813" : "permission_result_unknown_37e663a7")
    if (state.loading) return text("reading_server_state_14b7f241")
    if (props.controls.busy) return text("waiting_for_server_confirmation_71efb37a")
    if (thinking().teamAvailable) return teamHint()
    if (thinking().requestValue !== undefined) {
      return text(thinking().requestValue ? "use_ultra_orchestration_for_the_next_session_7f755f23" : "use_standard_mode_for_the_next_session_b08ea9c5")
    }
    if (thinking().selected === null) return text("state_unavailable_a9dcef67")
    return text(state.confirmed ? "server_confirmed_ultra_orchestration_25a54375" : "server_confirmed_standard_mode_fb0ea60d")
  }
  return <>
    <div class={error() ? "flex min-w-0 max-w-full flex-wrap items-center gap-1.5 text-xs" : "sr-only"}
      aria-busy={root().loading || props.controls.busy || root().recovering ? "true" : "false"}>
      <Show when={!root().child}>
        <span role="status" aria-live="polite" class="sr-only">{status()}</span>
      </Show>
      <Show when={error()}>
        <span role="alert" class="basis-full text-destructive">
          {error()}
          <Show when={root().recoverable && !root().child}>
            <button type="button" class="ml-1 underline" disabled={root().recovering || props.controls.busy}
              onClick={() => { void thinking().retry() }}>
              {text("recover_mode_change_ca1cc75a")}
            </button>
          </Show>
          <Show when={thinking().error && !root().recoverable && !root().child && !root().unsafe}>
            <button type="button" class="ml-1 underline" disabled={props.controls.busy}
              onClick={() => { void thinking().retry() }}>
              {text("reload_state_df7392cc")}
            </button>
          </Show>
        </span>
      </Show>
    </div>
    <Show when={thinking().teamAvailable}>
      <Show when={thinking().ordinaryTeam}>
        <Popover placement="top" gutter={8}>
          <PopoverTrigger type="button" aria-label={text("chat_team_about")}
            class="composer-team-help composer-touch inline-flex h-8 shrink-0 items-center justify-center gap-1 rounded-full px-1 text-xs font-medium text-muted-foreground hover:bg-accent hover:text-foreground">
            {text("chat_team")}
            <Info class="size-3.5" aria-hidden="true" />
          </PopoverTrigger>
          <PopoverContent clipToViewport aria-label={text("chat_team_about")}
            style={{ "max-height": "var(--kb-popper-content-available-height)" }}
            class="max-w-[calc(100vw-1rem)] overflow-y-auto rounded-xl p-3 text-sm">
            <div class="font-medium">{text("chat_team")} · {text(thinking().teamEnabled ? "chat_team_enabled" : "chat_team_disabled")}</div>
            <div class="mt-1 text-xs font-medium text-primary">{teamTiming()}</div>
            <p class="mt-2 text-xs leading-relaxed text-muted-foreground">{text("chat_team_explanation")}</p>
          </PopoverContent>
        </Popover>
      </Show>
      <button type="button" class="composer-team composer-touch relative inline-flex h-8 shrink-0 items-center justify-center rounded-full text-xs font-medium text-muted-foreground hover:bg-accent hover:text-foreground disabled:cursor-not-allowed disabled:opacity-50"
        style={{
          width: thinking().ordinaryTeam || props.compact ? "2rem" : "5.25rem",
          gap: props.compact ? "1px" : "4px",
          color: thinking().teamEnabled ? "color-mix(in srgb, #8b5cf6 55%, var(--foreground))" : undefined,
          background: thinking().teamEnabled ? "color-mix(in srgb, #8b5cf6 13%, var(--background))" : undefined,
        }}
        aria-label={text("chat_team")} aria-pressed={thinking().teamEnabled ? "true" : "false"} aria-description={teamHint()}
        title={teamHint()} disabled={thinking().teamDisabled}
        onMouseDown={(event) => event.preventDefault()}
        onClick={() => { void thinking().toggleTeam() }}>
        <Show when={thinking().ordinaryTeam} fallback={<>
          <Users class="size-4" aria-hidden="true" />
          <Show when={!props.compact}>{text("chat_team")}</Show>
          <Show when={thinking().teamEnabled}><Check class="size-3" aria-hidden="true" /></Show>
        </>}>
          <Show when={thinking().teamEnabled} fallback={<ToggleLeft class="size-6" aria-hidden="true" />}>
            <ToggleRight class="size-6" aria-hidden="true" />
          </Show>
        </Show>
        <Show when={thinking().teamPending}>
          <span class="absolute size-1.5 rounded-full" style={{ inset: "2px 6px auto auto", background: "currentColor" }} aria-hidden="true" />
        </Show>
      </button>
    </Show>
    <ModelEffortPicker modelGroups={props.controls.modelGroups} model={props.controls.model}
      modelProvider={props.controls.modelProvider} onModelChange={(model) => { void props.controls.chooseModel(model) }}
      modelDisabled={props.controls.modelDisabled} allowReadOnly={props.controls.readOnlyPicker} value={thinking().ordinaryValue}
      allowUltra={thinking().allowUltra} thinkingMode={thinking().thinkingMode}
      independentTeam={thinking().teamAvailable}
      disabled={thinking().disabled} onChange={(selection) => { void thinking().choose(selection) }} />
    <Show when={props.controls.modelError} keyed>
      {(details) => <ModelFailureNotice details={details} onDismiss={props.controls.dismissModelError}
        onRestoreFocus={props.onRestoreFocus} />}
    </Show>
  </>
}
