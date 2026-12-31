import { behindReply, checkReplyAuthority, clearReplyTexts, reconcileReplies, type ReplyVisit } from "./TicketReplies"
import { accessDenied } from "./ProjectPatrol"
import { currentRequest, executionLabels, workExecutionRecord } from "../../src/services/tickets/workTimeline"
import { checkAdvance, filters, stageLabel, supervisorTimeline } from "./SupervisorTimeline"
import { text as tr } from "./preferences"
import type { WorkReference } from "./SupervisorIngress"
import { supervisorLabels as labels, ticketState } from "./SupervisorLabels"
import { cleanup, computed, signal, Text, untracked, View, type ViewRef } from "nsh"
import type { IngressPreview } from "../../src/services/tickets/types"
import { Button, Card, Modal, SelectField, TextField } from "../lotus-kit"
import { workColor } from "./ProjectBoard"
import { ProjectHistory } from "./ProjectHistory"
import { WorkLink } from "./WorkLink"
import { reviewable } from "./ProjectReview"
import { projectError, projectErrorKey, type ProjectClient } from "./ProjectService"
import { projectText } from "./locales/project"
import type { TicketScope } from "./ProjectTickets"
import { SupervisorBudget } from "./SupervisorBudget"
import {
  supervisorTickets,
  verifyScope,
  writable,
  type Inspection,
  type Review,
  type WorkScope,
} from "./SupervisorTickets"

const muted = "text-sm text-muted-foreground"
export type SupervisorVisit = ReplyVisit & { focus: string; observed?: WorkScope }
interface Props {
  visit?: SupervisorVisit
  api: ProjectClient
  origin: string
  initial: TicketScope
  initialOpen?: boolean
  focus?: string
  focused: (value: boolean) => void
  locked: boolean
  lock: (value: boolean) => void
  updated: (scope: TicketScope) => void
  reference?: (request: WorkReference) => void
}

