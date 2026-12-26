import { RequestBadge } from "./RequestBadge"
import { createMemo, Show } from "solid-js"
import { effectiveStatus, type TicketState } from "@services/tickets/state"
import type { PendingRequest } from "@services/tickets/types"
import { createUiLocale, createUiText } from "../../shell/uiText"
import type { TicketWorkController } from "./createTicketWork"

const requestLabels = {
  open: "ticket_pending_999a459c", answered: "ticket_answered_474c9878", approved: "ticket_approved_b42cb548",
  denied: "ticket_denied_f098218a", superseded: "ticket_superseded_30474a79", expired: "ticket_expired_2fe0e333",
  consumed: "ticket_authorization_used_c8eb44e4",
} as const

const primary = "min-h-9 rounded-lg bg-[var(--workspace-accent,var(--primary))] px-3 py-1.5 text-sm font-medium text-[color:var(--workspace-accent-foreground,var(--primary-foreground))] hover:opacity-90 focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50"

export function RequestCard(props: { controller: TicketWorkController; state: TicketState; request: PendingRequest }) {
  const text = createUiText()
  const locale = createUiLocale()
  const answer = () => props.controller.answerDraft(props.request)
  const setAnswer = (value: string) => props.controller.setAnswerDraft(props.request, value)
  const status = () => effectiveStatus(props.state, props.request)
  const title = () => props.state.works[props.request.work_id]?.ticket.contract.title ?? text("supervisor_work_tab")
  const retry = () => props.controller.uncertain[props.request.id]
  const busy = () => props.controller.busy[props.request.id] === true
  const disabled = () => !props.controller.canRespond || busy() || status() !== "open" || !!retry()
  const approval = createMemo(() => props.request.kind.kind === "approval" ? props.request.kind : null)
  return <article data-testid={"ticket-request-" + props.request.id} class="min-w-0 space-y-2.5 rounded-xl border border-border bg-background p-3 text-sm [overflow-wrap:anywhere]">
    <header class="flex flex-wrap items-center gap-2 pe-8">
      <Show when={status() === "open"} fallback={
        <span class="rounded-md bg-muted px-1.5 py-1 text-xs text-muted-foreground">{text(requestLabels[status()])}</span>
      }>
        <span class="sr-only">{text(requestLabels.open)} </span>
        <RequestBadge kind={props.request.kind.kind} />
      </Show>
      <h4 class="min-w-0 flex-[1_1_7rem] font-semibold">{title()}</h4>
    </header>
    <p class="whitespace-pre-wrap break-words">{props.request.prompt}</p>

    <Show when={approval()}>{(detail) => <>
      <dl class="grid grid-cols-[fit-content(35%)_minmax(0,1fr)] gap-x-3 gap-y-1.5 rounded-lg bg-muted/60 p-2.5 text-xs leading-relaxed [&>dt]:text-muted-foreground">
        <dt>{text("ticket_action_be37d841")}</dt><dd>{detail().action.kind} → {detail().action.target}</dd>
        <Show when={detail().action.amount}><dt>{text("ticket_amount_ffc62430")}</dt><dd>{detail().action.amount}</dd></Show>
        <dt>{text("permission_978cbca6")}</dt><dd>{new Intl.ListFormat(locale()).format(detail().action.permissions) || text("ticket_no_additional_permissions_25c9693a")}</dd>
        <dt>{text("ticket_risk_af75e78c")}</dt><dd>{detail().action.risk}</dd>
      </dl>
      <Show when={status() === "open"}>
        <div class="flex flex-wrap gap-2">
          <button type="button" disabled={disabled()} class={primary} onClick={() => void props.controller.respond(props.request, { kind: "approval", fingerprint: detail().fingerprint, approve: true })}>{text("ticket_approve_this_action_5615724b")}</button>
          <button type="button" disabled={disabled()} class="min-h-9 rounded-lg border border-border px-3 py-1.5 hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50" onClick={() => void props.controller.respond(props.request, { kind: "approval", fingerprint: detail().fingerprint, approve: false })}>{text("deny_136de7a8")}</button>
        </div>
      </Show>
    </>}</Show>

    <Show when={status() === "open" && !approval()}>
      <form class="flex flex-wrap gap-2" onSubmit={(event) => {
        event.preventDefault()
        const request = props.request
        const value = answer().trim()
        if (!value || disabled()) return
        void props.controller.respond(request, { kind: "question", answer: value }).then((ok) => {
          if (ok) props.controller.setAnswerDraft(request, "")
        })
      }}>
        <input aria-label={text("ticket_answer_label", { title: title() })} placeholder={text("ticket_answer_f3f51264")}
          value={answer()} onInput={(event) => setAnswer(event.currentTarget.value)} disabled={disabled()}
          class="min-h-9 min-w-0 flex-[1_1_8rem] rounded-lg border border-input bg-background px-2.5 py-1.5 placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50" />
        <button type="submit" disabled={disabled() || !answer().trim()} class={primary}>{text(busy() ? "sending_364970d8" : "ticket_answer_f3f51264")}</button>
      </form>
    </Show>
    <Show when={retry()}>{(command) =>
      <div class="mt-2 text-muted-foreground">
        <p>{text("ticket_the_previous_send_is_not_confirmed__e67f22cb")}</p>
        <button type="button" disabled={!props.controller.canRespond || busy()} class="underline disabled:opacity-50" onClick={() => void props.controller.respond(props.request, command().decision)}>{text("ticket_confirm_the_outcome_of_this_request_26ab1d31")}</button>
      </div>
    }</Show>
    <Show when={props.request.answer}><p class="mt-2 whitespace-pre-wrap text-muted-foreground">{text("ticket_saved__cfe6f505")}{props.request.answer}</p></Show>
    <details class="text-xs text-muted-foreground">
      <summary class="cursor-pointer">{text(approval() ? "supervisor_work_submission_diagnostics" : "supervisor_work_diagnostics")}</summary>
      <p class="mt-1">{text("ticket_request_metadata", { kind: approval() ? text("approve_8cbe697b") : text("ticket_question_33a8618c"), generation: props.request.generation, revision: props.request.prompt_revision })}</p>
      <Show when={approval()}>{(detail) =>
        <dl class="mt-1"><dt>{text("ticket_data_5440f742")}</dt><dd class="break-all font-mono">{detail().action.data_hash}</dd></dl>
      }</Show>
    </details>
  </article>
}
