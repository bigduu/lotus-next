import { For, Show } from "solid-js"
import { ConfirmActionDialog } from "../ui/confirm-action-dialog"
import type { SessionDeletion } from "./createSessionDeletion"
import { createUiText } from "./uiText"

export function SessionDeletionDialog(props: { deletion: SessionDeletion }) {
  const text = createUiText()
  return (
    <Show when={props.deletion.confirmation()}>{(request) => (
      <ConfirmActionDialog open title={text(request().batch ? "session_delete_selected_title" : "delete_session_d51250d1")}
        class="sm:pb-4"
        description={request().batch ? text("session_delete_selected_description")
          : text("delete_session_description", { title: request().targets[0].title })}
        details={request().batch && <>
          <Show when={request().removed > 0}>
            <p role="status" class="mt-3 text-sm">{text("session_delete_batch_removed", { count: request().removed })}</p>
          </Show>
          <ul aria-label={text("session_delete_confirmed_targets")} class="mt-3 max-h-[40dvh] space-y-2 overflow-y-auto">
            <For each={request().targets}>{(target) => (
              <li class="py-2">
                <p class="break-words text-sm font-medium">{target.title || text("new_session_c57c30bc")}</p>
                <p class="break-all font-mono text-xs text-muted-foreground">{target.id}</p>
                <Show when={request().failures.get(target.id)?.message}>
                  {(failure) => <p role="alert" class="mt-1 break-words text-xs text-destructive">{failure()}</p>}
                </Show>
              </li>
            )}</For>
          </ul>
        </>}
        confirmLabel={props.deletion.busy() || props.deletion.canConfirm()
          ? text(request().failures.size > 0 ? "session_delete_retry"
            : request().batch ? "delete_2f9daa82" : "delete_session_d51250d1") : undefined}
        cancelLabel={request().failures.size > 0 ? text("close_3fd47edc") : undefined}
        error={request().batch ? null : request().failures.get(request().targets[0].id)?.message}
        showCloseButton={false} busy={props.deletion.busy()} onClose={props.deletion.close}
        onConfirm={() => { void props.deletion.confirm() }} />
    )}</Show>
  )
}