export function SupervisorWork(props: Props) {
  const visit: SupervisorVisit = props.visit ?? { focus: props.focus ?? "" }
  const service = supervisorTickets(props.api, visit)
  const opened = signal(false),
    busy = signal(false),
    error = signal(""),
    receipt = signal("")
  const scope = signal<WorkScope | null>(null),
    partial = signal(false),
    rows = signal<Inspection[]>([])
  const selected = signal(visit.focus),
    filter = signal("all"),
    query = signal("")
  const preview = signal<IngressPreview | null>(null),
    dismiss = signal(false),
    budget = signal(false)
  const unavailable = () => props.locked || busy()
  const editable = () => !!scope() && writable(scope()!)
  const semantic = () => editable() && scope()?.capabilities?.semantic_messages_v1 === true
  const pending = () => scope()?.overview.data.pending_ingress
  const canDismiss = () => !selected() && semantic() && !!preview() && !preview()?.proposal_saved && !pending()?.oldest?.proposal_saved
  const visible = computed(() => supervisorTimeline(rows(), selected(), filter(), query(), partial()))
  let back: ViewRef | undefined
  const destinations = new Map<string, ViewRef>()
  function follow(id: string, from: string) {
    requestAnimationFrame(() => {
      if (!live || unavailable() || selected() !== id) return
      const target = id ? back : destinations.get(from)
      target?.focus()
      target?.reveal({ vertical: "nearest", animated: false })
    })
  }
  function select(id: string) {
    if (unavailable()) return
    const from = selected()
    selected.set(id)
    visit.focus = id
    props.focused(!!id)
    preview.set(null)
    dismiss.set(false)
    budget.set(false)
    follow(id, from)
  }
  let live = true, committed = 0
  function citation(): Props["reference"] {
    const source = scope()
    if (partial() || !semantic() || source?.capabilities?.message_references_v1 !== true || !props.reference) return
    return request => {
      if (live && !partial() && !unavailable() && scope() === source) props.reference?.({
        ...request, binding: { ...source.binding, epoch: source.overview.snapshot.authority_epoch },
      })
    }
  }
  cleanup(() => {
    live = false
  })

  cleanup(props.api.onAccessLost(() => {
    clearReplyTexts(visit)
    if (live && scope()) {
      reset()
      receipt.set("")
      error.set(projectText("forbidden"))
    }
  }))
  function reset() {
    destinations.clear()
    back = undefined
    props.focused(true)
    scope.set(null)
    rows.set([])
    partial.set(false)
    preview.set(null)
    dismiss.set(false)
    budget.set(false)
  }
  async function load(first = false) {
    reset()
    const fresh = first ? verifyScope(props.initial) : await service.read()
    if (!live) return
    const observed = visit.observed
    checkReplyAuthority(visit, observed, fresh)
    if (behindReply(props.origin, fresh, fresh.overview.snapshot)) throw Error("conflict")
    if (observed) {
      checkAdvance(observed, fresh, committed)
      if (fresh.overview.snapshot.authority_epoch !== observed.overview.snapshot.authority_epoch) committed = 0
    }
    visit.observed = fresh
    props.updated(fresh)
    const result = await service.search(fresh)
    const batch = await service.inspections(fresh, result.rows, () => live)
    const { records } = batch
    const incomplete = result.partial || batch.incomplete
    if (!live) return
    if (behindReply(props.origin, fresh, fresh.overview.snapshot)) throw Error("conflict")
    if (!incomplete) for (const item of records) reconcileReplies(props.origin, fresh, item.view.requests)
    partial.set(incomplete)
    rows.set(records)
    scope.set(fresh)
    props.focused(!!selected())
    if (first && selected()) follow(selected(), "")
  }
  async function run(action: () => Promise<void>, writing = () => false) {
    if (!live || unavailable()) return
    opened.set(true)
    error.set("")
    receipt.set("")
    busy.set(true)
    props.lock(true)
    try {
      await action()
    } catch (e) {
      if (live) {
        reset()
        const disabled = e instanceof Error && e.message === "scopeOff"
        if (disabled || accessDenied(e)) {
          receipt.set("")
          clearReplyTexts(visit)
        }
        error.set(disabled ? projectText("scopeOff") : projectError(e, writing() && !receipt()))
      }
    } finally {
      if (live) {
        busy.set(false)
        props.lock(false)
      }
    }
  }
  function save(action: () => Promise<string | undefined>, writing = () => true) {
    if (!editable()) return
    return run(async () => {
      const text = await action()
      if (!live || text === undefined) return
      receipt.set(text)
      await load()
    }, writing)
  }
  async function review(item: Inspection, decision: Review): Promise<"retry" | undefined> {
    const current = scope()
    const active = () => live && scope() === current && rows().includes(item) && !partial() && props.api.admitted()
    if (!current || !active()) return
    let sent = false, retry = false
    await save(async () => {
      let send: () => Promise<number>
      try {
        send = await service.prepareReview(props.origin, current, item, decision)
      } catch (e) {
        if (active() && !accessDenied(e) && !(e instanceof Error && e.message === "scopeOff") &&
            projectErrorKey(e) === "loadFailed") {
          retry = true
          return
        }
        throw e
      }
      if (!active()) return
      sent = true
      const seq = await send()
      committed = seq
      return labels.processed + " " + item.view.ticket.id + " · " + labels.sequence + " " + seq
    }, () => sent)
    return retry ? "retry" : undefined
  }
  async function readIngress() {
    if (selected()) return
    const value = await service.ingress(scope()!)
    if (live) preview.set(value)
  }
  function ignore() {
    const current = scope(),
      message = preview()
    if (!current || !message || !dismiss() || !canDismiss()) return
    dismiss.set(false)
    save(async () => {
      await service.dismiss(current, message)
      return labels.ignored
    })
  }
  untracked(() => {
    if (props.initialOpen) void run(() => load(true))
  })
  return (
    <View class="gap-2">
      <View class="flex-row flex-wrap gap-2">
        <Button
          id="supervisor-work"
          label={opened() ? labels.refreshTickets : tr("supervisor_overview_all")}
          disabled={unavailable()}
          onPress={() => void run(() => load())}
        />
        <If when={!!scope() && !budget() && !selected()}>
          <Button
            id="supervisor-budget"
            label={labels.budget}
            disabled={unavailable()}
            onPress={() => budget.set(true)}
          />
        </If>
      </View>
      <If when={busy()}>
        <Text class={muted}>{labels.checking}</Text>
      </If>
      <If when={!!error()}>
        <Text testID="supervisor-work-error" class="text-sm text-destructive">
          {error()}
        </Text>
      </If>
      <If when={!!receipt()}>
        <Text testID="supervisor-receipt" class={muted}>
          {receipt()}
        </Text>
      </If>
      <If when={!!scope()}>
        <If when={budget()}>
          <SupervisorBudget
            api={props.api}
            scope={scope()!}
            tickets={rows().map((item) => item.view.ticket)}
            disabled={unavailable()}
            close={() => budget.set(false)}
            save={save}
          />
        </If>
        <If when={!selected() && !!pending()?.count}>
          <Card>
            <Text class="text-base font-medium text-foreground">{labels.unclassified + " · " + pending()?.count}</Text>
            <Text class={muted}>{labels.previewOnly}</Text>
            <If
              when={!!preview()}
              else={
                <Button
                  id="ingress-preview"
                  label={labels.oldest}
                  disabled={unavailable()}
                  onPress={() => void run(readIngress)}
                />
              }
            >
              <Text class="text-sm text-foreground">{preview()?.text}</Text>
              <If
                when={canDismiss()}
                else={
                  <Text class={muted}>
                    {preview()?.proposal_saved || pending()?.oldest?.proposal_saved
                      ? labels.proposalSaved
                      : labels.readOnly}
                  </Text>
                }
              >
                <Button
                  id="ingress-dismiss"
                  label={labels.dismiss}
                  disabled={unavailable()}
                  onPress={() => dismiss.set(true)}
                />
              </If>
            </If>
            <If when={dismiss()}>
              <Modal
                title={labels.dismissTitle}
                action={labels.dismissConfirm}
                description={preview()?.text}
                disabled={unavailable() || !canDismiss()}
                cancel={() => dismiss.set(false)}
                confirm={ignore}
              />
            </If>
          </Card>
        </If>
        <If when={partial()}>
          <Text class={muted}>{labels.partial}</Text>
        </If>
        <If
          when={!!selected()}
          else={
            <View class="gap-2">
              <TextField
                testID="supervisor-work-query"
                accessibilityLabel={labels.search}
                placeholder={labels.query}
                value={query()}
                onChange={(e) => query.set(e.value)}
              />
              <SelectField
                id="supervisor-work-filter"
                label={labels.filter}
                value={filter()}
                onChange={filter.set}
                options={filters()}
              />
            </View>
          }
        >
          <WorkLink
            id="supervisor-all"
            focusRef={ref => { back = ref }}
            label={tr("supervisor_overview_all")}
            disabled={unavailable()}
            onPress={() => select("")}
          />
        </If>
        <If when={!editable()}>
          <Text class={muted}>{labels.readOnly}</Text>
        </If>
        <If when={!visible().length}>
          <Text class={muted}>{labels.noResults}</Text>
        </If>
        <Each of={visible()} key={(group) => group.stage}>
          {(group) => (
            <View class="gap-2">
              <If when={!selected()}>
                <Text class="text-sm font-semibold text-foreground" testID={"stage-" + group().stage}>
                  {stageLabel(group().stage) + " · " + group().items.length}
                </Text>
              </If>
              <Each of={group().items} key={(item) => item.view.ticket.id}>
                {(item) => (
                  <WorkCard
                    visit={visit}
                    data={item()}
                    api={props.api}
                    origin={props.origin}
                    scope={scope()!}
                    disabled={unavailable()}
                    editable={editable() && !partial()}
                    selected={!!selected()}
                    complete={!partial() && !behindReply(props.origin, scope()!, scope()!.overview.snapshot)}
                    target={ref => destinations.set(item().view.ticket.id, ref)}
                    focus={() => select(item().view.ticket.id)}
                    replyAllowed={(req) => editable() && !partial() && reviewable(scope()!, item().view.ticket, req)}
                    review={(decision) => review(item(), decision)}
                    reference={citation()}
                  />
                )}
              </Each>
            </View>
          )}
        </Each>
      </If>
    </View>
  )
}

