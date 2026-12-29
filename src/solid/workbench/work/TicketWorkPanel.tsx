import "./supervisor-work.css"
import ArrowLeft from "@lucide/solid/icons/arrow-left"
import RefreshCw from "@lucide/solid/icons/refresh-cw"
import { createEffect, createMemo, createSignal, For, onSettled, Show } from "solid-js"
import { getErrorMessage } from "@services/api"
import { ticketClient } from "@services/tickets/client"
import { artifactDownloadName } from "@services/tickets/artifactDownload"
import { effectiveStatus, type TicketState } from "@services/tickets/state"
import type { IngressPreview, PendingIngressMessage, PendingRequest, ScopeBinding } from "@services/tickets/types"
import { createUiText } from "../../shell/uiText"
import { WorkTokenLimitsSettings } from "./WorkTokenLimitsSettings"
import type { TicketWorkController } from "./createTicketWork"

import { WorkTimeline } from "./WorkTimeline"
import { ObjectiveOverview } from "./ObjectiveOverview"
import { RequestCard } from "./RequestCard"

function IngressReview(props: { binding: ScopeBinding; oldest: PendingIngressMessage; controller: TicketWorkController }) {
  const text = createUiText()
  const [message, setMessage] = createSignal<IngressPreview | null>(null)
  const [busy, setBusy] = createSignal(false)
  const [dismissed, setDismissed] = createSignal(false)
  const [error, setError] = createSignal<string | null>(null)
  let active = true
  onSettled(() => () => { active = false })

  async function review() {
    if (!props.controller.connected || busy()) return
    setBusy(true)
    setError(null)
    try {
      const preview = await ticketClient.inspectIngress(props.oldest.message_id)
      if (active && props.controller.connected && preview.message_id === props.oldest.message_id) setMessage(preview)
    } catch (failure) {
      if (active) setError(getErrorMessage(failure))
    } finally {
      if (active) setBusy(false)
    }
  }

  async function dismiss() {
    const current = message()
    if (!current || !props.controller.canSendIngress || current.proposal_saved || props.oldest.proposal_saved || busy() || dismissed()) return
    if (current.message_id !== props.oldest.message_id) return
    setBusy(true)
    setError(null)
    try {
      await ticketClient.dismissIngress(props.binding, current.message_id)
      if (active) setDismissed(true)
    } catch (failure) {
      if (active) setError(getErrorMessage(failure))
    } finally {
      if (active) await props.controller.refresh()
      if (active) setBusy(false)
    }
  }

  return <div class="mt-2 text-sm">
    <Show when={message()} fallback={
      <>
        <p class="mb-1 text-xs text-muted-foreground">{text("supervisor_work_ingress_hint")}</p>
        <button type="button" class="underline disabled:opacity-50" disabled={!props.controller.connected || busy()} onClick={() => void review()}>
          {text("supervisor_work_ingress_review")}
        </button>
      </>
    }>{(preview) => <>
      <p class="max-h-48 overflow-auto whitespace-pre-wrap break-words rounded-md bg-muted p-2">{preview().text}</p>
      <code class="my-1 block break-all text-xs text-muted-foreground">{preview().message_id}</code>
      <Show when={props.oldest.proposal_saved || preview().proposal_saved} fallback={
        <button type="button" class="underline disabled:opacity-50" disabled={!props.controller.canSendIngress || busy() || dismissed()} onClick={() => void dismiss()}>
          {text(dismissed() ? "supervisor_work_ingress_marked" : "supervisor_work_ingress_mark_chat")}
        </button>
      }><p class="text-muted-foreground">{text("supervisor_work_ingress_saved_proposal")}</p></Show>
    </>}</Show>
    <Show when={error()}><p role="alert" class="mt-1 text-destructive">{error()}</p></Show>
  </div>
}

interface TicketWorkPanelProps {
  controller: TicketWorkController
  onReference?: (request: PendingRequest) => void
  selectedWorkId?: string | null
  onSelectWork?: (id: string) => void
  onShowAll?: () => void
  onReady?: () => void
}

export function TicketWorkPanel(props: TicketWorkPanelProps) {
  const bindingKey = createMemo(() => {
    const binding = props.controller.state?.current.scope.binding
    return binding ? JSON.stringify([binding.supervisor_session_id, binding.scope_id, binding.binding_revision]) : null
  })
  createEffect(() => !!bindingKey(), (hasState) => { if (hasState) props.onReady?.() })
  return <Show when={bindingKey()} keyed>
    <Show when={props.controller.state}>{(state) =>
      <WorkOverview state={state()} controller={props.controller} onReference={props.onReference} selectedWorkId={props.selectedWorkId} onSelectWork={props.onSelectWork} onShowAll={props.onShowAll} />
    }</Show>
  </Show>
}

