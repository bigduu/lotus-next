import { cleanup, computed, effect, signal, Text, View } from "nsh"
import { Button } from "../lotus-kit"
import { createPreviewRequest, readImagePreview } from "../../src/services/masking/preview"
import type { ImageRequestStatus } from "../../src/services/chat/executionEvidence"
import type { Conversation } from "./conversation"
import { maskingHost } from "./MaskingHost"
import { held, maskRoles, mt, sampleTooLong } from "./MaskingLabels"
import { text } from "./preferences"
import { watchAuthorization } from "./Transport"

const leg = (value: ImageRequestStatus["vision"]) =>
  text(value === "not_attempted" ? "image_leg_none" : `image_leg_${value}`)
function route(status?: ImageRequestStatus) {
  return status ? mt("image_recent_route", { chat: leg(status.chat), vision: leg(status.vision) }) : ""
}

type Checked = NonNullable<ReturnType<typeof readImagePreview>>
function evidence(result: Checked) {
  const parts = []
  if (result.hold) parts.push(held(result.hold, true, result.strict))
  else if (result.checked) {
    parts.push(result.replacements ? mt("mask_checked", { n: result.replacements }) : text("mask_no_replacements"))
    if (result.warned) parts.push(text("image_check_warning"))
  }
  parts.push(mt("mask_revision", { n: result.revision }), maskRoles(result.roles))
  return parts.join("\n")
}

// The fallback for a structured text-only rejection can be active even
// when an older session detail did not declare a local transport.
type PhotoChat = Conversation & { photoOffer?: () => boolean }
const available = (c: PhotoChat) => !c.localText?.() && !c.photoOffer?.() && !c.connecting?.() &&
  !!c.owner?.() && !!c.base?.()

export function ImagePrivacy(props: { chat: PhotoChat }) {
  const c = props.chat
  // Only a successful connection publishes a new capability list. Toggling
  // Quick, changing attachments or failing to reconnect cannot adopt a login
  // from another window. Close the check while retaining the staged files.
  const visit = computed(() => {
    const base = c.base?.()
    if (!base || !c.owner?.()) return
    c.capabilities?.()
    return watchAuthorization(base)
  })
  return (
    <If when={visit()?.() && available(c)}>
      <If when={!!c.imageRequestStatus?.()}>
        <Text testID="image-request-status" class="px-2 text-xs text-muted-foreground">
          {route(c.imageRequestStatus?.())}
        </Text>
      </If>
      <If when={c.images.items().length > 0 && !c.busy()}>
        <Each of={[c.base()]} key={base => base}>{base => <PhotoCheck chat={c} base={base()} />}</Each>
      </If>
    </If>
  )
}

function PhotoCheck(props: { chat: PhotoChat; base: string }) {
  const c = props.chat, base = props.base
  const state = signal<Checked | "checking" | "failed" | undefined>(undefined)
  const request = createPreviewRequest(c.base)
  const tooLong = computed(() => sampleTooLong(c.draft()))
  const snapshot = computed(() => ({
    message: c.draft(), session: c.selected(), birth: c.info?.()?.birth, files: c.images.items(),
  }))
  let live = true
  const allowed = () => live && available(c) && !c.busy() &&
    c.base() === base && c.images.items().length > 0 && (c.canPreviewImages?.() ?? true)
  const host = maskingHost(base, allowed)
  cleanup(() => { live = false; request.reset() })
  effect(() => {
    snapshot()
    request.reset()
    state.set(undefined)
  })
  const result = () => {
    const value = state()
    return typeof value === "object" && host.current() ? value : undefined
  }
  function check() {
    if (!allowed() || tooLong() || state() === "checking") return
    const captured = snapshot()
    state.set("checking")
    void request.run(
      signal => host.preview({ version: 2, text: captured.message, has_media: true }, signal),
      data => {
        if (live && captured === snapshot())
          state.set((host.current() && readImagePreview(data, captured.message)) || "failed")
      },
    )
  }
  return (
    <View class="gap-1 px-2 py-1">
      <View class="flex-row items-center gap-2">
        <Text class="min-w-0 flex-1 text-xs text-muted-foreground">
          {text("image_pixels_unchecked") + " · " + text(result()?.checked ? "mask_text_checked" : "image_message_unchecked")}
        </Text>
        <Button compact id="image-privacy-check" label={text(state() === "checking" ? "mask_checking" : "mask_check")}
          disabled={tooLong() || state() === "checking"} onPress={check} />
      </View>
      <Text class="text-xs text-muted-foreground">
        {tooLong() ? text("image_check_limit") : mt("image_check_scope", { host: base })}
      </Text>
      <If when={state() === "failed"}><Text class="text-xs text-destructive">{text("mask_check_failed")}</Text></If>
      <If when={!!result()}>
        <Text testID="image-privacy-result" class="text-xs text-foreground">{result() ? evidence(result()!) : ""}</Text>
      </If>
    </View>
  )
}
