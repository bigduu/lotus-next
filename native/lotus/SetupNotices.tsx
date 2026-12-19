import { nativeText } from "./locales/native"
import { cleanup, lifecycle, signal, Text, View, wakeCount } from "nsh"
import { Button } from "../lotus-kit"
import { localMagpieOrigin, type MagpieHandoff } from "../../src/services/config/magpieProtocol"
import type { Conversation } from "./conversation"
import { magpieService } from "./ProviderMagpie"
import { loadSnapshot, supportsModelSetup } from "./ProviderAPI"
import { readSavedOrigin, saveOrigin } from "./SettingsConnection"
import { text } from "./preferences"

const requested = new WeakMap<Conversation, string>()
const dismissed = new WeakMap<Conversation, string>()
export function takeMagpieReview(chat: Conversation) {
  const origin = requested.get(chat)
  requested.delete(chat)
  return !!origin && origin === chat.base()
}

function noticeKey(value: MagpieHandoff) {
  const pending = value.available ? (value.reviewed ? "" : value.handoff_digest) : value.active_provider_instance_id
  return pending ? JSON.stringify([value.host_incarnation, value.available, pending]) : ""
}

function MagpieNotice(props: { chat: Conversation; origin: string }) {
  const c = props.chat,
    origin = props.origin
  const api = magpieService(origin)
  const notice = signal<MagpieHandoff | null>(null)
  const controller = new AbortController()
  let timer: ReturnType<typeof setTimeout> | undefined
  const current = () => !controller.signal.aborted && origin === c.base() && c.owner()
  cleanup(() => {
    controller.abort()
    clearTimeout(timer)
  })
  async function poll() {
    if (!current()) return
    try {
      const value = await api.review(AbortSignal.any([controller.signal, AbortSignal.timeout(10000)]))
      if (!current()) return
      const key = noticeKey(value)
      if (key !== dismissed.get(c)) dismissed.delete(c)
      notice.set(key && !dismissed.has(c) ? value : null)
    } catch (error) {
      if (!current()) return
      notice.set(null)
      if (error instanceof Error && error.message === text("magpie_not_available")) return
    }
    timer = setTimeout(poll, 15000)
  }
  void poll()
  const message = () => {
    const value = notice()
    return value?.available
      ? text("magpie_pending_notice").replace("{{v0}}", () => value.model)
      : text("magpie_pending_disconnect_notice")
  }
  return (
    <If when={!!notice()}>
      <View class="flex-row flex-wrap items-center gap-2 border-b border-border bg-card px-4 py-2">
        <Text class="min-w-0 flex-1 text-sm text-foreground">{message()}</Text>
        <Button
          id="magpie-open-review"
          compact
          label={text(notice()?.available ? "magpie_review" : "magpie_review_removal")}
          onPress={() => {
            if (!current() || !notice()) return
            // Only carry the navigation intent. Settings rechecks access and
            // obtains a fresh handoff before it enables any write.
            requested.set(c, origin)
            c.panel.set("providers")
          }}
        />
        <Button
          id="magpie-dismiss"
          compact
          label={text("magpie_pending_dismiss")}
          onPress={() => {
            if (notice()) dismissed.set(c, noticeKey(notice()!))
            notice.set(null)
          }}
        />
      </View>
    </If>
  )
}

function ModelNotice(props: { chat: Conversation; origin: string }) {
  let alive = true
  const show = signal(false)
  cleanup(() => {
    alive = false
  })
  void supportsModelSetup(props.origin)
    .then(async (supported) => {
      if (!alive || !supported) return
      const snapshot = await loadSnapshot(props.origin)
      if (alive && !snapshot.routes.chat.model) show.set(true)
    })
    .catch(() => {})
  return (
    <If when={show()}>
      <View class="flex-row items-center justify-center gap-3 px-4 py-2">
        <Text class="shrink text-sm text-muted-foreground">{text("model_setup_for_first_message")}</Text>
        <Button
          id="configure-first-model"
          label={text("model_setup_open")}
          onPress={() => props.chat.panel.set("providers")}
        />
      </View>
    </If>
  )
}

function ReconnectNotice(props: { chat: Conversation }) {
  const origin = signal("")
  let alive = true
  cleanup(() => {
    alive = false
  })
  void readSavedOrigin().then((value) => {
    if (alive) origin.set(value)
  })
  return (
    <If when={!!origin()}>
      <View class="flex-row items-center justify-center gap-2 px-4 py-2">
        <Text class="shrink truncate text-sm text-muted-foreground">{origin()}</Text>
        <Button
          id="signin-saved"
          compact
          label={nativeText("signInAgain")}
          onPress={() => {
            props.chat.address.set(origin())
            props.chat.panel.set("connection")
          }}
        />
        <Button
          id="forget-saved"
          compact
          label={nativeText("forgetAddress")}
          onPress={() =>
            void saveOrigin("")
              .then(() => origin.set(""))
              .catch(() => {})
          }
        />
      </View>
    </If>
  )
}

export function SetupNotices(props: { chat: Conversation }) {
  const c = props.chat
  return (
    <>
      <If when={!c.base() && !c.connecting()}>
        <ReconnectNotice chat={c} />
      </If>
      <Each of={c.owner() && c.base() ? [c.base()] : []} key={(origin) => origin}>
        {(origin) => (
          <>
            <If when={!c.selected() && !c.draftModel()}>
              <ModelNotice chat={c} origin={origin()} />
            </If>
            <If
              when={
                localMagpieOrigin(origin(), true) &&
                c.capabilities().includes("magpie.handoff.v1") &&
                lifecycle() !== "background"
              }
            >
              <Each of={[wakeCount()]} key={(value) => value}>
                {() => <MagpieNotice chat={c} origin={origin()} />}
              </Each>
            </If>
          </>
        )}
      </Each>
    </>
  )
}
