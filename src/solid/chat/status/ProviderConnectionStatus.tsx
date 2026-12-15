import { CloudOff, RefreshCw } from "@lucide/solid"
import { createEffect, createMemo, createSignal, Show } from "solid-js"
import { cn } from "@/lib/utils"
import { createUiLocale, createUiText } from "../../shell/uiText"

type ConnectionWait = { retryAt: string | null; unconfirmed: boolean }

const label = {
  unconfirmed: "provider_connection_unconfirmed",
  waiting: "provider_connection_waiting",
  retrying: "provider_connection_retrying",
} as const

export function ProviderConnectionStatus(props: { wait: ConnectionWait }) {
  const text = createUiText()
  const locale = createUiLocale()
  const [retrying, setRetrying] = createSignal(false)
  createEffect(() => props.wait.retryAt, (at) => {
    setRetrying(false)
    if (!at) return
    const target = Date.parse(at)
    let timer: ReturnType<typeof setTimeout>
    const tick = () => {
      const remaining = target - Date.now()
      if (remaining <= 0) setRetrying(true)
      else timer = setTimeout(tick, Math.min(remaining, 2_147_483_647))
    }
    tick()
    return () => clearTimeout(timer)
  })
  const state = () => props.wait.unconfirmed ? "unconfirmed" : retrying() ? "retrying" : "waiting"
  const clock = createMemo(() => new Intl.DateTimeFormat(locale(), { timeStyle: "medium" }))

  return (
    <div role="status" data-provider-connection-status=""
      class="flex w-fit max-w-full items-center gap-3 rounded-xl border border-border/70 bg-card px-3 py-2.5">
      <span class={cn("grid size-8 shrink-0 place-items-center rounded-lg",
        state() === "unconfirmed" ? "bg-muted text-muted-foreground" : "bg-amber-500/10 text-amber-700 dark:text-amber-300")} aria-hidden="true">
        <Show when={state() !== "unconfirmed"} fallback={<CloudOff class="size-4" />}>
          <RefreshCw class={cn("size-4", state() === "retrying" && "motion-safe:animate-spin")} />
        </Show>
      </span>
      <div class="min-w-0 [overflow-wrap:anywhere]">
        <p class="text-sm font-medium">{text(label[state()])}</p>
        <Show when={state() === "waiting" && props.wait.retryAt}>{(at) => (
          <p class="mt-0.5 text-xs text-muted-foreground">{text("provider_connection_next_retry", { time: clock().format(Date.parse(at())) })}</p>
        )}</Show>
      </div>
    </div>
  )
}
