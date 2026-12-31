import { currentRequest } from "../../src/services/tickets/workTimeline"
import { projectText } from "./locales/project"
import { text, localize } from "./preferences"
import { computed, cleanup, signal, Text, View } from "nsh"
import { Button, Modal, TextField } from "../lotus-kit"
import { ProjectArtifacts } from "./ProjectArtifacts"
import { ProjectSubmissionReport, type ReportAccess } from "./ProjectSubmissionReport"
import { approval, type RequestDecision } from "./ProjectReview"
import type { ProjectClient } from "./ProjectService"
import type { Details, TicketScope } from "./ProjectTickets"
import { behindReply, draftQuestion, pendingReply, type ReplyVisit } from "./TicketReplies"

const muted = "text-sm text-muted-foreground"
const title = "text-base font-medium text-foreground"

export function ProjectHistory(props: {
  visit?: ReplyVisit
  data: Details
  summary?: { id?: string | null; included: boolean }
  diagnostics?: boolean
  focused?: boolean
  scope: TicketScope | null
  api: ProjectClient
  reports?: ReportAccess
  origin: string
  disabled: boolean
  replyAllowed: (request: RequestDecision["request"]) => boolean
  respond: (decision: RequestDecision) => Promise<"retry" | undefined> | void
  reference?: (request: { work_id: string; id: string; title: string }) => void
}) {
  const view = () => props.data
  // The Supervisor card already identifies the current attempt. Do not leak
  // an unconfirmed worker back through a second, unscoped history list.
  const history = computed(() => {
    const { ticket, assignments } = view()
    const summary = props.summary
    if (!summary) return assignments ?? []
    if (!summary.included || !props.diagnostics) return []
    const ids = new Set<string>()
    const duplicates = new Set<string>()
    for (const a of assignments) {
      if (ids.has(a.id)) duplicates.add(a.id)
      ids.add(a.id)
    }
    return assignments.filter(a => a.id !== summary.id && !duplicates.has(a.id) && a.work_id === ticket.id)
  })
  const submissions = computed(() => {
    const { ticket, submissions } = view()
    if (!props.summary || props.diagnostics) return submissions
    return submissions.filter(r => r.id === ticket.accepted_submission || r.id === ticket.current_submission)
  })
  function resultLabel(result: Details["submissions"][number]) {
    const t = view().ticket
    if (result.stale !== false || result.work_id !== t.id || result.generation !== t.generation ||
        result.contract_revision !== t.contract_revision || t.archived)
      return text("ticket_previous_submission_for_reference_only_8540a39f")
    if (t.state === "accepted" && result.id === t.accepted_submission) return text("ticket_accepted_submission_a269d4af")
    if (t.state === "submitted" && result.id === t.current_submission) return text("ticket_submitted_awaiting_acceptance_14447588")
    return text("ticket_previous_submission_for_reference_only_8540a39f")
  }
  const disabled = () => props.disabled
  const stale = () => !!props.scope?.overview && behindReply(props.origin, props.scope, props.scope.overview.snapshot)
  const replyAllowed = (req: RequestDecision["request"]) => !stale() && props.replyAllowed(req)
  const requestLabel = (req: RequestDecision["request"]) => {
    if (req.status !== "open") return req.status
    return currentRequest(view().ticket, req) ? text("ticket_pending_999a459c") : text("ticket_superseded_30474a79")
  }
  const prior = (req: RequestDecision["request"]) =>
    props.scope && pendingReply(props.api, props.origin, props.scope, req, props.visit)
  const retry = (req: RequestDecision["request"]) => {
    const held = prior(req)
    if (!held || held.blocked || disabled() || !replyAllowed(req)) return
    response.set({ request: req, reply: held.action, answer: held.answer })
  }
  const response = signal<RequestDecision | null>(null)
  const readFailed = signal(false)
  const submitting = signal(false)
  let alive = true
  cleanup(() => { alive = false })
  let editing: string | undefined
  function answer(request: RequestDecision["request"]) {
    const scope = props.scope
    editing = props.visit && scope?.binding && scope.overview
      ? draftQuestion(scope.binding, scope.overview.snapshot.authority_epoch, request) : undefined
    response.set({ request, reply: "answer", answer: editing ? props.visit?.edits?.get(editing) ?? "" : "" })
  }
  function dismiss() {
    if (submitting()) return
    response.set(null)
    if (editing) props.visit?.edits?.delete(editing)
    editing = undefined
    readFailed.set(false)
  }
  const replyLabel = () =>
    response()?.reply === "approve"
      ? projectText("approve")
      : response()?.reply === "deny"
        ? projectText("deny")
        : projectText("reply")
  async function sendReply() {
    const decision = response()
    if (
      !decision || submitting() ||
      !replyAllowed(decision.request) ||
      disabled() ||
      (decision.reply === "answer" && !decision.answer.trim())
    )
      return
    submitting.set(true)
    readFailed.set(false)
    const result = await props.respond(decision)
    if (!alive || response() !== decision) return
    if (result === "retry") readFailed.set(true)
    else {
      response.set(null)
      editing = undefined
    }
    submitting.set(false)
  }
  return (
    <View class="gap-2">
      <If when={stale()}>
        <Text class={muted}>{projectText("refreshResult")}</Text>
      </If>
      <If when={props.summary && history().length > 0}>
        <Text class={title}>{text("assignment_health_history")}</Text>
      </If>
      <Each of={history()} key={(a) => a.id}>
        {(a) => <Text class={muted}>{a().state + " · " + (a().runtime?.session_id || a().id)}</Text>}
      </Each>
      <Each of={view()?.requests ?? []} key={(r) => r.id}>
        {(r) => (
          <View class="gap-2">
            <Text class={title}>
              {requestLabel(r()) + " · " + r().prompt}
            </Text>
            <If when={!!approval(r())}>
              <Text class={muted}>{approval(r())?.kind + " → " + approval(r())?.target}</Text>
              <Text class={muted}>
                {projectText("risk") +
                  " · " +
                  approval(r())?.risk +
                  "　" +
                  projectText("permissions") +
                  " · " +
                  (approval(r())?.permissions?.join(localize("、", ", ", "、", "、", ", ", ", ")) ||
                    text("ticket_no_additional_permissions_25c9693a"))}
              </Text>
              <If when={!!approval(r())?.amount}>
                <Text class={muted}>{projectText("amount") + " · " + approval(r())?.amount}</Text>
              </If>
              <Text class={muted}>{projectText("digest") + " · " + approval(r())?.data_hash}</Text>
            </If>
            <If when={!!r().answer}>
              <Text class={muted}>{projectText("answer") + " · " + r().answer}</Text>
            </If>
            <If when={!stale() && !!props.reference && !prior(r()) && currentRequest(view().ticket, r())}>
              <Button
                compact
                id={"work-reference-" + r().id}
                label={projectText("reference")}
                disabled={disabled()}
                onPress={() =>
                  props.reference?.({ work_id: r().work_id, id: r().id, title: view().ticket.contract.title })
                }
              />
            </If>
            <If when={!submitting() && !stale() && !!prior(r()) && currentRequest(view().ticket, r())}>
              <Text class={muted} testID={"work-uncertain-" + r().id}>
                {text(prior(r())?.blocked
                  ? "ticket_the_previous_send_is_not_confirmed_confirm_th_1c3020b9"
                  : "ticket_the_send_outcome_is_not_confirmed_retrying_wi_25b2c47f")}
              </Text>
              <If when={replyAllowed(r()) && !prior(r())?.blocked}>
                <Button compact id={"work-retry-" + r().id} label={text("retry_b8784c8d")}
                  disabled={disabled()} onPress={() => retry(r())} />
              </If>
            </If>
            <If when={replyAllowed(r()) && !prior(r())}>
              <View class="flex-row flex-wrap gap-2">
                <If
                  when={!!approval(r())}
                  else={
                    <Button
                      compact
                      id={"work-answer-" + r().id}
                      label={projectText("reply")}
                      disabled={disabled()}
                      onPress={() => answer(r())}
                    />
                  }
                >
                  <Button
                    compact
                    id={"work-approve-" + r().id}
                    label={projectText("approve")}
                    disabled={disabled()}
                    onPress={() => response.set({ request: r(), reply: "approve", answer: "" })}
                  />
                  <Button
                    compact
                    id={"work-deny-" + r().id}
                    label={text("deny_136de7a8")}
                    disabled={disabled()}
                    onPress={() => response.set({ request: r(), reply: "deny", answer: "" })}
                  />
                </If>
              </View>
            </If>
          </View>
        )}
      </Each>
      <Each of={submissions()} key={(r) => r.id}>
        {(r) => (
          <View class="gap-1">
            <If when={!!props.summary}>
              <Text class={muted}>{resultLabel(r())}</Text>
            </If>
            <If when={!props.summary || props.diagnostics}>
              <Text class={muted}>{text("project_work_controls_submission") + " · " + r().id}</Text>
              <Text class={muted}>{r().evidence?.join("\n")}</Text>
            </If>
            <If when={!!props.reports && !disabled() && !stale() && props.reports.allowed()}>
              <ProjectSubmissionReport access={props.reports!} item={r()} />
            </If>
            <ProjectArtifacts
              api={props.api}
              origin={props.origin}
              artifacts={r().artifacts ?? []}
              diagnostics={props.diagnostics}
              resultTitle={props.summary ? props.focused ? view().ticket.contract.title : "" : undefined}
              disabled={disabled()}
            />
          </View>
        )}
      </Each>
      <If when={!view()?.assignments?.length && !view()?.requests.length && !view()?.submissions.length}>
        <Text class={muted}>{projectText("noHistory")}</Text>
      </If>
      <If when={!!response()}>
        <Modal
          title={replyLabel()}
          action={replyLabel()}
          cancel={dismiss}
          busy={submitting()}
          confirm={() => void sendReply()}
          danger={response()?.reply === "approve"}
          subject={view().ticket.contract.title}
          disabled={disabled() || (response()?.reply === "answer" && !response()?.answer.trim())}
        >
          <Text class={title}>{response()?.request.prompt}</Text>
          <If when={submitting()}><Text role="status" class={muted}>{text("followups_saving")}</Text></If>
          <If when={readFailed()}>
            <Text class="text-sm text-destructive" accessibilityLiveRegion="polite">{projectText("loadFailed")}</Text>
          </If>
          <If
            when={response()?.reply === "answer"}
            else={
              <Text class={muted}>
                {response()
                  ? approval(response()!.request)?.kind +
                    " → " +
                    approval(response()!.request)?.target +
                    " · " +
                    projectText("risk") +
                    " " +
                    approval(response()!.request)?.risk
                  : ""}
              </Text>
            }
          >
            <If when={!editing && !!response() && !!prior(response()!.request)?.answer} else={
              <TextField
                testID="work-answer"
                disabled={submitting()}
                accessibilityLabel={projectText("answer")}
                placeholder={projectText("typeAnswer")}
                value={response()?.answer ?? ""}
                onChange={(e) => {
                  const current = response()
                  if (!current || submitting()) return
                  response.set({ ...current, answer: e.value })
                  if (props.visit && editing) {
                    if (e.value) (props.visit.edits ??= new Map()).set(editing, e.value)
                    else props.visit.edits?.delete(editing)
                  }
                }}
              />
            }>
              <Text testID="work-retry-answer" class={muted}>{response()?.answer}</Text>
            </If>
          </If>
        </Modal>
      </If>
    </View>
  )
}
