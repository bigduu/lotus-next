import { For, Show } from "solid-js"
import { createUiText } from "../../shell/uiText"
import { ConfirmActionDialog } from "../../ui/confirm-action-dialog"
import type { createMessageActions } from "./createMessageActions"

// Preserve distinct paths even if they contain whitespace or direction overrides.
const visiblePath = (path: string) => JSON.stringify(path).slice(1, -1)
  .replace(/[\p{Cf}\u2028\u2029]/gu, (char) => "\\u{" + char.codePointAt(0)?.toString(16) + "}")

const fileLabel = {
  remove_created: "checkpoint_remove",
  restore_deleted: "checkpoint_recreate",
  restore_modified: "checkpoint_undo",
} as const

export function CheckpointDialog(props: { controller: ReturnType<typeof createMessageActions> }) {
  const text = createUiText()
  const busy = () => props.controller.restoringCheckpoint
  const allowed = () => props.controller.checkpointAllowed()
  return (
    <Show when={props.controller.checkpoint}>{(draft) => (
      <ConfirmActionDialog open title={text("checkpoint_revert")} description={text("checkpoint_description")}
        class="sm:max-w-lg" showCloseButton={false} focusCancelAfterBusy
        details={
          <div class="mt-3 max-h-[45dvh] space-y-3 overflow-y-auto text-sm [overflow-wrap:anywhere]">
            <blockquote class="line-clamp-3 rounded-md border bg-muted/50 px-3 py-2">
              {draft().target.text.trim().slice(0, 320) || text("message_delete_image_preview")}
            </blockquote>
            <Show when={draft().preview} fallback={!draft().error && <p role="status">{text("checkpoint_loading")}</p>}>
              {(preview) => <>
                <section>
                  <h3 class="font-medium">{text("checkpoint_messages", { count: preview().messages_removed })}</h3>
                  <ul class="mt-1 space-y-1 text-muted-foreground">
                    <For each={preview().later_messages}>{(row) =>
                      <li><strong>{text(row.role === "assistant" ? "checkpoint_assistant" : "checkpoint_user")}</strong> {row.excerpt || row.message_id}</li>
                    }</For>
                  </ul>
                </section>
                <section>
                  <h3 class="font-medium">{text("checkpoint_files", { count: preview().files.length })}</h3>
                  <ul class="mt-1 space-y-1">
                    <For each={preview().files}>{(file) =>
                      <li>{text(fileLabel[file.action])} <code dir="ltr" class="whitespace-break-spaces [unicode-bidi:isolate]">{visiblePath(file.path)}</code></li>
                    }</For>
                  </ul>
                </section>
              </>}
            </Show>
          </div>
        }
        confirmLabel={busy() || allowed() ? text("checkpoint_revert") : undefined}
        error={draft().error ?? (draft().preview && !busy() && !allowed() ? text("checkpoint_unavailable") : null)}
        processingLabel={text("checkpoint_pending")} busy={busy()}
        onCloseAutoFocus={(event) => event.preventDefault()}
        onClose={props.controller.cancelCheckpoint} onConfirm={() => { void props.controller.confirmCheckpoint() }} />
    )}</Show>
  )
}
