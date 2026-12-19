import { cleanup, signal, Text, View } from "nsh"
import { Input, Switch } from "nsh/base"
import {
  createMagpieHandoff,
  localMagpieOrigin,
  MAGPIE_PROTOCOLS,
  magpieOutputCap,
  magpieProtocol,
  type MagpieHandoff,
  type MagpieProtocol,
  type MagpieReceipt,
  type MagpieApply,
  type MagpieDisconnect,
} from "../../src/services/config/magpieProtocol"
import { sendRequest } from "./Transport"
import { ensure, loadSnapshot, SettingError, type Snapshot } from "./ProviderAPI"
import { text } from "./preferences"
import { SelectField } from "./SelectField"
import { settingsCard, settingsField } from "./settingsStyle"
import { Button, Modal } from "./ui"

const labels: Record<MagpieProtocol, string> = {
  chat: "OpenAI Chat Completions",
  responses: "OpenAI Responses",
  anthropic: "Anthropic Messages",
  gemini: "Gemini GenerateContent",
}
type Decision = { apply: MagpieApply; model: string; description: string } | { disconnect: MagpieDisconnect }
function service(base: string) {
  async function request(path: string, init: RequestInit) {
    ensure(localMagpieOrigin(base, true), text("magpie_not_available"))
    const response = await sendRequest(base + "/api/v1" + path, init)
    const status = response.status
    ensure(![401, 403, 404].includes(status), text("magpie_not_available"))
    ensure(![409, 412].includes(status), text("magpie_stale_review"))
    if (init.method === "POST" && status >= 400 && status < 500)
      throw new SettingError(text(path.endsWith("/disconnect") ? "magpie_not_removed" : "magpie_not_applied"))
    ensure(response.ok, text(init.method === "POST" ? "magpie_apply_unconfirmed" : "magpie_review_failed"))
    return response.json()
  }
  return createMagpieHandoff({
    getOnce: (path, { signal }) => request(path, { signal, headers: { "Cache-Control": "no-store" } }),
    postOnce: (path, body) =>
      request(path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }),
  })
}
function message(receipt: MagpieReceipt) {
  switch (receipt.chat_binding) {
    case "bound":
      return text("magpie_applied_default")
    case "not_requested":
      return text("magpie_applied_not_default")
    case "preserved_operator_change":
      return text("magpie_disconnect_preserved")
    case "restored":
      return text("magpie_disconnect_restored")
    default:
      return text("magpie_disconnect_no_binding")
  }
}

function Choice(props: { id: string; label: string; checked: boolean; disabled: boolean; toggle: () => void }) {
  return (
    <View class="flex-row items-center gap-2">
      <Switch
        testID={props.id}
        accessibilityLabel={props.label}
        checked={props.checked}
        disabled={props.disabled}
        onChange={props.toggle}
        trackClass="h-[18px] w-8 rounded-full bg-input p-[2px] checked:bg-primary"
        thumbClass="size-3.5 rounded-full bg-white checked:translate-x-3.5"
      />
      <Text class="flex-1 text-sm text-foreground">{props.label}</Text>
    </View>
  )
}