function knownState(state: string): state is keyof typeof executionLabels {
  return Object.hasOwn(executionLabels, state)
}

function WorkCard(props: {
  visit?: ReplyVisit
  data: Inspection
  scope: WorkScope
  api: ProjectClient
  origin: string
  disabled: boolean
  editable: boolean
  selected: boolean
  complete: boolean
  target: (ref: ViewRef) => void
  focus: () => void
  replyAllowed: (req: Inspection["view"]["requests"][number]) => boolean
  review: (decision: Review) => Promise<"retry" | undefined>
  reference?: Props["reference"]
}) {
  const t = () => props.data.view.ticket
  const diagnostics = signal(false)
  const snapshot = computed(() => workExecutionRecord(props.data.view))
  const execution = computed(() => {
    const record = snapshot()
    const assignment = record.assignment
    if (!assignment) return tr(record.included && !record.id ? "work_execution_none" : "work_execution_unconfirmed")
    const state = knownState(assignment.state) ? executionLabels[assignment.state] : "work_execution_unknown"
    const raw = assignment.runtime?.session_id
    const session = typeof raw === "string" ? raw.trim() : ""
    return [
      tr("work_execution_record") + " · " + tr(state),
      session && tr(record.worker ? "work_execution_worker_session" : "work_execution_session") + " · " + session,
      assignment.process_stopped === true && tr("work_execution_stopped"),
    ].filter(Boolean).join("\n")
  })
  const verdict = signal<"accept" | "reject" | null>(null),
    reason = signal(""),
    submitting = signal(false),
    readFailed = signal(false)
  const canDecide = (op: string) => props.editable && props.data.grants.includes(op)
  const valid = () =>
    !props.disabled &&
    !submitting() &&
    !!verdict() &&
    canDecide(verdict()!) &&
    (verdict() === "accept" || (reason().trim().length > 0 && reason().trim().length <= 512))
  function dismiss() {
    if (submitting()) return
    verdict.set(null)
    readFailed.set(false)
  }
  async function submit() {
    const op = verdict()
    if (!op || !valid()) return
    submitting.set(true)
    readFailed.set(false)
    const result = await props.review({ op, reason: reason() })
    if (result === "retry") readFailed.set(true)
    else verdict.set(null)
    submitting.set(false)
  }
  return (
    <Card>
      <Text testID={"global-ticket-" + t().id} class="text-base font-medium text-foreground">
        {t().contract.title}
      </Text>
      <Text class={muted} style={{ color: workColor(t().state) }}>
        {ticketState(t().state) + (t().archived ? " · " + labels.archived : "")}
      </Text>
      <If when={props.selected && props.complete && !props.disabled && t().state === "accepted" && !t().archived &&
        t().kind === "work" && !props.data.view.requests.some(r => currentRequest(t(), r))}>
        <Text testID={"global-settled-" + t().id} class={muted}>{labels.settled}</Text>
      </If>
      <Text class="text-sm text-foreground">{t().contract.objective}</Text>
      <If when={!!t().blocked?.reason}>
        <Text class={muted}>{t().blocked?.reason}</Text>
      </If>
      <If when={!!t().contract.acceptance?.length}>
        <Text class={muted}>{labels.criteria + " · " + t().contract.acceptance.join(" · ")}</Text>
      </If>
      <If when={!props.selected}>
        <WorkLink
          id={"global-focus-" + t().id}
          focusRef={props.target}
          label={labels.focus}
          accessibilityLabel={labels.focus + " · " + t().contract.title}
          disabled={props.disabled}
          onPress={props.focus}
        />
      </If>
      <WorkLink
        id={"global-diagnostics-" + t().id}
        expanded={diagnostics()}
        accessibilityLabel={tr("supervisor_work_diagnostics") + " · " + t().contract.title}
        label={(diagnostics() ? "− " : "+ ") + tr("supervisor_work_diagnostics")}
        onPress={() => diagnostics.set(!diagnostics())}
      />
      <If when={diagnostics()}>
        <Text class={muted}>{t().id}</Text>
        <If when={t().kind === "work" && (t().state === "active" || !!t().active_assignment || !!t().current_submission || !!t().accepted_submission)}>
          <Text testID={"global-execution-" + t().id} class={muted}>{execution()}</Text>
        </If>
      </If>
      <ProjectHistory
        visit={props.visit}
        data={props.data.view}
        summary={snapshot()}
        diagnostics={diagnostics()}
        focused={props.selected}
        scope={props.scope}
        api={props.api}
        origin={props.origin}
        disabled={props.disabled}
        replyAllowed={props.replyAllowed}
        respond={props.review}
        reference={props.reference}
      />
      <View class="flex-row flex-wrap gap-2">
        <If when={canDecide("accept")}>
          <Button
            id={"global-accept-" + t().id}
            label={labels.accept}
            disabled={props.disabled}
            onPress={() => verdict.set("accept")}
          />
        </If>
        <If when={canDecide("reject")}>
          <Button
            id={"global-reject-" + t().id}
            label={labels.revise}
            disabled={props.disabled}
            onPress={() => {
              reason.set("")
              verdict.set("reject")
            }}
          />
        </If>
      </View>
      <If when={!!verdict()}>
        <Modal
          title={verdict() === "accept" ? labels.accept : labels.revise}
          action={labels.confirm}
          subject={t().contract.title}
          description={labels.submission + " · " + t().current_submission}
          cancel={dismiss}
          busy={submitting()}
          confirm={() => void submit()}
          disabled={!valid()}
        >
          <If when={submitting()}><Text role="status" class={muted}>{tr("followups_saving")}</Text></If>
          <If when={readFailed()}>
            <Text class="text-sm text-destructive" accessibilityLiveRegion="polite">{projectText("loadFailed")}</Text>
          </If>
          <If when={verdict() === "reject"}>
            <TextField
              testID="global-reason"
              disabled={submitting()}
              accessibilityLabel={labels.reason}
              placeholder={labels.reasonHint}
              value={reason()}
              onChange={(e) => { if (!submitting()) reason.set(e.value) }}
            />
          </If>
        </Modal>
      </If>
    </Card>
  )
}
