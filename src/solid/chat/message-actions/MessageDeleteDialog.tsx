import { createMemo, Show } from "solid-js"
import { createUiText } from "../../shell/uiText"
import { ConfirmActionDialog } from "../../ui/confirm-action-dialog"
import type { createMessageActions } from "./createMessageActions"

const previewLength = 160

export function MessageDeleteDialog(props: { controller: ReturnType<typeof createMessageActions> }) {
  const text = createUiText()
  const busy = () => props.controller.deletingMessage
  return (
    <Show when={props.controller.deleteConfirmation}>{(draft) => {
      const allowed = () => props.controller.allows("delete", draft().target)
      const preview = createMemo(() => {
        const characters = Array.from(draft().target.text.trim().slice(0, (previewLength + 1) * 2))
        return characters.length > previewLength ? characters.slice(0, previewLength).join("") + "…" : characters.join("")
      })
      return (
        <ConfirmActionDialog open title={text("message_delete_title")} description={text("message_delete_description")}
          class="sm:pb-4"
          details={
            <blockquote class="mt-3 line-clamp-4 rounded-md border bg-muted/50 px-3 py-2 text-sm [overflow-wrap:anywhere]">
              {preview() || text("message_delete_image_preview")}
            </blockquote>
          }
          confirmLabel={busy() || allowed() ? text(draft().failed ? "message_delete_retry" : "message_delete_confirm") : undefined}
          error={busy() ? null : !allowed() ? text("message_delete_unavailable") : draft().failed ? text("message_delete_failed") : null}
          processingLabel={text("message_delete_pending")} busy={busy()} showCloseButton={false} focusCancelAfterBusy
          onCloseAutoFocus={(event) => event.preventDefault()}
          onClose={props.controller.cancelDelete} onConfirm={() => { void props.controller.confirmDelete() }} />
      )
    }}</Show>
  )
}
