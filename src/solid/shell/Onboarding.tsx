import { Show } from "solid-js"
import { Button } from "../ui/button"
import { createUiText } from "./uiText"

const key = "bodhi_onboarded_v1"

export type OnboardingStep = "composer" | "conversation" | "sessions"

export function initialOnboardingStep(): OnboardingStep | null {
  try { return localStorage.getItem(key) === "1" ? null : "composer" }
  catch { return null }
}

export function finishOnboarding() {
  try { localStorage.setItem(key, "1") } catch { /* Dismiss for this tab. */ }
}

const titles = {
  composer: "first_conversation_find_composer",
  conversation: "first_conversation_start_chat",
  sessions: "first_conversation_find_sessions",
} as const

export function Onboarding(props: {
  step: OnboardingStep
  composerReady: boolean
  hasSession: boolean
  needsModelSetup: boolean
  onShowComposer: () => void
  onShowNewSession: () => void
  onConfigureModel: () => void
  onNext: () => void
  onShowSessions: () => void
  onSkip: () => void
}) {
  const text = createUiText()
  const description = () => {
    if (props.step === "composer") return text("first_conversation_composer_help")
    if (props.step === "sessions") return text("first_conversation_sessions_help")
    if (props.hasSession) return text("first_conversation_new_session_help")
    return text(props.needsModelSetup ? "model_setup_for_first_message" : "first_conversation_send_help")
  }
  return (
    <section aria-labelledby="first-conversation-guide-title" class="chat-column shrink-0 pt-2">
      <div class="flex max-h-[35dvh] flex-wrap items-center justify-between gap-x-4 gap-y-2 overflow-y-auto rounded-xl border bg-card p-3">
        <div aria-live="polite" aria-atomic="true" class="min-w-0 flex-1 basis-56">
          <h2 id="first-conversation-guide-title" tabindex={-1} class="text-sm font-medium">{text(titles[props.step])}</h2>
          <p class="mt-1 text-sm text-muted-foreground">{description()}</p>
        </div>
        <div class="flex flex-wrap items-center gap-1.5">
          <Show when={props.step === "composer"}>
            <Button type="button" size="sm" disabled={!props.composerReady} onClick={props.onShowComposer}>
              {text("first_conversation_show_composer")}
            </Button>
          </Show>
          <Show when={props.step === "conversation"}>
            <Show when={props.hasSession}>
              <Button type="button" variant="outline" size="sm" onClick={props.onShowNewSession}>
                {text("first_conversation_show_new_session")}
              </Button>
            </Show>
            <Show when={!props.hasSession && props.needsModelSetup}>
              <Button type="button" variant="outline" size="sm" onClick={props.onConfigureModel}>
                {text("model_setup_open")}
              </Button>
            </Show>
            <Button type="button" size="sm" onClick={props.onNext}>{text("first_conversation_next")}</Button>
          </Show>
          <Show when={props.step === "sessions"}>
            <Button type="button" size="sm" onClick={props.onShowSessions}>{text("first_conversation_show_sessions")}</Button>
          </Show>
          <Button type="button" variant="ghost" size="sm" onClick={props.onSkip}>{text("first_conversation_skip")}</Button>
        </div>
      </div>
    </section>
  )
}
