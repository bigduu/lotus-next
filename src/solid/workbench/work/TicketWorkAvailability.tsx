import type { TicketAvailability } from "@services/tickets/availability"
import ListChecks from "@lucide/solid/icons/list-checks"
import RefreshCw from "@lucide/solid/icons/refresh-cw"
import { Show } from "solid-js"
import { createUiText } from "../../shell/uiText"

const title = {
  loading: "supervisor_work_loading", ready: "supervisor_work_tab", disabled: "supervisor_work_disabled",
  uninitialized: "supervisor_work_uninitialized", unbound: "supervisor_work_unbound", unsupported: "supervisor_work_unsupported",
  forbidden: "supervisor_work_forbidden", error: "supervisor_work_error",
} as const

const guidance = {
  disabled: "supervisor_work_disabled_guidance", uninitialized: "supervisor_work_uninitialized_guidance",
  unbound: "supervisor_work_unbound_guidance", unsupported: "supervisor_work_unsupported_guidance",
  forbidden: "supervisor_work_forbidden_guidance", error: "supervisor_work_error_guidance",
} as const

const reasons = {
  supervisor_mode_required: ["supervisor_work_mode_required", "supervisor_work_mode_guidance"],
  supervisor_identity_mismatch: ["supervisor_work_identity_mismatch", "supervisor_work_identity_guidance"],
  scope_binding_mismatch: ["supervisor_work_binding_mismatch", "supervisor_work_binding_guidance"],
  scope_requires_recovery: ["supervisor_work_requires_recovery", "supervisor_work_recovery_guidance"],
  scope_io_error: ["supervisor_work_storage_error", "supervisor_work_storage_guidance"],
} as const

export function TicketWorkAvailability(props: {
  availability: TicketAvailability
  refreshing: boolean
  canRefresh: boolean
  onRefresh: () => void
  canInitialize?: boolean
  initializing?: boolean
  initializationError?: string | null
  onInitialize?: () => void
  onConfigureModel?: () => void
  onManageProjects?: (opener: HTMLButtonElement) => void
}) {
  const text = createUiText()
  const kind = () => props.availability.kind
  const reason = () => {
    const code = props.availability.reasonCode
    if (code === "scope_uninitialized") {
      return ["supervisor_work_uninitialized", props.availability.initialization
        ? "supervisor_work_initialize_guidance" : "supervisor_work_uninitialized_waiting"] as const
    }
    return code && Object.hasOwn(reasons, code) ? reasons[code as keyof typeof reasons] : undefined
  }
  const body = () => {
    const current = kind()
    return current === "loading" || current === "ready" ? undefined : reason()?.[1] ?? guidance[current]
  }
  const primary = "rounded-lg bg-primary px-3 py-2 font-medium text-primary-foreground hover:bg-primary/90 disabled:opacity-50"
  return <section data-testid="ticket-work-availability" class="w-full min-w-0 overflow-y-auto p-4 text-sm [overflow-wrap:anywhere]">
    <div class="mx-auto max-w-xl space-y-3 rounded-xl border bg-card p-4 leading-relaxed">
      <div class="flex items-center gap-3">
        <span class="grid size-9 shrink-0 place-items-center rounded-xl bg-primary/10 text-primary"><ListChecks class="size-5" aria-hidden="true" /></span>
        <p role={kind() === "error" || kind() === "forbidden" ? "alert" : "status"} class="font-semibold">{text(reason()?.[0] ?? title[kind()])}</p>
      </div>
      <Show when={body()}>{(message) => <p class="text-muted-foreground">{text(message())}</p>}</Show>
      <Show when={kind() === "uninitialized" && props.onConfigureModel}>
        <button type="button" class={primary} onClick={() => props.onConfigureModel?.()}>
          {text("model_setup_open")}
        </button>
      </Show>
      <Show when={kind() === "uninitialized" && props.onManageProjects && !props.onConfigureModel}>
        <p class="text-muted-foreground">{text("work_workspace_setup")}</p>
        <button type="button" class={primary} onClick={(event) => props.onManageProjects?.(event.currentTarget)}>
          {text("manage_projects_302f96cf")}
        </button>
      </Show>
      <Show when={props.initializationError}><p role="alert" class="text-destructive">{props.initializationError}</p></Show>
      <Show when={props.availability.initialization && props.onInitialize}>
        <button type="button" disabled={!props.canInitialize || props.initializing || props.refreshing} onClick={() => props.onInitialize?.()} class={primary}>
          {text(props.initializing ? "supervisor_work_initializing" : "supervisor_work_initialize")}
        </button>
      </Show>
      <Show when={props.availability.detail}>
        <details class="text-xs text-muted-foreground">
          <summary class="cursor-pointer">{text("supervisor_work_service_detail")}</summary>
          <p class="mt-2 whitespace-pre-wrap break-words">{props.availability.detail}</p>
        </details>
      </Show>
      <Show when={kind() !== "loading"}>
        <button type="button" disabled={props.refreshing || props.initializing || !props.canRefresh} onClick={() => props.onRefresh()} class="flex items-center gap-2 rounded-lg border px-3 py-2 hover:bg-muted disabled:opacity-50">
          <RefreshCw class="size-4" aria-hidden="true" />
          {text(props.refreshing ? "supervisor_work_loading" : "supervisor_work_retry")}
        </button>
      </Show>
    </div>
  </section>
}