export function ProviderMagpie(props: {
  base: string
  disabled: boolean
  apply: (action: (base: string, active: () => boolean) => Promise<Snapshot>) => Promise<void>
}) {
  const base = props.base,
    api = service(base)
  const reading = signal(false),
    review = signal<MagpieHandoff | null>(null),
    decision = signal<Decision | null>(null)
  const protocol = signal<MagpieProtocol | "">(""),
    cap = signal(""),
    translate = signal(false),
    chat = signal(false)
  const error = signal(""),
    status = signal("")
  let live = true
  cleanup(() => {
    live = false
  })
  const active = () => live && props.base === base
  const blocked = () => !active() || reading() || props.disabled
  const selection = () => {
    const value = review()
    return value?.available ? value : null
  }
  const native = (p: MagpieProtocol) => selection()?.native_protocols.includes(p)
  const translated = () => {
    const p = protocol()
    return !!p && !native(p)
  }
  const label = (p: MagpieProtocol) =>
    text(native(p) ? "magpie_native_protocol" : "magpie_translated_protocol").replace("{{v0}}", labels[p])
  function choose(p: string) {
    protocol.set(magpieProtocol(p) ? p : "")
    cap.set(String(selection()?.output_cap ?? ""))
    translate.set(false)
  }
  async function read() {
    if (blocked()) return
    reading.set(true)
    review.set(null)
    chat.set(false)
    status.set("")
    error.set("")
    try {
      const result = await api.review(AbortSignal.timeout(10000))
      if (!active()) return
      review.set(result)
      choose(result.available && result.native_protocols.length === 1 ? result.native_protocols[0] : "")
      if (!result.available)
        status.set(text(result.invalid_handoff ? "magpie_invalid_selection" : "magpie_no_selection"))
    } catch (e) {
      if (active()) error.set(e instanceof SettingError ? e.message : text("magpie_review_failed"))
    } finally {
      if (active()) reading.set(false)
    }
  }
  function ready() {
    return (
      !blocked() &&
      !!selection() &&
      !!protocol() &&
      (!translated() || translate()) &&
      (protocol() !== "anthropic" || (/^\d+$/.test(cap()) && magpieOutputCap(Number(cap()))))
    )
  }
  function confirmApply() {
    const current = selection(),
      p = protocol()
    if (!current || !p || !ready()) return
    const description = [
      current.model,
      current.gateway,
      label(p),
      p === "anthropic" ? cap() + " tokens" : "",
      chat() ? text("magpie_use_for_chat") : "保留当前默认聊天设置",
    ]
      .filter(Boolean)
      .join("\n")
    decision.set({
      model: current.model,
      description,
      apply: {
        host_incarnation: current.host_incarnation,
        expected_revision: current.provider_revision,
        handoff_digest: current.handoff_digest,
        protocol: p,
        ...(p === "anthropic" ? { max_output_tokens: Number(cap()) } : {}),
        use_for_chat: chat(),
        allow_translation: translated() && translate(),
      },
    })
  }
  function confirmDisconnect() {
    const current = review()
    if (blocked() || !current?.active_provider_instance_id) return
    decision.set({
      disconnect: {
        host_incarnation: current.host_incarnation,
        expected_revision: current.provider_revision,
        provider_instance_id: current.active_provider_instance_id,
      },
    })
  }
  function submit() {
    const change = decision()
    if (!change || blocked()) return
    decision.set(null)
    void props.apply(async (origin, current) => {
      ensure(active() && current() && base === origin, text("magpie_stale_review"))
      // Consume the reviewed revision before sending a single, non-retried mutation.
      review.set(null)
      status.set("")
      error.set("")
      let receipt: MagpieReceipt | undefined
      try {
        const value = "apply" in change ? await api.apply(change.apply) : await api.disconnect(change.disconnect)
        const valid =
          "apply" in change
            ? value.revision >= change.apply.expected_revision &&
              value.chat_binding === (change.apply.use_for_chat ? "bound" : "not_requested")
            : value.revision >= change.disconnect.expected_revision &&
              value.provider_instance_id === change.disconnect.provider_instance_id &&
              ["restored", "preserved_operator_change", "not_owned"].includes(value.chat_binding)
        ensure(valid, text("magpie_apply_unconfirmed"))
        receipt = value
        ensure(active() && current())
        const snapshot = await loadSnapshot(origin)
        if ("apply" in change) {
          ensure(snapshot.instances.some((item) => item.id === value.provider_instance_id))
          if (change.apply.use_for_chat)
            ensure(
              snapshot.routes.chat.provider === value.provider_instance_id &&
                snapshot.routes.chat.model === change.model,
            )
        }
        if (active() && current())
          status.set(message(value) + (value.may_still_route ? " 现有配置仍可能使用此提供方。" : ""))
        return snapshot
      } catch (e) {
        const reason = receipt
          ? text("magpie_refresh_failed")
          : e instanceof SettingError
            ? e.message
            : text("magpie_apply_unconfirmed")
        if (active() && current()) error.set(reason)
        throw new SettingError(reason)
      }
    })
  }
  const removing = () => {
    const d = decision()
    return !!d && "disconnect" in d
  }
  const explanation = () => {
    const d = decision()
    return d && "apply" in d ? d.description : text("magpie_disconnect_description")
  }
  return (
    <View class={settingsCard + " gap-2 p-4"}>
      <Text class="text-sm font-semibold text-foreground">{text("magpie_setup")}</Text>
      <Text class="text-xs text-muted-foreground">{text("magpie_setup_description")}</Text>
      <View class="flex-row">
        <Button
          id="magpie-review"
          label={text(reading() ? "magpie_review_loading" : "magpie_review")}
          disabled={blocked()}
          onPress={() => void read()}
        />
      </View>
      <If when={!!status()}>
        <Text class="text-xs text-muted-foreground">{status()}</Text>
      </If>
      <If when={!!error()}>
        <Text class="text-xs text-destructive">{error()}</Text>
      </If>
      <If when={!!selection()}>
        <Text class="text-sm text-foreground">
          {text("magpie_selected_model").replace("{{v0}}", () => selection()?.model ?? "")}
        </Text>
        <Text class="text-xs text-muted-foreground">
          {text("magpie_selected_gateway").replace("{{v0}}", selection()?.gateway ?? "")}
        </Text>
        <Text class="text-sm text-foreground">{text("magpie_protocol")}</Text>
        <SelectField
          id="magpie-protocol"
          label={text("magpie_protocol")}
          value={protocol()}
          placeholder={text("magpie_choose_protocol")}
          options={MAGPIE_PROTOCOLS.map((p) => ({ value: p, label: label(p) }))}
          disabled={blocked()}
          onChange={choose}
        />
        <If when={protocol() === "anthropic"}>
          <Text class="text-xs text-muted-foreground">{text("magpie_required_cap")}</Text>
          <Input
            testID="magpie-cap"
            accessibilityLabel={text("magpie_required_cap")}
            value={cap()}
            class={settingsField}
            disabled={blocked()}
            onChange={(e) => cap.set(e.value)}
          />
        </If>
        <If when={translated()}>
          <Choice
            id="magpie-translate"
            label={text("magpie_allow_translation")}
            checked={translate()}
            disabled={blocked()}
            toggle={() => translate.set(!translate())}
          />
        </If>
        <Choice
          id="magpie-chat"
          label={text("magpie_use_for_chat")}
          checked={chat()}
          disabled={blocked()}
          toggle={() => chat.set(!chat())}
        />
        <View class="flex-row">
          <Button
            id="magpie-apply"
            variant="primary"
            label={text("magpie_apply")}
            disabled={!ready()}
            onPress={confirmApply}
          />
        </View>
      </If>
      <If when={!!review()?.active_provider_instance_id}>
        <View class="flex-row">
          <Button
            id="magpie-disconnect"
            label={text("magpie_disconnect")}
            disabled={blocked()}
            onPress={confirmDisconnect}
          />
        </View>
      </If>
      <If when={!!decision()}>
        <Modal
          title={text(removing() ? "magpie_disconnect" : "magpie_setup")}
          description={explanation()}
          danger={removing()}
          action={text(removing() ? "magpie_confirm_disconnect" : "magpie_apply")}
          disabled={blocked()}
          cancel={() => decision.set(null)}
          confirm={submit}
        />
      </If>
    </View>
  )
}
