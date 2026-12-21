import { Check, CircleAlert, CircleStop, Terminal } from "@lucide/solid"
import { Errored, lazy, Loading, Match, Switch } from "solid-js"
import { fetchBackgroundCommand, type BackgroundCommandRef, type BackgroundCommandStatus } from "@services/chat/backgroundCommand"
import { importWithLocalPreloadRecovery } from "@/runtime/preloadErrorPolicy"
import { createStatusMotion } from "../../ui/statusMotion"
import { createUiText } from "../../shell/uiText"
import {
  ResponsiveDialog, ResponsiveDialogContent, ResponsiveDialogDescription, ResponsiveDialogTitle,
} from "../../ui/responsive-dialog"

const BackgroundCommandDetails = lazy(
  () => importWithLocalPreloadRecovery(() => import("./BackgroundCommandDetails")),
  { export: "BackgroundCommandDetails" },
)

function CommandHeading(props: { status?: BackgroundCommandStatus | "ended" }) {
  const text = createUiText()
  const bindStatus = createStatusMotion(() => {
    const state = props.status
    if (!state) return
    if (state === "running" || state === "finishing") return "running"
    return state === "completed" ? "done" : "ended"
  })
  return (
    <div class="flex min-w-0 shrink-0 items-center gap-3 border-b border-border/70 px-4 py-3 pr-14 sm:px-5 sm:pr-14">
      <span ref={bindStatus} data-command-icon={props.status} class="grid size-9 shrink-0 place-items-center rounded-xl bg-muted text-muted-foreground" aria-hidden="true">
        <Switch fallback={<Terminal class="size-4" />}>
          <Match when={props.status === "completed"}><Check class="size-4 text-green-700 dark:text-green-400" /></Match>
          <Match when={props.status === "failed"}><CircleAlert class="size-4 text-destructive" /></Match>
          <Match when={props.status === "stopped"}><CircleStop class="size-4" /></Match>
        </Switch>
      </span>
      <ResponsiveDialogTitle class="min-w-0 leading-6 [overflow-wrap:anywhere]">
        {text("background_command_observation_title")}
      </ResponsiveDialogTitle>
      <ResponsiveDialogDescription class="sr-only">{text("background_command_observation_description")}</ResponsiveDialogDescription>
    </div>
  )
}

export function BackgroundCommandDialog(props: {
  reference: BackgroundCommandRef
  onClose: () => void
}) {
  const text = createUiText()
  const placeholder = (failed: boolean) => (
    <>
      <CommandHeading />
      <div class="min-w-0 px-4 py-4 sm:px-5">
        {failed
          ? <p role="alert">{text("could_not_load_content_1df3cf32", { v0: text("background_command_observation_title") })}</p>
          : <p role="status">{text("loading_4927a53b")}</p>}
      </div>
    </>
  )

  return (
    <ResponsiveDialog open onOpenChange={(open) => { if (!open) props.onClose() }}>
      <ResponsiveDialogContent class="overflow-hidden sm:max-w-lg" data-background-command-dialog="">
        <Errored fallback={() => placeholder(true)}>
          <Loading fallback={placeholder(false)}>
            <BackgroundCommandDetails heading={CommandHeading}
              read={signal => fetchBackgroundCommand(props.reference, signal)} />
          </Loading>
        </Errored>
      </ResponsiveDialogContent>
    </ResponsiveDialog>
  )
}
