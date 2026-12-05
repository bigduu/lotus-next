import { CloudOff, RefreshCw } from "@lucide/solid"
import { createEffect, createMemo, createSignal, Show } from "solid-js"
import { cn } from "@/lib/utils"
import { subscribeAgent } from "@services/chat/v2Stream"
import { appStore } from "@shared/store/appStore/state"
import { createUiLocale, createUiText } from "../../shell/uiText"
import { createStoreSelector } from "../../state/createStoreSelector"

type ConnectionWait = { state: "waiting" | "retrying" | "unconfirmed"; retryAt?: string }

export function createProviderConnection(scope: () => { id: string; createdAtExact?: string } | undefined) {
  const availability = createStoreSelector(appStore, (state) => state.agentAvailability)
  const scopeKey = createMemo(() => {
    const session = scope()
    return session ? JSON.stringify([session.id, session.createdAtExact]) : ""
  })
  const [observation, setObservation] = createSignal<{ runId: string; retryAt: string | null }>()
  const [unconfirmed, setUnconfirmed] = createSignal(false)
  const [attempting, setAttempting] = createSignal(false)

  createEffect(availability, (available) => {
    if (available === false) setUnconfirmed(true)
  })

  createEffect(scopeKey, (key) => {
    setObservation(undefined)
    setUnconfirmed(availability() === false)
    const sessionId = scope()?.id
    if (!key || !sessionId) return
    let runId: string | undefined
    let active = true
    const subscription = subscribeAgent(sessionId, {
      onAgentObservationGap: () => {
        runId = undefined
        setUnconfirmed(true)
      },
    }, (event) => {
      if (event.type === "execution_started" && event.session_id === sessionId && event.run_id) {
        if (observation()?.runId !== event.run_id) setObservation(undefined)
        runId = event.run_id
      } else if (event.type === "upstream_connection_retry" && runId && event.run_id === runId) {
        if (event.waiting === false) {
          setObservation(undefined)
        } else if (event.waiting === true && (event.retry_at === null
          || typeof event.retry_at === "string" && Number.isFinite(Date.parse(event.retry_at)))) {
          setObservation({ runId, retryAt: event.retry_at })
        } else {
          return
        }
        setUnconfirmed(availability() === false)
      } else if ((!event.run_id || event.run_id === runId)
        && (event.type === "complete" || event.type === "error" || event.type === "cancelled")) {
        runId = undefined
        setObservation(undefined)
      }
    })
    void subscription.promise.then(() => { if (active) setObservation(undefined) })
    return () => {
      active = false
      subscription.close()
    }
  })

  createEffect(() => observation()?.retryAt, (at) => {
    setAttempting(false)
    if (!at) return
    const delay = Date.parse(at) - Date.now()
    if (delay <= 0) {
      setAttempting(true)
      return
    }
    const timer = setTimeout(() => setAttempting(true), Math.min(delay, 2147483647))
    return () => clearTimeout(timer)
  })

  return createMemo<ConnectionWait | undefined>(() => {
    const wait = observation()
    if (!wait) return undefined
    if (unconfirmed()) return { state: "unconfirmed" }
    if (attempting()) return { state: "retrying" }
    return { state: "waiting", retryAt: wait.retryAt ?? undefined }
  })
}

const label = {
  unconfirmed: "provider_connection_unconfirmed",
  waiting: "provider_connection_waiting",
  retrying: "provider_connection_retrying",
} as const

export function ProviderConnectionStatus(props: { wait: ConnectionWait }) {
  const text = createUiText()
  const locale = createUiLocale()
  const clock = createMemo(() => new Intl.DateTimeFormat(locale(), { timeStyle: "medium" }))

  return (
    <div role="status" data-provider-connection-status=""
      class="flex w-fit max-w-full items-center gap-3 rounded-xl border border-border/70 bg-card px-3 py-2.5">
      <span class={cn("grid size-8 shrink-0 place-items-center rounded-lg",
        props.wait.state === "unconfirmed" ? "bg-muted text-muted-foreground" : "bg-amber-500/10 text-amber-700 dark:text-amber-300")} aria-hidden="true">
        <Show when={props.wait.state !== "unconfirmed"} fallback={<CloudOff class="size-4" />}>
          <RefreshCw class={cn("size-4", props.wait.state === "retrying" && "motion-safe:animate-spin")} />
        </Show>
      </span>
      <div class="min-w-0 [overflow-wrap:anywhere]">
        <p class="text-sm font-medium">{text(label[props.wait.state])}</p>
        <Show when={props.wait.retryAt}>{(at) => (
          <p class="mt-0.5 text-xs text-muted-foreground">{text("provider_connection_next_retry", { time: clock().format(Date.parse(at())) })}</p>
        )}</Show>
      </div>
    </div>
  )
}
