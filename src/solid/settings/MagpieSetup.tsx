import { createEffect, createSignal, createUniqueId, For, onSettled, Show, useContext } from "solid-js"
import { getBackendStorageScope, isApiError } from "@services/api"
import {
  MAGPIE_PROTOCOLS, magpieChatBinding, magpieFollowStatus, magpieHandoffService, magpieOutputCap, magpieProtocol,
  type MagpieHandoff, type MagpieProtocol, type MagpieReceipt,
} from "@services/config/MagpieHandoffService"
import { createUiText } from "../shell/uiText"
import { MagpieStatus } from "../shell/magpieStatus"
import { Button } from "../ui/button"
import { Input } from "../ui/input"

const labels: Record<MagpieProtocol, string> = {
  chat: "OpenAI Chat Completions", responses: "OpenAI Responses",
  anthropic: "Anthropic Messages", gemini: "Gemini GenerateContent",
}

export function MagpieSetup(props: {
  disabled?: boolean
  initialReview?: MagpieHandoff
  currentDigest?: string | null
  onChanged: () => Promise<void>
}) {
  const text = createUiText()
  const heading = createUniqueId()
  const scope = getBackendStorageScope()
  const latest = useContext(MagpieStatus)
  const [review, setReview] = createSignal<MagpieHandoff | undefined>(props.initialReview)
  const [loading, setLoading] = createSignal(false)
  const [saving, setSaving] = createSignal(false)
  const [hidden, setHidden] = createSignal(false)
  const [error, setError] = createSignal<ReturnType<typeof errorKey> | "magpie_review_failed">()
  const [confirmed, setConfirmed] = createSignal<MagpieReceipt>()
  const [providerRefreshFailed, setProviderRefreshFailed] = createSignal(false)
  const initialSelection = props.initialReview?.available ? props.initialReview : undefined
  const initialProtocol = initialSelection?.native_protocols.length === 1 ? initialSelection.native_protocols[0] : undefined
  const [protocol, setProtocol] = createSignal<MagpieProtocol | undefined>(initialProtocol)
  const [cap, setCap] = createSignal(initialProtocol === "anthropic" ? String(initialSelection?.output_cap ?? "") : "")
  const [translate, setTranslate] = createSignal(false)
  const [forChat, setForChat] = createSignal(false)
  const [confirmDisconnect, setConfirmDisconnect] = createSignal(false)
  let reading: AbortController | undefined
  let mounted = true
  const sameBackend = () => getBackendStorageScope() === scope
  const sameScope = () => mounted && sameBackend()
  onSettled(() => () => { mounted = false; reading?.abort() })

  const selection = () => {
    const value = review()
    return value?.available ? value : undefined
  }
  const followStatus = () => magpieFollowStatus(review())
  createEffect(() => latest?.(), (value) => {
    // Only update the read-only status. Leave a manual review and an open
    // removal confirmation pinned to the exact state the user inspected.
    if (!value || !sameScope() || loading() || saving() || confirmDisconnect() || error()) return
    const current = review()
    if (current && !magpieFollowStatus(current)) return
    if (current?.host_incarnation === value.host_incarnation && current.provider_revision > value.provider_revision) return
    const receipt = confirmed()
    if (receipt && (receipt.chat_binding !== "bound" || value.provider_revision < receipt.revision)) return
    if (magpieFollowStatus(value)) {
      setConfirmed(undefined)
      setReview(value)
    } else if (current) {
      setReview(undefined)
    }
  })
  createEffect(() => [props.currentDigest, selection()?.handoff_digest] as const, ([digest, reviewed]) => {
    if (digest !== undefined && reviewed && digest !== reviewed) {
      setReview(undefined)
      setForChat(false)
      setError("magpie_stale_review")
    }
  })
  const invalidHandoff = () => {
    const value = review()
    return value?.available === false && value.invalid_handoff
  }
  const choose = (value?: MagpieProtocol, suggestedCap?: number) => {
    setProtocol(value)
    setTranslate(false)
    setCap(value === "anthropic" && suggestedCap !== undefined ? String(suggestedCap) : "")
  }
  const output = () => /^\d+$/.test(cap()) ? Number(cap()) : undefined
  const capValid = () => protocol() !== "anthropic" || magpieOutputCap(output())
  const translated = () => {
    const chosen = protocol()
    return !!chosen && selection()?.native_protocols.includes(chosen) === false
  }
  const ready = () => Boolean(selection() && protocol() && capValid() && (!translated() || translate()))
  const blocked = () => !!props.disabled || loading() || saving()

  const refresh = async () => {
    if (blocked() || !sameScope()) return
    setLoading(true)
    setReview(undefined)
    setConfirmed(undefined)
    setError(undefined)
    setProviderRefreshFailed(false)
    setConfirmDisconnect(false)
    setForChat(false)
    choose()
    const controller = new AbortController()
    reading = controller
    try {
      const value = await magpieHandoffService.review(controller.signal)
      if (controller.signal.aborted || !sameScope()) return
      setReview(value)
      if (value.available && value.native_protocols.length === 1) {
        choose(value.native_protocols[0], value.output_cap)
      }
    } catch (failure) {
      if (controller.signal.aborted || !sameScope()) return
      if (isApiError(failure) && [401, 404].includes(failure.status)) setHidden(true)
      else if (isApiError(failure) && failure.status === 403) setError("magpie_not_available")
      else setError("magpie_review_failed")
    } finally {
      if (sameScope()) setLoading(false)
    }
  }

  const finish = async (effect: () => Promise<MagpieReceipt>, removing = false) => {
    const onChanged = props.onChanged
    setSaving(true)
    setError(undefined)
    setConfirmed(undefined)
    setProviderRefreshFailed(false)
    // Every attempt consumes a reviewed snapshot. No blind or automatic retry,
    // including after a transport error where the write may have committed.
    setReview(undefined)
    setConfirmDisconnect(false)
    try {
      const result = await effect()
      // The Host may commit after the review UI is dismissed. Reconcile the
      // originating backend even if there is no component left to update.
      if (!sameBackend()) return
      if (mounted) setConfirmed(result)
      try { await onChanged() } catch { if (sameScope()) setProviderRefreshFailed(true) }
    } catch (failure) {
      if (sameScope()) setError(errorKey(failure, removing))
    } finally {
      if (sameScope()) setSaving(false)
    }
  }

  const apply = () => {
    const value = selection()
    const selected = protocol()
    if (!value || !selected || followStatus() || blocked() || !sameScope() || !ready()) return
    const max = output()
    const request = {
      host_incarnation: value.host_incarnation, expected_revision: value.provider_revision,
      handoff_digest: value.handoff_digest, protocol: selected,
      ...(selected === "anthropic" && magpieOutputCap(max) ? { max_output_tokens: max } : {}),
      ...magpieChatBinding(value, forChat()), allow_translation: translated() && translate(),
    }
    return finish(() => magpieHandoffService.apply(request))
  }

  const disconnect = () => {
    const value = review()
    if (!value?.active_provider_instance_id || blocked() || !sameScope() || !confirmDisconnect()) return
    const request = {
      host_incarnation: value.host_incarnation, expected_revision: value.provider_revision,
      provider_instance_id: value.active_provider_instance_id,
    }
    return finish(() => magpieHandoffService.disconnect(request), true)
  }

  const resultCopy = (value: MagpieReceipt) => value.may_still_route !== undefined ? (
    value.chat_binding === "restored" ? "magpie_disconnect_restored" :
      value.chat_binding === "preserved_operator_change" ? "magpie_disconnect_preserved" : "magpie_disconnect_no_binding"
  ) : value.chat_binding === "bound" ? "magpie_applied_default" : "magpie_applied_not_default"

  return <Show when={!hidden()}>
    <section aria-labelledby={heading} class="space-y-2 rounded-lg border p-3">
      <h3 id={heading} class="text-sm font-semibold">{text("magpie_setup")}</h3>
      <p class="text-xs text-muted-foreground">{text("magpie_setup_description")}</p>
      <Button type="button" size="sm" variant="secondary" disabled={blocked()} onClick={() => void refresh()}>
        {text("magpie_review")}
      </Button>
      <Show when={loading()}><p role="status" class="text-xs text-muted-foreground">{text("magpie_review_loading")}</p></Show>
      <Show when={saving()}><p role="status" class="text-xs text-muted-foreground">{text("saving_ff509c9b")}</p></Show>
      <Show when={error()}>{(message) => <p role="alert" class="text-xs text-destructive">{text(message())}</p>}</Show>
      <Show when={confirmed()}>{(value) => <p role="status" class="text-xs text-muted-foreground">{text(resultCopy(value()))}</p>}</Show>
      <Show when={providerRefreshFailed()}><p role="status" class="text-xs text-muted-foreground">{text("magpie_refresh_failed")}</p></Show>
      <Show when={review()?.available === false}>
        <Show when={invalidHandoff()} fallback={
          <p role="status" class="text-xs text-muted-foreground">{text("magpie_no_selection")}</p>
        }>
          <p role="alert" class="text-xs text-destructive">{text("magpie_invalid_selection")}</p>
        </Show>
      </Show>
      <Show when={followStatus()}>{(key) => <p role="status" class="text-sm">{text(key())}</p>}</Show>
      <Show when={selection()}>{(value) =>
        <div class="space-y-2">
          <p class="break-words text-sm">{text("magpie_selected_model", { v0: value().model })}</p>
          <p class="break-words text-xs text-muted-foreground">{text("magpie_selected_gateway", { v0: value().gateway })}</p>
          <Show when={!followStatus()}>
            <label class="grid gap-1.5 text-sm">{text("magpie_protocol")}
              <select class="settings-select" value={protocol() ?? ""} disabled={blocked()}
                onChange={(event) => {
                  const next = event.currentTarget.value
                  choose(magpieProtocol(next) ? next : undefined, value().output_cap)
                }}>
                <option value="">{text("magpie_choose_protocol")}</option>
                <For each={MAGPIE_PROTOCOLS}>{(item) =>
                  <option value={item}>{text(value().native_protocols.includes(item)
                    ? "magpie_native_protocol" : "magpie_translated_protocol", { v0: labels[item] })}</option>
                }</For>
              </select>
            </label>
            <Show when={protocol() === "anthropic"}>
              <label class="grid gap-1.5 text-sm">{text("magpie_required_cap")}
                <Input type="text" inputmode="numeric" value={cap()} disabled={blocked()}
                  aria-invalid={cap() && !capValid() ? "true" : undefined} onInput={(e) => setCap(e.currentTarget.value)} />
              </label>
            </Show>
            <Show when={translated()}>
              <label class="flex items-start gap-2 text-sm">
                <input type="checkbox" checked={translate()} disabled={blocked()} onChange={(e) => setTranslate(e.currentTarget.checked)} />
                <span>{text("magpie_allow_translation")}</span>
              </label>
            </Show>
            <label class="flex items-start gap-2 text-sm">
              <input type="checkbox" checked={forChat()} disabled={blocked()} onChange={(e) => setForChat(e.currentTarget.checked)} />
              <span>{text(value().follow_supported ? "magpie_follow_for_chat" : "magpie_use_for_chat")}</span>
            </label>
            <Show when={value().follow_supported && forChat()}>
              <p class="text-xs text-muted-foreground">{text("magpie_follow_description")}</p>
            </Show>
            <Button type="button" size="sm" disabled={blocked() || !ready()} onClick={() => void apply()}>
              {text("magpie_apply")}
            </Button>
          </Show>
        </div>
      }</Show>
      <Show when={review()?.active_provider_instance_id}>
        <Show when={confirmDisconnect()} fallback={
          <Button type="button" size="sm" variant="outline" disabled={blocked()} onClick={() => setConfirmDisconnect(true)}>
            {text(review()?.following ? "magpie_stop_following" : "magpie_disconnect")}
          </Button>
        }>
          <div class="space-y-2">
            <p class="text-xs text-muted-foreground">{text("magpie_disconnect_description")}</p>
            <div class="flex flex-wrap gap-2">
              <Button type="button" size="sm" variant="outline" disabled={blocked()} onClick={() => setConfirmDisconnect(false)}>
                {text("cancel_2cd0f3be")}
              </Button>
              <Button type="button" size="sm" disabled={blocked()} onClick={() => void disconnect()}>
                {text("magpie_confirm_disconnect")}
              </Button>
            </div>
          </div>
        </Show>
      </Show>
    </section>
  </Show>
}

function errorKey(failure?: unknown, removing = false) {
  if (isApiError(failure)) {
    if ([409, 412].includes(failure.status)) return "magpie_stale_review" as const
    if ([401, 403, 404].includes(failure.status)) return "magpie_not_available" as const
    if (failure.status >= 400 && failure.status < 500) return removing ? "magpie_not_removed" as const : "magpie_not_applied" as const
  }
  return "magpie_apply_unconfirmed" as const
}
