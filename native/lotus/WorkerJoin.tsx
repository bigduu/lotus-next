import { cleanup, signal, Text, View } from "nsh"
import { Button, SelectField, TextField, ToggleRow, typography } from "../lotus-kit"
import type { PairingMode } from "../../src/services/config/workerPairing"
import {
  invitationAddress, modeLabels, type NearbyHost, validFingerprint, validLabel,
} from "../../src/solid/settings/clusters/pairingSnapshot"
import { text as t } from "./preferences"
import type { PairEditor } from "./WorkerInvite"

export function JoinWorker(p: PairEditor) {
  const s = p.session, selected = signal<NearbyHost | undefined>(undefined)
  const nearby = signal<NearbyHost[] | undefined>(undefined), searching = signal(false)
  const device = signal(""), checkout = signal(""), link = signal(""), fingerprint = signal("")
  const mode = signal<PairingMode>("default"), consent = signal(false)
  const review = signal<string | undefined>(undefined)
  const address = () => selected()?.address ?? invitationAddress(link().trim())
  const bypass = () => mode() === "bypassPermissions"
  const confirming = () => !!review() && review() === s.state()?.revision
  const validPath = () => /^\/[^\r\n]+$/.test(checkout().trim()) && !checkout().includes("\0")
  const ready = () => !s.blocked() && !searching() && !!address() && validPath() && validLabel(device().trim()) &&
    (!selected() || validFingerprint(fingerprint().trim())) && (!bypass() || consent())
  let alive = true
  cleanup(() => { alive = false })
  function edit() {
    consent.set(false)
    review.set(undefined)
  }
  function choose(next?: NearbyHost) {
    edit()
    selected.set(next)
    nearby.set(undefined)
    link.set("")
    fingerprint.set("")
  }
  async function search() {
    if (s.blocked() || searching()) return
    choose()
    searching.set(true)
    const found = await s.discover()
    if (alive) {
      nearby.set(found)
      searching.set(false)
    }
  }
  async function submit() {
    if (!ready()) return
    if (!confirming()) return review.set(s.state()?.revision)
    const host = selected()
    await s.act({
      action: "join", mode: mode(), label: device().trim(), workspace: checkout().trim(),
      ...(host ? { link: host.link, fingerprint: fingerprint().trim() } : { link: link().trim() }),
      ...(bypass() ? { allow_bypass: true } : {}),
    }, review())
    if (!alive) return
    edit()
  }
  return (
    <View class="gap-2">
      <Text class={typography.subtitle}>{t("pairing_join")}</Text>
      <If when={!selected()} else={
        <View class="gap-2">
          <Button id="pair-use-link" compact label={t("pairing_use_link")} disabled={s.busy()} onPress={() => choose()} />
          <Text class={typography.muted}>{t("pairing_fingerprint_help")}</Text>
          <TextField testID="pair-fingerprint" variant="compact" verbatim autoComplete="off" disabled={s.busy()}
            accessibilityLabel={t("pairing_fingerprint")} value={fingerprint()}
            onChange={e => { edit(); fingerprint.set(e.value) }} />
        </View>
      }>
        <TextField testID="pair-link" variant="compact" accessibilityLabel={t("pairing_link")} placeholder={t("pairing_link")}
          autoComplete="off" masked verbatim disabled={s.busy()} value={link()}
          onChange={e => { edit(); nearby.set(undefined); link.set(e.value) }} />
        <Button id="pair-discover" compact label={t(searching() ? "pairing_searching" : "pairing_search")}
          disabled={s.blocked() || !!link()} onPress={() => void search()} />
        <If when={nearby()?.length === 0}>
          <Text class={typography.muted}>{t("pairing_no_hosts")}</Text>
        </If>
        <Each of={nearby() ?? []} key={n => n.address}>
          {(n, i) => (
            <Button id={"pair-host-" + i()} compact label={n().address} disabled={s.blocked()} onPress={() => choose(n())} />
          )}
        </Each>
      </If>
      <If when={!!link() || !!selected()}>
        <Text testID="pair-target" class={typography.body}>{address() || t("pairing_invalid")}</Text>
      </If>
      <TextField testID="pair-device" variant="compact" verbatim autoComplete="off" disabled={s.busy()}
        accessibilityLabel={t("pairing_device")} placeholder={t("pairing_device")} value={device()}
        onChange={e => { edit(); device.set(e.value) }} />
      <If when={!!device() && !validLabel(device().trim())}>
        <Text class={typography.muted}>{t("pairing_device_hint")}</Text>
      </If>
      <Text class={typography.muted}>{t("pairing_mode")}</Text>
      <SelectField id="pair-mode" label={t("pairing_mode")} value={mode()} disabled={s.busy()}
        options={Object.entries(modeLabels).map(([value, key]) => ({ value, label: t(key) }))}
        onChange={next => { edit(); if (Object.hasOwn(modeLabels, next)) mode.set(next as PairingMode) }} />
      <Text class={typography.muted}>{t("pairing_workspace")}</Text>
      <TextField testID="pair-workspace" variant="compact" verbatim autoComplete="off" disabled={s.busy()}
        accessibilityLabel={t("pairing_workspace")} value={checkout()} onChange={e => { edit(); checkout.set(e.value) }} />
      <Text class={typography.muted}>{t("pairing_checkout")}</Text>
      <Text class={typography.body}>{t("pairing_worker_help")}</Text>
      <If when={bypass()}>
        <ToggleRow id="pair-bypass" label={t("pairing_bypass_warning")} value={consent()} disabled={s.busy()}
          change={v => { review.set(undefined); consent.set(v) }} />
      </If>
      <If when={confirming()}>
        <Text testID="pair-review" class={typography.body}>
          {[address(), device().trim(), t(modeLabels[mode()]), checkout().trim()].join(" · ")}
        </Text>
      </If>
      <View class="flex-row flex-wrap gap-2">
        <Button id="pair-request" variant={bypass() ? "danger" : "primary"} disabled={!ready()} onPress={() => void submit()}
          label={(confirming() ? t("confirm_36f33ada") + " · " : "") + t("pairing_request")} />
        <Button id="pair-back" label={t("cancel_2cd0f3be")} disabled={s.busy()} onPress={p.close} />
      </View>
    </View>
  )
}
