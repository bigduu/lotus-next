import { MessageSquare } from "@lucide/solid"
import { createSignal, createUniqueId, Show } from "solid-js"
import { getErrorMessage, isApiError } from "@services/api"
import { cn } from "@/lib/utils"
import { SessionRunningIndicator } from "./SessionRunningIndicator"
import { createUiText } from "./uiText"

export function ProjectManagerEntry(props: {
  projectId: string
  sessionId?: string | null
  active: boolean
  unread: boolean
  running: boolean
  activityUnconfirmed?: boolean
  disabled: boolean
  onOpen: () => Promise<void>
}) {
  const text = createUiText()
  const statusId = createUniqueId()
  const [opening, setOpening] = createSignal(false)
  const [error, setError] = createSignal<string | null>(null)
  const status = () => opening() ? text("loading_4927a53b")
    : props.running ? text(props.activityUnconfirmed ? "session_activity_unconfirmed" : "running_1f0eb99b")
    : props.unread ? text("unread_messages_519491f4") : ""

  const open = async () => {
    if (props.disabled || opening()) return
    setOpening(true)
    setError(null)
    try {
      await props.onOpen()
    } catch (reason) {
      setError(isApiError(reason) && (reason.status === 404 || reason.status === 405)
        ? text("project_manager_unsupported") : getErrorMessage(reason))
    } finally {
      setOpening(false)
    }
  }

  return (
    <div class="mb-0.5 ms-3" data-sidebar-project-manager={props.projectId}>
      <button type="button" disabled={props.disabled} aria-disabled={opening() ? "true" : undefined}
        aria-busy={opening() ? "true" : undefined} aria-current={props.active ? "page" : undefined}
        aria-describedby={statusId} data-sidebar-session={props.sessionId ?? undefined}
        onClick={() => { void open() }}
        class={cn("flex w-full min-w-0 items-center gap-2.5 rounded-sm px-2.5 py-1.5 text-left text-sm outline-none hover:bg-sidebar-accent focus-visible:ring-2 focus-visible:ring-ring",
          props.active && "bg-sidebar-accent", (props.active || props.unread) && "font-semibold")}>
        {opening() || props.running
          ? <SessionRunningIndicator unconfirmed={!opening() && props.activityUnconfirmed} />
          : <MessageSquare aria-hidden="true" class="size-3.5 shrink-0 text-muted-foreground" />}
        <span class="min-w-0 flex-1 truncate">{text("project_manager_chat")}</span>
        <Show when={props.unread}><span aria-hidden="true" class="size-1.5 shrink-0 rounded-full bg-primary" /></Show>
      </button>
      <span id={statusId} class="sr-only">{status()}</span>
      <Show when={error()}>{(message) => <p role="alert" class="break-words px-2 pb-1 text-xs text-destructive">{message()}</p>}</Show>
    </div>
  )
}
