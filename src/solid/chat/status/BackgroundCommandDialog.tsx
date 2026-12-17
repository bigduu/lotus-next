import { Check, ChevronRight, CircleAlert, CircleStop, Terminal } from "@lucide/solid"
import { createEffect, createMemo, createSignal, For, Match, Show, Switch } from "solid-js"
import { fetchBackgroundCommand, type BackgroundCommandInvocation, type BackgroundCommandRef, type BackgroundCommandSnapshot, type BackgroundCommandStatus } from "@services/chat/backgroundCommand"
import { isApiError } from "@services/api"
import { cn } from "@/lib/utils"
import { appStore } from "@shared/store/appStore/state"
import { createStoreSelector } from "../../state/createStoreSelector"
import { createStatusMotion } from "../../ui/statusMotion"
import { createUiLocale, createUiText } from "../../shell/uiText"
import {
  ResponsiveDialog, ResponsiveDialogContent, ResponsiveDialogDescription, ResponsiveDialogTitle,
} from "../../ui/responsive-dialog"

const label = {
  running: "background_command_observation_running",
  finishing: "background_command_observation_finishing",
  completed: "background_command_observation_completed",
  failed: "background_command_observation_failed",
  stopped: "background_command_observation_stopped",
  unconfirmed: "background_command_observation_unconfirmed",
} as const satisfies Record<BackgroundCommandStatus, string>

