import { Show } from "solid-js"
import { copyText } from "@shared/utils/clipboard"
import { appStore } from "@shared/store/appStore/state"
import { Button } from "../ui/button"
import { createUiText } from "../shell/uiText"
import type { createDesktopDrafts } from "./createDesktopDrafts"

export function DesktopDraftNotice(props: {
  drafts: ReturnType<typeof createDesktopDrafts>
  scope: string
  draftKey: string
  canSave: boolean
  unsaved: boolean
  unconfirmed: boolean
  occupied: boolean
  busy: boolean
  onRestore: (key: string) => void
  onCheck: () => void
  onStartFresh: () => void
  onForget: () => void
}) {
  const text = createUiText()
  const entry = () => props.drafts.get(props.scope)
  const row = () => entry()?.row
  const attempt = () => row()?.attempt
  const check = () => Boolean(attempt() && !props.busy)
  const failed = () => entry()?.state === "failed"
  const busy = () => props.busy || Boolean(props.drafts.checking())
  const save = () => { void props.drafts.edit(props.scope, props.draftKey, appStore.getState().getInputState(props.draftKey), props.unconfirmed) }
  return <Show when={props.drafts.needsReview(props.scope)} fallback={<Show when={entry() || props.canSave}>
    <div class="mx-2 mb-1 flex flex-wrap items-center gap-x-2 text-xs text-muted-foreground">
      <Show when={entry()} fallback={
        <Button size="sm" variant="ghost" type="button" disabled={busy()} title={text("desktop_save_detail")}
          onClick={save}>
          {text("desktop_save")}
        </Button>
      }>
        <Show when={row()?.unconfirmed && !props.busy}>
          <span role="status">{text("desktop_uncertain")}</span>
        </Show>
        <Show when={check()}>
          <span role="status">{text("desktop_uncertain")}</span>
          <Button type="button" size="sm" disabled={busy()} onClick={props.onCheck}>{text("desktop_check")}</Button>
        </Show>
        <Show when={failed()}>
          <span role="alert">{text("desktop_save_failed")}</span>
          <Button type="button" size="sm" variant="outline" disabled={busy()}
            onClick={save}>
            {text("desktop_retry")}
          </Button>
          <Button type="button" size="sm" variant="ghost" onClick={() => { void copyText(row()?.content ?? "") }}>
            {text("desktop_copy")}
          </Button>
        </Show>
        <Show when={entry()?.state === "saving" || (entry()?.state === "saved" && entry()?.input && props.unsaved)}><span role="status">{text("desktop_saving")}</span></Show>
        <Show when={entry()?.state === "delete-failed"}><span role="alert">{text("desktop_delete_failed")}</span></Show>
        <Show when={!entry()?.input && !attempt() && props.occupied}><span>{text("desktop_occupied")}</span></Show>
        <Show when={!entry()?.input && (!attempt() || attempt()?.revision !== row()?.revision)}>
          <span class="max-w-60 truncate">{text("desktop_preview", { preview: row()?.content.slice(0, 50), count: row()?.attachments.length })}</span>
          <Button type="button" size="sm" variant="outline" disabled={busy() || props.occupied}
            onClick={() => props.onRestore(row()!.key)}>{text("desktop_restore")}</Button>
        </Show>
        <Show when={entry()?.input && !attempt() && !props.unsaved && entry()?.state === "saved"}>
          <span role="status">{text("desktop_saved")}</span>
        </Show>
        <Show when={entry()?.state !== "memory"}>
          <Button type="button" size="sm" variant="ghost" disabled={busy()}
            onClick={props.onForget}>{text("desktop_forget")}</Button>
        </Show>
      </Show>
    </div>
  </Show>}>
    <div class="mx-2 mb-1 flex flex-wrap items-center gap-x-2 text-xs text-muted-foreground">
      <span role="alert">{text(props.drafts.expired(props.scope) ? "desktop_expired" : "desktop_uncertain")}</span>
      <Show when={failed()}><span role="alert">{text("desktop_save_failed")}</span></Show>
      <Show when={entry()?.state === "delete-failed"}>
        <span role="alert">{text("desktop_delete_failed")}</span>
        <Button type="button" size="sm" variant="ghost" disabled={busy()} onClick={props.onForget}>{text("desktop_forget")}</Button>
      </Show>
      <Button type="button" size="sm" variant="outline" disabled={busy() || entry()?.state === "saving" || entry()?.state === "delete-failed"}
        onClick={props.onStartFresh}>{text("desktop_new_draft")}</Button>
    </div>
  </Show>
}
