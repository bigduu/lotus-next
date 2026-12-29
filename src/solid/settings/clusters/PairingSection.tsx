import { Link2, Monitor, X } from "@lucide/solid"
import { createSignal, For, Show } from "solid-js"
import { uiList } from "@shared/i18n/text"
import { Button } from "../../ui/button"
import { createPairing, type Pairing } from "./createPairing"
import { ActiveInvitation, InviteDevice } from "./InviteDevice"
import { JoinWorker } from "./JoinWorker"
import { modeLabels, workerErrors, workerPhases, type PairingStatus } from "./pairingSnapshot"

const endLabels = { stop: "pairing_stop", leave: "pairing_leave", revoke: "pairing_revoke" } as const

function EndAccess(props: {
  pairing: Pairing
  command: { action: "stop" | "leave" } | { action: "revoke"; id: string }
}) {
  const { text, status, busy, act } = props.pairing
  const [reviewed, setReviewed] = createSignal<string>()
  return <div class="flex flex-wrap items-center gap-1">
    <Show when={reviewed() && reviewed() === status()?.revision} fallback={
      <Button type="button" size="sm" variant="ghost" disabled={busy()} onClick={() => setReviewed(status()?.revision)}>
        {text(endLabels[props.command.action])}
      </Button>
    }>
      <Button type="button" size="sm" variant="destructive" disabled={busy()} onClick={() => void act(props.command, reviewed())}>
        {text("confirm_36f33ada")} · {text(endLabels[props.command.action])}
      </Button>
      <Button type="button" size="sm" variant="ghost" disabled={busy()}
        onClick={() => setReviewed(undefined)}>{text("cancel_2cd0f3be")}</Button>
    </Show>
  </div>
}

function HostStatus(props: { host: NonNullable<PairingStatus["host"]>; pairing: Pairing }) {
  const { text } = props.pairing
  return <div class="space-y-1">
    <div class="flex flex-wrap items-center gap-2">
      <div class="min-w-40 flex-1">
        <p class="text-sm font-medium">{props.host.cluster} · {props.host.address}</p>
        <p class="settings-help">{text("pairing_online_count", {
          online: props.host.members.filter(member => member.online).length, total: props.host.members.length,
        })} · {uiList(props.host.roles)}</p>
      </div>
      <EndAccess pairing={props.pairing} command={{ action: "stop" }} />
    </div>
    <ul>
      <For each={props.host.members} keyed={member => member.id}>{member =>
        <li class="flex flex-wrap items-center gap-2">
          <div class="min-w-32 flex-1">
            <p class="text-sm">{member().label}</p>
            <p class="settings-help">
              {text(member().online ? "pairing_online" : "pairing_offline")} · {text(modeLabels[member().mode])}
            </p>
          </div>
          <EndAccess pairing={props.pairing} command={{ action: "revoke", id: member().id }} />
        </li>
      }</For>
    </ul>
  </div>
}

function WorkerStatus(props: { worker: NonNullable<PairingStatus["worker"]>; pairing: Pairing }) {
  const { text } = props.pairing
  return <div class="flex flex-wrap items-center gap-2">
    <div class="min-w-40 flex-1 space-y-1" role="status">
      <p class="text-sm font-medium">{text(workerPhases[props.worker.phase])}</p>
      <p class="settings-help">{[props.worker.cluster, props.worker.model, text(modeLabels[props.worker.mode])].filter(Boolean).join(" · ")}</p>
      <Show when={!props.pairing.busy() && props.worker.code}>{code =>
        <code class="select-all text-xl font-medium tracking-widest">{code()}</code>
      }</Show>
      <Show when={props.worker.phase === "error" && props.worker.error}>{error =>
        <p class="text-xs text-destructive">{text(workerErrors[error()])}</p>
      }</Show>
    </div>
    <EndAccess pairing={props.pairing} command={{ action: "leave" }} />
  </div>
}

export function PairingSection() {
  const pairing = createPairing()
  const { text, status, busy, error } = pairing
  const [panel, setPanel] = createSignal<"invite" | "join">()
  function close() {
    pairing.clearError()
    setPanel(undefined)
  }
  return <Show when={status() || error()}>
    <section class="space-y-3 py-3 [overflow-wrap:anywhere]" aria-label={text("pairing_title")}>
      <div class="flex flex-wrap items-center gap-2">
        <h3 class="settings-subheading min-w-32 flex-1">{text("pairing_title")}</h3>
        <Show when={status() && !status()?.invitation && panel() !== "invite"}>
          <Button type="button" size="sm" variant="secondary" disabled={busy()} onClick={() => setPanel("invite")}>
            <Link2 class="size-3.5" aria-hidden="true" />{text("pairing_invite")}
          </Button>
        </Show>
        <Show when={status() && !status()?.worker && panel() !== "join"}>
          <Button type="button" size="sm" variant="secondary" disabled={busy()} onClick={() => setPanel("join")}>
            <Monitor class="size-3.5" aria-hidden="true" />{text("pairing_join")}
          </Button>
        </Show>
      </div>
      <Show when={error()}>{message =>
        <div role="alert" class="flex items-center gap-2 text-xs text-destructive">
          <span class="flex-1">{text(message())}</span>
          <Show when={message() !== "pairing_load_failed"} fallback={
            <Button type="button" size="sm" variant="secondary" onClick={() => void pairing.refresh()}>{text("retry_b8784c8d")}</Button>
          }>
            <Button type="button" size="sm" variant="ghost" aria-label={text("dismiss_notification_d301bc12")}
              onClick={pairing.clearError}><X class="size-4" /></Button>
          </Show>
        </div>
      }</Show>
      <Show when={status()}>
        <p class="settings-help">{text("pairing_session")}</p>
        <Show when={status()?.host}>{host => <HostStatus host={host()} pairing={pairing} />}</Show>
        <Show when={status()?.invitation} fallback={
          <Show when={panel() === "invite"}><InviteDevice pairing={pairing} close={close} /></Show>
        }>{invitation => <ActiveInvitation invitation={invitation()} pairing={pairing} />}</Show>
        <Show when={status()?.worker} fallback={
          <Show when={panel() === "join"}><JoinWorker pairing={pairing} close={close} /></Show>
        }>{worker => <WorkerStatus worker={worker()} pairing={pairing} />}</Show>
      </Show>
    </section>
  </Show>
}