export function BackgroundCommandDialog(props: {
  reference: BackgroundCommandRef
  onClose: () => void
}) {
  const text = createUiText()
  const locale = createUiLocale()
  const availability = createStoreSelector(appStore, (state) => state.agentAvailability)
  const [snapshot, setSnapshot] = createSignal<BackgroundCommandSnapshot>()
  const [invocation, setInvocation] = createSignal<BackgroundCommandInvocation>()
  const [unconfirmed, setUnconfirmed] = createSignal(false)
  // Output refreshes share one status. A lost observation breaks continuity.
  const status = createMemo(() => {
    const current = snapshot()
    if (!current || unconfirmed() || current.status === "unconfirmed") return
    if (current.status === "completed" && (current.exitCode !== 0 || current.error)) return "ended"
    return current.status
  })
  const bindStatus = createStatusMotion(() => {
    const state = status()
    if (!state) return
    if (state === "running" || state === "finishing") return "running"
    return state === "completed" ? "done" : "ended"
  })
  const dateFormat = createMemo(() => new Intl.DateTimeFormat(locale(), { dateStyle: "short", timeStyle: "medium" }))
  const timestamps = createMemo(() => {
    const snapshotValue = snapshot()
    return [
      { label: "background_command_observation_confirmed_at", at: snapshotValue?.status === "unconfirmed" ? null : snapshotValue?.observedAt },
      { label: "background_command_observation_output_at", at: snapshotValue?.lastOutputAt },
      { label: "background_command_observation_finished_at", at: snapshotValue?.finishedAt },
    ] as const
  })

  createEffect(availability, (available) => {
    if (available === false) {
      setUnconfirmed(true)
      return
    }
    const lifetime = new AbortController()
    let timer: ReturnType<typeof setTimeout> | undefined
    const refresh = async () => {
      let retryDelay = 4000
      try {
        const current = await fetchBackgroundCommand(props.reference, lifetime.signal)
        if (lifetime.signal.aborted) return
        const details = current.invocation
        if (details) setInvocation((previous) => previous ?? details)
        if (current.status === "unconfirmed") {
          if (current.output || current.error) {
            setSnapshot((previous) => current.output || !previous?.output ? current : {
              ...current,
              output: previous.output,
              outputTruncated: previous.outputTruncated,
              lastOutputAt: previous.lastOutputAt,
            })
          }
          setUnconfirmed(true)
        } else {
          setSnapshot(current)
          setUnconfirmed(false)
          if (current.status !== "running" && current.status !== "finishing") return
          retryDelay = 2000
        }
      } catch (error) {
        if (lifetime.signal.aborted) return
        setUnconfirmed(true)
        if (isApiError(error) && [401, 403, 404, 410].includes(error.status)) return
      }
      timer = setTimeout(refresh, retryDelay)
    }
    void refresh()
    return () => {
      lifetime.abort()
      clearTimeout(timer)
    }
  })

  return (
    <ResponsiveDialog open onOpenChange={(open) => { if (!open) props.onClose() }}>
      <ResponsiveDialogContent class="overflow-hidden sm:max-w-lg" data-background-command-dialog="">
        <div class="flex min-w-0 shrink-0 items-center gap-3 border-b border-border/70 px-4 py-3 pr-14 sm:px-5 sm:pr-14">
          <span ref={bindStatus} data-command-icon={status()} class="grid size-9 shrink-0 place-items-center rounded-xl bg-muted text-muted-foreground" aria-hidden="true">
            <Switch fallback={<Terminal class="size-4" />}>
              <Match when={status() === "completed"}><Check class="size-4 text-green-700 dark:text-green-400" /></Match>
              <Match when={status() === "failed"}><CircleAlert class="size-4 text-destructive" /></Match>
              <Match when={status() === "stopped"}><CircleStop class="size-4" /></Match>
            </Switch>
          </span>
          <ResponsiveDialogTitle class="min-w-0 leading-6 [overflow-wrap:anywhere]">
            {text("background_command_observation_title")}
          </ResponsiveDialogTitle>
          <ResponsiveDialogDescription class="sr-only">{text("background_command_observation_description")}</ResponsiveDialogDescription>
        </div>
        <div class="grid min-h-0 min-w-0 gap-4 overflow-y-auto overscroll-contain px-4 py-4 sm:px-5">
          <Show when={snapshot()} fallback={
            <p role="status" class="rounded-xl bg-muted/50 px-3 py-3 text-sm text-muted-foreground">
              {text(unconfirmed() ? label.unconfirmed : "background_command_observation_loading")}
            </p>
          }>{(current) => (
            <div class={cn("min-w-0 rounded-xl border px-3 py-2.5",
              current().status === "failed" ? "border-destructive/20 bg-destructive/5" : "border-border/70 bg-muted/40")}>
              <div role="status" class="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm [overflow-wrap:anywhere]">
                <span class={cn("inline-flex min-w-0 items-center gap-1.5 font-semibold",
                  current().status === "failed" && "text-destructive")}>
                  <Show when={current().status === "failed"}><CircleAlert class="size-4 shrink-0" aria-hidden="true" /></Show>
                  <span class="min-w-0">{text(label[current().status])}</span>
                </span>
                <Show when={current().exitCode !== null}>
                  <span class="text-muted-foreground">{text("background_command_observation_exit", { code: current().exitCode ?? "" })}</span>
                </Show>
                <Show when={unconfirmed() && current().status !== "unconfirmed"}>
                  <span class="basis-full text-xs text-muted-foreground">{text("background_command_observation_cached")}</span>
                </Show>
              </div>
              <Show when={current().error && current().error !== current().output}>
                <p class="mt-2 whitespace-pre-wrap text-sm text-destructive [overflow-wrap:anywhere]">{current().error}</p>
              </Show>
            </div>
          )}</Show>
          <Show when={invocation()}>{(details) => (
            <div class="grid min-w-0 gap-2">
              <p class="text-xs font-medium text-muted-foreground">{text("background_command_invocation")}</p>
              <pre tabindex={0} aria-label={text("background_command_invocation")}
                data-background-command-invocation=""
                class="max-h-[24dvh] min-w-0 overflow-auto overscroll-contain whitespace-pre-wrap rounded-xl border border-border/70 bg-muted/60 px-3 py-2.5 text-xs leading-relaxed outline-offset-2 [overflow-wrap:anywhere]">{details().command}</pre>
              <Show when={details().summary.kind === "script" && !details().script}>
                <p class="text-xs text-muted-foreground">{text("background_command_script_unrecorded")}</p>
              </Show>
            </div>
          )}</Show>
          <Show when={invocation()?.script}>{(script) => (
            <details class="group min-w-0 rounded-xl border border-border/70">
              <summary class="flex min-h-10 cursor-pointer list-none items-center gap-2 rounded-xl px-3 py-2 text-sm font-medium focus-visible:outline-2 focus-visible:outline-ring [&::-webkit-details-marker]:hidden">
                <ChevronRight class="file-disclosure size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
                {text("background_command_script_source")}
              </summary>
              <div class="grid min-w-0 gap-2 px-3 pb-3">
                <p class="text-xs text-muted-foreground">{text("background_command_script_capture")}</p>
                <Show when={script().path}>{(path) => (
                  <p class="font-mono text-xs text-muted-foreground [overflow-wrap:anywhere]">{path()}</p>
                )}</Show>
                <pre tabindex={0} aria-label={text("background_command_script_source")} data-background-command-script=""
                  class="max-h-[35dvh] min-w-0 overflow-auto overscroll-contain whitespace-pre-wrap rounded-lg bg-muted/60 p-2.5 text-xs leading-relaxed outline-offset-2 [overflow-wrap:anywhere]">{script().content}</pre>
                <Show when={script().truncated}>
                  <p class="text-xs text-muted-foreground">{text("background_command_script_truncated")}</p>
                </Show>
              </div>
            </details>
          )}</Show>
          <Show when={snapshot()}>{(current) => (
            <div class="grid min-w-0 gap-2">
              <p class="text-xs font-medium text-muted-foreground">{text("background_command_observation_output")}</p>
              <Show when={current().output} fallback={
                <p class="rounded-xl border border-border/70 px-3 py-2.5 text-sm text-muted-foreground">
                  {text("background_command_observation_no_output")}
                </p>
              }>{(output) => (
                <pre tabindex={0} aria-label={text("background_command_observation_output")}
                  data-background-command-output=""
                  class="max-h-[40dvh] min-w-0 overflow-auto overscroll-contain whitespace-pre-wrap rounded-xl border border-border/70 bg-muted/60 px-3 py-2.5 text-xs leading-relaxed outline-offset-2 [overflow-wrap:anywhere]">{output()}</pre>
              )}</Show>
              <Show when={current().outputTruncated}>
                <p class="text-xs text-muted-foreground">{text("background_command_observation_truncated")}</p>
              </Show>
            </div>
          )}</Show>
          <Show when={snapshot()}>
            <dl class="grid min-w-0 gap-1.5 border-t border-border/70 pt-3 text-xs text-muted-foreground">
              <For each={timestamps()}>{(entry) => (
                <Show when={entry.at}>{(at) => (
                  <div class="flex min-w-0 flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5">
                    <dt>{text(entry.label)}</dt>
                    <dd class="min-w-0 tabular-nums [overflow-wrap:anywhere]">
                      <time datetime={at()}>{dateFormat().format(Date.parse(at()))}</time>
                    </dd>
                  </div>
                )}</Show>
              )}</For>
            </dl>
          </Show>
        </div>
      </ResponsiveDialogContent>
    </ResponsiveDialog>
  )
}
