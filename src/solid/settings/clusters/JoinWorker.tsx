import { Radar } from "@lucide/solid"
import { createSignal, For, onSettled, Show } from "solid-js"
import { settingsService, type PairingMode } from "@services/config/SettingsService"
import { Button } from "../../ui/button"
import { Input } from "../../ui/input"
import { Select } from "../../ui/select"
import { isAbsoluteHostFolder } from "../../workspace/workspaceFolderSelection"
import type { Pairing } from "./createPairing"
import { invitationAddress, modeLabels, readDiscovery, validFingerprint, validLabel, type NearbyHost } from "./pairingSnapshot"

export function JoinWorker(props: { pairing: Pairing; close: () => void }) {
  const { text, busy, act } = props.pairing
  const [link, setLink] = createSignal("")
  const [nearby, setNearby] = createSignal<NearbyHost[]>()
  const [selected, setSelected] = createSignal<NearbyHost>()
  const [searching, setSearching] = createSignal(false)
  const [searchFailed, setSearchFailed] = createSignal(false)
  const [fingerprint, setFingerprint] = createSignal("")
  const [label, setLabel] = createSignal("")
  const [workspace, setWorkspace] = createSignal("")
  const [mode, setMode] = createSignal<PairingMode>("default")
  const [confirmed, setConfirmed] = createSignal(false)
  const controller = new AbortController()
  onSettled(() => () => controller.abort())

  const address = () => selected()?.address ?? invitationAddress(link().trim())
  const bypass = () => mode() === "bypassPermissions"
  const ready = () => !busy() && !searching() && address() && (!selected() || validFingerprint(fingerprint().trim()))
    && validLabel(label().trim()) && isAbsoluteHostFolder(workspace().trim()) && (!bypass() || confirmed())

  function choose(host?: NearbyHost) {
    setSelected(host)
    setLink("")
    setFingerprint("")
    setConfirmed(false)
    setNearby(undefined)
    setSearchFailed(false)
  }

  async function discover() {
    if (searching() || busy()) return
    choose()
    setSearching(true)
    try {
      const hosts = readDiscovery(await settingsService.discoverPairingHosts(controller.signal))
      if (controller.signal.aborted) return
      setNearby(hosts)
      setSearchFailed(!hosts)
    } catch (reason) {
      if (!controller.signal.aborted && !props.pairing.clearIfUnavailable(reason)) setSearchFailed(true)
    } finally {
      if (!controller.signal.aborted) setSearching(false)
    }
  }

  function join() {
    if (!ready()) return
    const host = selected()
    void act({
      action: "join", label: label().trim(), mode: mode(), workspace: workspace().trim(),
      ...(host ? { link: host.link, fingerprint: fingerprint().trim() } : { link: link().trim() }),
      ...(bypass() ? { allow_bypass: true } : {}),
    }).then(joined => {
      if (joined) props.close()
      else setConfirmed(false)
    })
  }

  return <div class="space-y-3">
    <Show when={selected()} fallback={<>
      <div class="flex flex-wrap items-end gap-2">
        <label class="min-w-40 flex-1 space-y-1 text-xs"><span class="block">{text("pairing_link")}</span>
          <Input type="password" autocomplete="new-password" spellcheck={false} disabled={busy() || searching()}
            value={link()} onInput={(event) => {
              setLink(event.currentTarget.value)
              setNearby(undefined)
              setSearchFailed(false)
              setConfirmed(false)
            }} />
        </label>
        <Button type="button" variant="secondary" size="sm" disabled={busy() || searching()} onClick={() => void discover()}>
          <Radar aria-hidden="true" class="size-4" />{text(searching() ? "pairing_searching" : "pairing_search")}
        </Button>
      </div>
      <Show when={link().trim()}>
        <p class="settings-help">{address() || text("pairing_invalid")}</p>
      </Show>
      <Show when={searchFailed()}><p role="alert" class="text-xs text-destructive">{text("pairing_search_failed")}</p></Show>
      <Show when={nearby()}>{hosts =>
        <div class="flex flex-wrap items-center gap-2" role="status">
          <Show when={hosts().length} fallback={<p class="settings-help">{text("pairing_no_hosts")}</p>}>
            <For each={hosts()} keyed={host => host.address}>{host =>
              <Button type="button" variant="outline" size="sm" disabled={busy()} onClick={() => choose(host())}>{host().address}</Button>
            }</For>
          </Show>
        </div>
      }</Show>
    </>}>{host =>
      <div class="space-y-1">
        <div class="flex flex-wrap items-center justify-between gap-2">
          <span class="text-sm font-medium">{host().address}</span>
          <Button type="button" size="sm" variant="ghost" disabled={busy()} onClick={() => choose()}>{text("pairing_use_link")}</Button>
        </div>
        <label class="block space-y-1 text-xs"><span class="block">{text("pairing_fingerprint_help")}</span>
          <Input autocomplete="off" spellcheck={false} autocapitalize="none" disabled={busy()}
            value={fingerprint()} class="font-mono" onInput={event => {
              setFingerprint(event.currentTarget.value)
              setConfirmed(false)
            }} />
        </label>
      </div>
    }</Show>
    <div class="grid gap-3 sm:grid-cols-2">
      <label class="space-y-1 text-xs"><span class="block">{text("pairing_device")}</span>
        <Input autocomplete="off" disabled={busy()} value={label()} onInput={event => setLabel(event.currentTarget.value)} />
        <Show when={label() && !validLabel(label().trim())}><span class="settings-help">{text("pairing_device_hint")}</span></Show>
      </label>
      <div class="space-y-1 text-xs">
        <p>{text("pairing_mode")}</p>
        <Select class="w-full" label={text("pairing_mode")} disabled={busy()} value={mode()}
          options={Object.entries(modeLabels).map(([value, key]) => ({ value, label: text(key) }))}
          onValueChange={value => {
            if (Object.hasOwn(modeLabels, value)) setMode(value as PairingMode)
            setConfirmed(false)
          }} />
      </div>
    </div>
    <div class="space-y-1">
      <label class="block space-y-1 text-xs"><span class="block">{text("pairing_workspace")}</span>
        <Input autocomplete="off" spellcheck={false} disabled={busy()} value={workspace()} onInput={event => {
          setWorkspace(event.currentTarget.value)
          setConfirmed(false)
        }} />
      </label>
      <p class="settings-help">{text("pairing_checkout")}</p>
    </div>
    <p class="settings-help">{text("pairing_worker_help")}</p>
    <Show when={bypass()}>
      <label class="flex items-start gap-2 text-xs text-destructive">
        <input type="checkbox" class="mt-0.5 shrink-0 accent-primary" disabled={busy()} checked={confirmed()}
          onChange={event => setConfirmed(event.currentTarget.checked)} />
        {text("pairing_bypass_warning")}
      </label>
    </Show>
    <div class="flex flex-wrap gap-2">
      <Button type="button" size="sm" disabled={!ready()} onClick={join}>{text("pairing_request")}</Button>
      <Button type="button" size="sm" variant="ghost" disabled={busy()} onClick={props.close}>{text("cancel_2cd0f3be")}</Button>
    </div>
  </div>
}
