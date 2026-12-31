import { effect, Scroll, signal, Text, View, windowSize } from "nsh"
import { Button, DialogFrame, typography } from "../lotus-kit"
import {
  modeLabels, workerErrors, workerPhases,
} from "../../src/solid/settings/clusters/pairingSnapshot"
import { text as t } from "./preferences"
import { workerPairing, type WorkerProps, type WorkerPairing as Session } from "./WorkerPairingSession"
import { ActiveInvitation, InviteWorker } from "./WorkerInvite"
import { JoinWorker } from "./WorkerJoin"

const endLabels = { stop: "pairing_stop", revoke: "pairing_revoke", leave: "pairing_leave" } as const
function EndAccess(p: { session: Session; action: keyof typeof endLabels; member?: string }) {
  const s = p.session
  const revision = signal<string | undefined>(undefined)
  const confirming = () => !!revision() && revision() === s.state()?.revision
  const id = "pair-" + p.action + (p.member ? "-" + p.member : "")
  function accept() {
    const seen = revision()
    revision.set(undefined)
    if (seen) void s.act(p.action === "revoke" ? { action: "revoke", id: p.member! } : { action: p.action }, seen)
  }
  return (
    <View class="flex-row flex-wrap items-center gap-2">
      <Button id={id} compact variant={confirming() ? "danger" : "outline"} disabled={s.blocked()}
        label={(confirming() ? t("confirm_36f33ada") + " · " : "") + t(endLabels[p.action])}
        onPress={() => confirming() ? accept() : revision.set(s.state()?.revision)} />
      <If when={confirming()}>
        <Button id={id + "-cancel"} compact label={t("cancel_2cd0f3be")} onPress={() => revision.set(undefined)} />
      </If>
    </View>
  )
}

function Status(p: { session: Session }) {
  const s = p.session
  const host = () => s.state()?.host, worker = () => s.state()?.worker
  return (
    <View class="gap-2">
      <If when={!!host()}>
        <Text class={typography.subtitle}>{host()?.cluster + " · " + host()?.address}</Text>
        <Text class={typography.muted}>
          {t("pairing_online_count")
            .replace("{{online}}", String(host()?.members.filter(m => m.online).length))
            .replace("{{total}}", String(host()?.members.length))}
          {host()?.roles.length ? " · " + host()?.roles.join(", ") : ""}
        </Text>
        <Each of={host()?.members ?? []} key={m => JSON.stringify([m.id, m.label, m.mode])}>
          {member => (
            <View class="flex-row flex-wrap items-center gap-2">
              <Text class="min-w-32 flex-1 text-sm text-foreground">
                {member().label + " · " + t(modeLabels[member().mode]) + " · " + t(member().online ? "pairing_online" : "pairing_offline")}
              </Text>
              <EndAccess session={s} action="revoke" member={member().id} />
            </View>
          )}
        </Each>
        <EndAccess session={s} action="stop" />
      </If>
      <If when={!!s.state()?.invitation}>
        <ActiveInvitation session={s} />
      </If>
      <If when={!!worker()}>
        <Text class={typography.subtitle}>{t(workerPhases[worker()!.phase])}</Text>
        <Text class={typography.body}>
          {[worker()?.cluster, t(modeLabels[worker()!.mode])].filter(Boolean).join(" · ")}
        </Text>
        <If when={worker()?.phase === "confirm" && !s.stale()}>
          <Text class="font-mono text-lg text-foreground" testID="pair-worker-code">{worker()?.code}</Text>
        </If>
        <If when={!!worker()?.error}>
          <Text class="text-sm text-destructive">{t(workerErrors[worker()!.error!])}</Text>
        </If>
        <EndAccess session={s} action="leave" />
      </If>
    </View>
  )
}

function Panel(p: { session: Session }) {
  const s = p.session
  const editor = signal<"invite" | "join" | undefined>(undefined)
  effect(() => {
    // A fresh status can confirm a decision after its original reply was lost.
    // Do not bring the old editor back after the user later cancels or leaves.
    const active = editor()
    if ((active === "invite" && s.state()?.invitation) || (active === "join" && s.state()?.worker)) editor.set(undefined)
  })
  const back = () => { editor.set(undefined); s.error.set(undefined) }
  const close = () => { if (!s.busy()) s.close() }
  return (
    <DialogFrame guardDismiss backdropId="pair-backdrop" width={610} title={t("pairing_title")} onDismiss={close}>
      <View class="shrink gap-3 rounded-xl border border-border bg-background p-4">
        <View class="flex-row items-center gap-2">
          <Text class="min-w-0 flex-1 text-base font-semibold text-foreground">{t("pairing_title")}</Text>
          <Button compact id="pair-refresh" label={t("refresh_aee88743")} disabled={s.busy()} onPress={() => void s.refresh()} />
        </View>
        <If when={!!s.error()}>
          <Text testID="pair-error" class="text-sm text-destructive">{t(s.error()!)}</Text>
        </If>
        <Scroll class="min-h-0 shrink" style={{ maxHeight: Math.max(180, windowSize().height * 0.68) }}>
          <View class="gap-3">
            <Text class={typography.muted}>{t("pairing_session")}</Text>
            <If when={!!s.state()}>
              <If when={!editor()}>
                <View class="flex-row flex-wrap gap-2">
                  <If when={!s.state()?.invitation}>
                    <Button id="pair-invite" label={t("pairing_invite")} disabled={s.blocked()} onPress={() => editor.set("invite")} />
                  </If>
                  <If when={!s.state()?.worker}>
                    <Button id="pair-join" label={t("pairing_join")} disabled={s.blocked()} onPress={() => editor.set("join")} />
                  </If>
                </View>
              </If>
              <If when={editor() === "invite" && !s.state()?.invitation}>
                <InviteWorker session={s} close={back} />
              </If>
              <If when={editor() === "join" && !s.state()?.worker}>
                <JoinWorker session={s} close={back} />
              </If>
              <Status session={s} />
            </If>
          </View>
        </Scroll>
        <View class="flex-row justify-end">
          <Button compact id="pair-close" label={t("close_3fd47edc")} disabled={s.busy()} onPress={close} />
        </View>
      </View>
    </DialogFrame>
  )
}

export function WorkerPairing(p: WorkerProps) {
  const session = workerPairing(p)
  return (
    <If when={session.available()}>
      <Button compact id="pair-open" label={t("pairing_title")} disabled={p.disabled} onPress={session.open} />
      <If when={session.opened()}><Panel session={session} /></If>
    </If>
  )
}
