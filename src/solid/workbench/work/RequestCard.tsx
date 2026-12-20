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
  return <article data-testid={"ticket-request-" + props.request.id} class="rounded-lg bg-muted/50 p-3 text-sm [overflow-wrap:anywhere]">
    <div class="flex items-center justify-between gap-2"><strong>{title()}</strong><span>{text(requestLabels[status()])}</span></div>
    <div class="mb-2 text-xs text-muted-foreground">{text("ticket_request_metadata", { kind: approval() ? text("approve_8cbe697b") : text("ticket_question_33a8618c"), generation: props.request.generation, revision: props.request.prompt_revision })}</div>
    <p class="whitespace-pre-wrap break-words">{props.request.prompt}</p>

    <Show when={approval()}>{(detail) => <>
      <dl class="my-2 grid grid-cols-2 gap-2 text-xs">
        <dt>{text("ticket_action_be37d841")}</dt><dd>{detail().action.kind} → {detail().action.target}</dd>
        <Show when={detail().action.amount}><dt>{text("ticket_amount_ffc62430")}</dt><dd>{detail().action.amount}</dd></Show>
        <dt>{text("permission_978cbca6")}</dt><dd>{new Intl.ListFormat(locale()).format(detail().action.permissions) || text("ticket_no_additional_permissions_25c9693a")}</dd>
        <dt>{text("ticket_risk_af75e78c")}</dt><dd>{detail().action.risk}</dd>
      </dl>
      <details class="my-2 text-xs text-muted-foreground">
        <summary class="cursor-pointer">{text("supervisor_work_submission_diagnostics")}</summary>
        <dl class="mt-1"><dt>{text("ticket_data_5440f742")}</dt><dd class="break-all font-mono">{detail().action.data_hash}</dd></dl>
      </details>
      <Show when={status() === "open"}>
        <div class="mt-2 flex gap-2">
          <button type="button" disabled={disabled()} class="rounded-md border px-2 py-1 disabled:opacity-50" onClick={() => void props.controller.respond(props.request, { kind: "approval", fingerprint: detail().fingerprint, approve: true })}>{text("ticket_approve_this_action_5615724b")}</button>
          <button type="button" disabled={disabled()} class="rounded-md border px-2 py-1 disabled:opacity-50" onClick={() => void props.controller.respond(props.request, { kind: "approval", fingerprint: detail().fingerprint, approve: false })}>{text("deny_136de7a8")}</button>
        </div>
      </Show>
    </>}</Show>

    <Show when={status() === "open" && !approval()}>
      <form class="mt-2 flex gap-2" onSubmit={(event) => {
        event.preventDefault()
        const request = props.request
        const value = answer().trim()
        if (!value || disabled()) return
        void props.controller.respond(request, { kind: "question", answer: value }).then((ok) => {
          if (ok) props.controller.setAnswerDraft(request, "")
        })
      }}>
        <input aria-label={text("ticket_answer_label", { title: title() })} value={answer()} onInput={(event) => setAnswer(event.currentTarget.value)} disabled={disabled()} class="min-w-0 flex-1 rounded-md border bg-background px-2 py-1" />
        <button type="submit" disabled={disabled() || !answer().trim()} class="rounded-md border px-2 py-1 disabled:opacity-50">{text(busy() ? "sending_364970d8" : "ticket_answer_f3f51264")}</button>
      </form>
    </Show>
    <Show when={retry()}>{(command) =>
      <div class="mt-2 text-muted-foreground">
        <p>{text("ticket_the_previous_send_is_not_confirmed__e67f22cb")}</p>
        <button type="button" disabled={!props.controller.canRespond || busy()} class="underline disabled:opacity-50" onClick={() => void props.controller.respond(props.request, command().decision)}>{text("ticket_confirm_the_outcome_of_this_request_26ab1d31")}</button>
      </div>
    }</Show>
    <Show when={props.request.answer}><p class="mt-2 whitespace-pre-wrap text-muted-foreground">{text("ticket_saved__cfe6f505")}{props.request.answer}</p></Show>
  </article>
}
