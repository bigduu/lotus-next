import { createEffect, createMemo, createSignal, onSettled, Show } from "solid-js"
import { getBackendHost, getBackendStorageScope } from "@services/api"
import type { ImageRequestStatus } from "@services/chat/AgentService"
import { serviceFactory } from "@services/common/ServiceFactory"
import { createPreviewRequest, readImagePreview } from "../settings/masking/preview"
import { createUiText } from "../shell/uiText"

const legLabels = {
  held: "image_leg_held", not_attempted: "image_leg_none", failed: "image_leg_failed",
  attempted: "image_leg_attempted", unknown: "image_leg_unknown",
} as const

export function ImageRouteStatus(props: { status: ImageRequestStatus }) {
  const text = createUiText()
  return <p role="status" class="mx-2 mb-1 text-xs text-muted-foreground" data-image-route="">
    {text("image_recent_route", { chat: text(legLabels[props.status.chat]), vision: text(legLabels[props.status.vision]) })}
  </p>
}

type Checked = NonNullable<ReturnType<typeof readImagePreview>>

export function ImagePrivacy(props: { message: string; session: string; revision?: number; attachments: readonly unknown[] }) {
  const text = createUiText()
  const scope = getBackendStorageScope()
  const request = createPreviewRequest(getBackendStorageScope)
  const [state, setState] = createSignal<Checked | "checking" | "failed">()
  const draft = createMemo(() => [props.session, props.revision, props.attachments, props.message] as const)
  const tooLong = createMemo(() => new TextEncoder().encode(props.message).length > 4096)
  const result = () => {
    const value = state()
    return typeof value === "object" && getBackendStorageScope() === scope ? value : undefined
  }
  createEffect(draft, () => {
    request.reset()
    setState(undefined)
  })
  onSettled(() => () => request.reset())

  const check = () => {
    if (tooLong() || state() === "checking" || getBackendStorageScope() !== scope) return
    const snapshot = draft()
    const message = props.message
    setState("checking")
    void request.run(
      (signal) => serviceFactory.previewPresetPolicy({ text: message, has_media: true }, signal),
      (response) => {
        if (snapshot === draft()) setState(readImagePreview(response, message) ?? "failed")
      },
    )
  }

  return <details class="mx-2 mb-1 max-h-[24dvh] overflow-y-auto break-words text-xs text-muted-foreground" data-image-privacy="">
    <summary class="cursor-pointer py-1">{text("image_pixels_unchecked")} · {text(result()?.checked ? "mask_text_checked" : "image_message_unchecked")}</summary>
    <p>{text("image_check_scope", { host: getBackendHost() })}</p>
    <button type="button" class="min-h-9 font-medium text-primary disabled:opacity-50" disabled={tooLong()} aria-disabled={tooLong() || state() === "checking" ? "true" : "false"}
      onClick={check}>{text(state() === "checking" ? "mask_checking" : "mask_check")}</button>
    <div role="status" aria-live="polite">
      <Show when={tooLong()}>{text("image_check_limit")}</Show>
      <Show when={state() === "failed"}>{text("mask_check_failed")}</Show>
      <Show when={result()}>{(preview) => <>
        <Show when={preview().hold} fallback={
          <Show when={preview().checked}>
            <p>{preview().replacements ? text("mask_checked", { n: preview().replacements }) : text("mask_no_replacements")}</p>
            <Show when={preview().warned}><p>{text("image_check_warning")}</p></Show>
          </Show>
        }>
          <p class="font-medium text-foreground">{text(preview().strict ? "mask_held" : "mask_text_hold_with_image")}</p>
          <Show when={preview().hold === "unchecked_media"}><p>{text("mask_held_media")}</p></Show>
        </Show>
        <p>{text("mask_revision", { n: preview().revision })}</p>
        <p>{text("mask_chat_default", { model: preview().roles?.chat ?? text("mask_target_unknown") })}</p>
        <p>{text("mask_vision_default", { model: preview().roles?.vision ?? text("mask_target_unknown") })}</p>
        <p>{text("mask_role_hint")}</p>
      </>}</Show>
    </div>
  </details>
}