function WorkOverview(props: TicketWorkPanelProps & { state: TicketState }) {
  const text = createUiText()
  const [artifactError, setArtifactError] = createSignal<string | null>(null)
  const binding = () => props.state.current.scope.binding
  const scope = () => props.state.current.scope
  const overview = () => scope().overview.data
  const pending = () => overview().pending_ingress
  const oldestKey = () => pending()?.oldest?.message_id ?? null
  const selected = () => {
    const id = props.selectedWorkId
    const selectedTicket = id ? props.state.works[id]?.ticket : undefined
    return selectedTicket?.archived ? undefined : selectedTicket
  }
  const isHidden = (workId: string) => !!selected() && selected()?.id !== workId
  const history = createMemo(() => Object.values(props.state.requests).filter((request) =>
    !isHidden(request.work_id) && effectiveStatus(props.state, request) !== "open"))
  let active = true
  onSettled(() => () => { active = false })

  let panel!: HTMLElement
  createEffect(() => selected()?.id, () => { panel.scrollTop = 0 })

  async function downloadArtifact(hash: string, uri: string) {
    try {
      const blob = await ticketClient.artifact(hash)
      if (!active) return
      const href = URL.createObjectURL(blob)
      const link = document.createElement("a")
      link.href = href
      link.download = artifactDownloadName(hash, uri, blob.type)
      link.click()
      URL.revokeObjectURL(href)
    } catch {
      if (active) setArtifactError(text("ticket_the_artifact_could_not_be_read_refresh_and_tr_d3969eb3"))
    }
  }

  return <section ref={(element) => { panel = element }} aria-label={text("ticket_work_overview_223a6f34")} data-testid="ticket-work-overview" tabindex={-1}
    class="w-full min-w-0 overflow-y-auto bg-muted/30 p-4 outline-none [overflow-wrap:anywhere]">
    <div class="flex flex-wrap items-center justify-between gap-2">
      <Show when={selected() && props.onShowAll} fallback={
        <h2 class="text-base font-semibold">{text("ticket_work_overview_223a6f34")}</h2>
      }>
        <button type="button" onClick={() => props.onShowAll?.()} class="flex min-h-8 items-center gap-1 rounded text-sm font-medium hover:underline focus-visible:ring-2 focus-visible:ring-ring">
          <ArrowLeft class="size-4" aria-hidden="true" />{text("supervisor_work_back")}
        </button>
      </Show>
      <div class="flex flex-wrap items-center justify-end gap-2 text-muted-foreground">
        <Show when={props.state.current.snapshot.authority_epoch} keyed>{(authorityEpoch) =>
          <WorkTokenLimitsSettings binding={binding()} authorityEpoch={authorityEpoch}
            works={Object.values(props.state.works).map((view) => view.ticket)}
            canEdit={props.controller.canConfigureTokenLimits} />
        }</Show>
        <button type="button" class="flex size-8 items-center justify-center rounded-lg hover:bg-accent hover:text-accent-foreground focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50"
          aria-label={text("refresh_aee88743")} title={text("refresh_aee88743")} disabled={props.controller.refreshing} onClick={() => void props.controller.refresh()}>
          <RefreshCw class="size-4" aria-hidden="true" />
        </button>
      </div>
    </div>
    <Show when={!props.state.current.complete}><p role="status" class="text-sm text-muted-foreground">{text("ticket_only_some_work_is_shown_other_work_may_still__ee267ea7")}</p></Show>
    <Show when={!props.controller.connected}><p role="status" class="text-sm text-muted-foreground">{text("ticket_the_connection_is_not_confirmed_answers_and_a_aaac8c0d")}</p></Show>
    <Show when={!scope().mutation_enabled}><p role="status" class="text-sm text-muted-foreground">{text("supervisor_work_mutation_disabled")}</p></Show>
    <Show when={scope().health !== "writable"}><p role="status" class="text-sm text-muted-foreground">{text(scope().health === "read_only" ? "supervisor_work_storage_read_only" : "supervisor_work_storage_unconfirmed")}</p></Show>
    <Show when={!scope().dispatch_enabled}><p role="status" class="text-sm text-muted-foreground">{text("supervisor_work_dispatch_disabled")}</p></Show>
    <Show when={!selected() && (pending()?.count ?? 0) > 0}>
      <div class="my-3 rounded-lg border bg-card p-3">
        <p role="status" class="text-sm font-medium">{text("supervisor_work_pending_ingress", { count: pending()?.count })}</p>
        <Show when={oldestKey()} keyed>
          <Show when={pending()?.oldest}>{(oldest) => <IngressReview binding={binding()} oldest={oldest()} controller={props.controller} />}</Show>
        </Show>
      </div>
    </Show>
    <Show when={props.state.current.complete && props.controller.connected && overview().ticket_count === 0 && !Object.values(props.state.works).some((view) => !view.ticket.archived)}>
      <p role="status" class="my-2 text-sm text-muted-foreground">{text("supervisor_work_empty")}</p>
    </Show>
    <Show when={props.controller.error}><p role="alert" class="my-2 text-sm text-destructive">{props.controller.error}</p></Show>
    <WorkTimeline state={props.state} controller={props.controller} selectedId={selected()?.id}
      onSelectWork={props.onSelectWork} onReference={props.onReference} onDownload={downloadArtifact} />
    <Show when={artifactError()}><p role="alert">{artifactError()}</p></Show>
    <Show when={!selected() && props.controller.connected && scope().readable === true
      && scope().capabilities?.objective_world_v1 === true}>
      <ObjectiveOverview state={props.state} onSelectWork={props.onSelectWork} refresh={props.controller.refresh} />
    </Show>
    <p class="my-2 text-xs leading-relaxed text-muted-foreground">{text("supervisor_work_management_scope")}</p>
    <Show when={history().length > 0}>
      <details class="mt-3">
        <summary class="cursor-pointer text-xs">{text("ticket_history_label", { count: history().length })}</summary>
        <div class="mt-2 grid gap-3">
          <For each={history()} keyed={(request) => request.id}>{(request) =>
            <RequestCard controller={props.controller} state={props.state} request={request()} />
          }</For>
        </div>
      </details>
    </Show>
  </section>
}
