import { CircleHelp, LoaderCircle } from "@lucide/solid"
import { Show } from "solid-js"
import { createUiText } from "./uiText"

export function SessionRunningIndicator(props: { unconfirmed?: boolean }) {
  const text = createUiText()
  return (
    <span data-session-running={props.unconfirmed ? undefined : ""}
      data-session-activity-unconfirmed={props.unconfirmed ? "" : undefined}
      title={props.unconfirmed ? text("session_activity_unconfirmed") : undefined}
      aria-hidden="true" class="inline-flex size-3.5 shrink-0 text-muted-foreground">
      <Show when={props.unconfirmed} fallback={<LoaderCircle class="size-full motion-safe:animate-spin" />}>
        <CircleHelp class="size-full" />
      </Show>
    </span>
  )
}
