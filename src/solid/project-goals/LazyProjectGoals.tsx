import { Target } from "@lucide/solid"
import { createSignal, Errored, lazy, Loading, Show } from "solid-js"
import { importWithLocalPreloadRecovery } from "@/runtime/preloadErrorPolicy"
import { createUiText } from "../shell/uiText"
import { Button } from "../ui/button"
import { ResponsiveDialog, ResponsiveDialogContent, ResponsiveDialogTitle } from "../ui/responsive-dialog"
import type { GoalPanel } from "./launcher"

export function GoalButton(props: { open: (button: HTMLElement) => void; compact?: boolean }) {
  const text = createUiText()
  return <Button size={props.compact ? "icon" : "sm"} variant="ghost" title={text("goals_title")}
    aria-label={text("goals_title")} aria-haspopup="dialog" onClick={event => props.open(event.currentTarget)}>
    <Target class="size-4" aria-hidden="true" /><Show when={!props.compact}>{text("goals_title")}</Show>
  </Button>
}

const initial = () => import("./ProjectGoalDialog")
const retry = () => import("./ProjectGoalDialog.tsx?goals-retry")

export function LazyProjectGoals(props: { panel: GoalPanel; neutral: boolean }) {
  const text = createUiText()
  const [attempt, setAttempt] = createSignal(1)
  const [writing, setWriting] = createSignal(false)
  const title = () => text(props.panel.projectId === null ? "goals_reports" : "goals_title")
  const restore = (event: Event) => {
    event.preventDefault()
    const opener = props.panel.opener
    const target = opener.isConnected ? opener : document.querySelector<HTMLElement>("[data-personal-bot-menu]")
    target?.focus({ preventScroll: true })
  }
  return <ResponsiveDialog open onOpenChange={open => { if (!open && !writing()) props.panel.close() }}>
    <ResponsiveDialogContent class="followups project-goals" data-neutral-accent={props.neutral ? "" : undefined}
      dismissable={!writing()} onCloseAutoFocus={restore}>
      <Show when={attempt()} keyed>{number => {
        const Content = lazy(() => importWithLocalPreloadRecovery(number === 1 ? initial : retry), { export: "ProjectGoalDialog" })
        return <Errored fallback={() => <div class="grid gap-3 p-5">
          <ResponsiveDialogTitle>{title()}</ResponsiveDialogTitle>
          <p role="alert">{text("goals_unavailable")}</p>
          <Button onClick={() => setAttempt(value => value + 1)}>{text("retry_b8784c8d")}</Button>
        </div>}>
          <Loading fallback={<ResponsiveDialogTitle class="p-5">{title()}</ResponsiveDialogTitle>}>
            <Content panel={props.panel} onWriting={setWriting} />
          </Loading>
        </Errored>
      }}</Show>
    </ResponsiveDialogContent>
  </ResponsiveDialog>
}
