import { Copy } from "@lucide/solid"
import { createSignal, For, Show } from "solid-js"
import { uiLanguage } from "@shared/i18n/text"
import { Button } from "../../ui/button"
import { Input } from "../../ui/input"
import { Select } from "../../ui/select"
import { Switch } from "../../ui/switch"
import type { Pairing } from "./createPairing"
import { modeLabels, validCluster, validCode, type PairingStatus } from "./pairingSnapshot"

export function InviteDevice(props: { pairing: Pairing; close: () => void }) {
  const { text, status, busy, act, refresh } = props.pairing
  const [name, setName] = createSignal("my-macs")
  const [address, setAddress] = createSignal("")
  const [advertise, setAdvertise] = createSignal(false)
  const host = () => status()?.host
  const options = () => status()?.addresses ?? []
  const selected = () => host()?.address ?? (address() || (options().length === 1 ? options()[0] : ""))
  const cluster = () => host()?.cluster ?? name().trim()
  const ready = () => !busy() && selected() && (host() || options().includes(selected())) && validCluster(cluster())
  function invite() {
    if (!ready()) return
    void act({ action: "invite", address: selected(), cluster: cluster(), advertise: advertise() })
      .then(created => { if (created) props.close() })
  }
  return <div class="space-y-3">
    <Show when={!host()}>
      <div class="grid gap-3 sm:grid-cols-2">
        <label class="space-y-1 text-xs"><span class="block">{text("pairing_cluster")}</span>
          <Input autocomplete="off" disabled={busy()} value={name()} onInput={event => setName(event.currentTarget.value)} />
          <Show when={!validCluster(cluster())}><span class="settings-help">{text("pairing_cluster_hint")}</span></Show>
        </label>
        <div class="space-y-1 text-xs">
          <p>{text("pairing_address")}</p>
          <Show when={options().length} fallback={
            <div class="flex items-center gap-2">
              <span class="settings-help">{text("pairing_no_address")}</span>
              <Button type="button" size="sm" variant="secondary" onClick={() => void refresh()}>{text("refresh_aee88743")}</Button>
            </div>
          }>
            <Select class="w-full" label={text("pairing_address")} placeholder={text("pairing_address")}
              options={options().map(value => ({ value, label: value }))} value={selected()}
              disabled={busy() || options().length === 1} onValueChange={setAddress} />
          </Show>
        </div>
      </div>
    </Show>
    <div class="flex items-center gap-2">
      <Switch aria-label={text("pairing_advertise")} checked={advertise()} disabled={busy()} onCheckedChange={setAdvertise} />
      <span class="text-xs">{text("pairing_advertise")}</span>
    </div>
    <div class="flex flex-wrap gap-2">
      <Button type="button" size="sm" disabled={!ready()} onClick={invite}>{text("pairing_create")}</Button>
      <Button type="button" size="sm" variant="ghost" disabled={busy()} onClick={props.close}>{text("cancel_2cd0f3be")}</Button>
    </div>
  </div>
}

type Invitation = NonNullable<PairingStatus["invitation"]>

function Approval(props: { pairing: Pairing; request: Invitation["pending"][number] }) {
  const { text, busy, act } = props.pairing
  const [code, setCode] = createSignal("")
  function approve() {
    if (validCode(code())) void act({ action: "approve", id: props.request.id, code: code() })
  }
  return <li class="flex flex-wrap items-center gap-2">
    <div class="min-w-32 flex-1">
      <span class="text-sm font-medium">{props.request.label}</span>
      <p class="settings-help">{text(modeLabels[props.request.mode])}</p>
    </div>
    <Input type="text" autocomplete="off" inputmode="numeric" maxlength={6} aria-label={text("pairing_code")}
      class="h-8 w-28 font-mono tracking-widest" disabled={busy()} value={code()}
      onInput={event => setCode(event.currentTarget.value)} />
    <Button type="button" size="sm" disabled={busy() || !validCode(code())} onClick={approve}>{text("approve_8cbe697b")}</Button>
    <Show when={props.request.mode === "bypassPermissions"}>
      <p class="basis-full text-xs text-destructive">{text("pairing_host_bypass")}</p>
    </Show>
  </li>
}

export function ActiveInvitation(props: { pairing: Pairing; invitation: Invitation }) {
  const { text, busy, act } = props.pairing
  const [copied, setCopied] = createSignal<{ expires: string; result: "copied" | "manual" }>()
  const copy = () => copied()?.expires === props.invitation.expires_at ? copied()?.result : undefined
  async function copyLink() {
    const { link, expires_at: expires } = props.invitation
    try {
      await navigator.clipboard.writeText(link)
      if (link === props.pairing.status()?.invitation?.link) setCopied({ expires, result: "copied" })
    } catch {
      if (link === props.pairing.status()?.invitation?.link) setCopied({ expires, result: "manual" })
    }
  }
  return <div class="space-y-2">
    <div class="flex flex-wrap items-center gap-2">
      <p class="settings-help min-w-40 flex-1">{text("pairing_expires", {
        time: new Date(props.invitation.expires_at).toLocaleTimeString(uiLanguage()),
      })}</p>
      <Button type="button" size="sm" variant="secondary" disabled={busy()} onClick={() => void copyLink()}>
        <Copy class="size-3.5" aria-hidden="true" />{text(copy() === "copied" ? "copied_8f6f8d97" : "copy_link_8e86f9b1")}
      </Button>
      <Button type="button" size="sm" variant="ghost" disabled={busy()}
        onClick={() => void act({ action: "cancel" })}>{text("pairing_cancel")}</Button>
    </div>
    <Show when={!busy() && copy() === "manual"}>
      <p role="status" class="settings-help">{text("answer_data_copy_failed")}</p>
      <Input readonly aria-label={text("pairing_link")} value={props.invitation.link} onFocus={event => event.currentTarget.select()} />
    </Show>
    <Show when={props.invitation.advertised} fallback={<p class="settings-help">{text("pairing_link_only")}</p>}>
      <p class="text-xs">{text("pairing_fingerprint")} <code class="select-all text-sm tracking-wider">{props.invitation.fingerprint}</code></p>
    </Show>
    <Show when={props.invitation.pending.length}>
      <p class="settings-help">{text("pairing_approval_help")}</p>
      <ul class="space-y-2">
        <For each={props.invitation.pending} keyed={entry => entry.id + ":" + entry.mode}>{entry =>
          <Approval pairing={props.pairing} request={entry()} />
        }</For>
      </ul>
    </Show>
  </div>
}
