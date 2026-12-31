import { signal, Text, untracked, View } from "nsh"
import { Button, SelectField, TextField, ToggleRow, typography } from "../lotus-kit"
import { modeLabels, validCluster, validCode } from "../../src/solid/settings/clusters/pairingSnapshot"
import { text as t } from "./preferences"
import type { WorkerPairing } from "./WorkerPairingSession"

export type PairEditor = { session: WorkerPairing; close(): void }
export function InviteWorker(p: PairEditor) {
  const s = p.session, name = signal(""), advertise = signal(false)
  const { address: hostAddress, cluster: hostCluster } = untracked(() => s.state()?.host) ?? {}
  const changed = () => hostAddress !== s.state()?.host?.address || hostCluster !== s.state()?.host?.cluster
  const disabled = () => s.busy() || changed()
  const addresses = () => s.state()?.addresses ?? []
  // A lone address may be the initial default. A later list cannot redirect a
  // draft, even if only one other address remains.
  const selected = signal(untracked(() => addresses().length === 1 ? addresses()[0] : ""))
  const address = () => hostAddress ?? (addresses().includes(selected()) ? selected() : "")
  const cluster = () => hostCluster ?? name().trim()
  const ready = () => !changed() && !s.blocked() && addresses().includes(address()) && validCluster(cluster())
  async function create() {
    if (ready()) await s.act({ action: "invite", address: address(), cluster: cluster(), advertise: advertise() })
  }
  return (
    <View class="gap-2">
      <Text class={typography.subtitle}>{t("pairing_invite")}</Text>
      <If when={!hostAddress}>
        <TextField testID="pair-cluster" variant="compact" accessibilityLabel={t("pairing_cluster")}
          placeholder={t("pairing_cluster")} value={name()} onChange={e => name.set(e.value)}
          disabled={disabled()} verbatim autoComplete="off" />
        <If when={!!name() && !validCluster(cluster())}>
          <Text class={typography.muted}>{t("pairing_cluster_hint")}</Text>
        </If>
        <If when={!!addresses().length}>
          <SelectField id="pair-address" label={t("pairing_address")} value={address()} onChange={selected.set}
            placeholder={t("pairing_address")} disabled={disabled() || (addresses().length === 1 && !!address())}
            options={addresses().map(value => ({ value, label: value }))} />
        </If>
      </If>
      <If when={changed() || !addresses().length || (!!address() && !addresses().includes(address()))}>
        <Text class={typography.muted}>{t(changed() ? "pairing_changed" : "pairing_no_address")}</Text>
      </If>
      <ToggleRow id="pair-advertise" label={t("pairing_advertise")} value={advertise()} change={advertise.set} disabled={disabled()} />
      <View class="flex-row flex-wrap gap-2">
        <Button id="pair-create" label={t("pairing_create")} variant="primary" disabled={!ready()} onPress={() => void create()} />
        <Button id="pair-back" label={t("cancel_2cd0f3be")} disabled={s.busy()} onPress={p.close} />
      </View>
    </View>
  )
}

export function ActiveInvitation(p: { session: WorkerPairing }) {
  const s = p.session
  const invite = () => s.state()?.invitation
  return (
    <View class="gap-2">
      <If when={s.expired()} else={
        <View class="gap-2">
          <Text class={typography.body}>
            {t("pairing_expires").replace("{{time}}", new Date(invite()!.expires_at).toLocaleTimeString())}
          </Text>
          <Text class={typography.muted}>
            {invite()?.advertised ? t("pairing_fingerprint") + " · " + invite()?.fingerprint : t("pairing_link_only")}
          </Text>
          <View class="flex-row flex-wrap gap-2">
            <Button id="pair-copy" label={t(s.copied() ? "copied_8f6f8d97" : "copy_link_8e86f9b1")} disabled={s.blocked()} onPress={s.copy} />
            <Button id="pair-cancel" label={t("pairing_cancel")} disabled={s.blocked()} onPress={() => void s.act({ action: "cancel" })} />
          </View>
          <If when={!!invite()?.pending.length}>
            <Text class={typography.muted}>{t("pairing_approval_help")}</Text>
          </If>
          <Each of={invite()?.pending ?? []}
            key={row => JSON.stringify([s.state()?.revision, s.invitationNumber(), row.id, row.label, row.mode])}>
            {row => {
              const code = signal("")
              const id = row().id
              const ready = () => !s.blocked() && !s.expired() && validCode(code())
              return (
                <View class="gap-2">
                  <Text class={typography.body}>{row().label + " · " + t(modeLabels[row().mode])}</Text>
                  <If when={row().mode === "bypassPermissions"}>
                    <Text class="text-xs text-destructive">{t("pairing_host_bypass")}</Text>
                  </If>
                  <View class="flex-row items-center gap-2">
                    <TextField testID={"pair-code-" + id} variant="inline" autoComplete="off" verbatim
                      accessibilityLabel={t("pairing_code") + " · " + row().label} placeholder={t("pairing_code")}
                      value={code()} onChange={e => code.set(e.value)} disabled={s.busy()} />
                    <Button id={"pair-approve-" + id} variant="primary" label={t("approve_8cbe697b")} disabled={!ready()}
                      onPress={() => { if (ready()) void s.act({ action: "approve", id, code: code() }) }} />
                  </View>
                </View>
              )
            }}
          </Each>
        </View>
      }>
        <Text testID="pair-expired" class="text-sm text-muted-foreground">{t("pairing_expired")}</Text>
      </If>
    </View>
  )
}
