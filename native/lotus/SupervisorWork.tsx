import { text as tr } from "./preferences"
import { supervisorLabels as labels, ticketState } from "./SupervisorLabels"
import { cleanup, computed, signal, Text, untracked, View } from "nsh"
import type { IngressPreview } from "../../src/services/tickets/types"
import { Button, Card, Modal, SelectField, TextField } from "../lotus-kit"
import { workColor } from "./ProjectBoard"
import { ProjectHistory } from "./ProjectHistory"
import { reviewable } from "./ProjectReview"
import { projectError, type ProjectClient } from "./ProjectService"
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
interface Props {
  api: ProjectClient
  origin: string
  initial: TicketScope
  initialOpen?: boolean
  focus?: string
  locked: boolean
  lock: (value: boolean) => void
  updated: (scope: TicketScope) => void
  reference?: (request: { work_id: string; id: string; title: string }) => void
}

export function SupervisorWork(props: Props) {
  const service = supervisorTickets(props.api)
  const opened = signal(false),
    busy = signal(false),
    error = signal(""),
    receipt = signal("")
  const scope = signal<WorkScope | null>(null),
    partial = signal(false),
    rows = signal<Inspection[]>([])
  const selected = signal(props.focus ?? ""),
    filter = signal("all"),
    query = signal("")
  const preview = signal<IngressPreview | null>(null),
    dismiss = signal(false),
    budget = signal(false)
  const unavailable = () => props.locked || busy()
  const editable = () => !!scope() && writable(scope()!)
  const semantic = () => editable() && scope()?.capabilities?.semantic_messages_v1 === true
  const pending = () => scope()?.overview.data.pending_ingress
  const canDismiss = () => semantic() && !!preview() && !preview()?.proposal_saved && !pending()?.oldest?.proposal_saved
  const visible = computed(() =>
    rows().filter(({ view }) => {
      const t = view.ticket
      if (selected()) return t.id === selected()
      if (filter() === "pending" && !view.requests.some((r) => r.status === "open")) return false
      if (filter() === "submitted" && (t.state !== "submitted" || t.archived)) return false
      return (t.id + " " + t.contract.title + " " + t.contract.objective)
        .toLowerCase()
        .includes(query().trim().toLowerCase())
    }),
  )
  let live = true
  cleanup(() => {
    live = false
  })

  function reset() {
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
    props.updated(fresh)
    const result = await service.search(fresh)
    const records: Inspection[] = []
    let incomplete = result.partial
    // Bound concurrent fixed-commit reads. One over-budget history must not
    // hide other work, or leave a partial snapshot open for request replies.
    for (let i = 0; i < result.rows.length && live; i += 4) {
      const batch = await Promise.all(
        result.rows.slice(i, i + 4).map((row) =>
          service.inspect(fresh, row).catch((e) => {
            if (!(e instanceof Error && e.message === "context_budget_exceeded")) throw e
            incomplete = true
            return null
          }),
        ),
      )
      for (const item of batch) if (item) records.push(item)
    }
    if (!live) return
    partial.set(incomplete)
    rows.set(records)
    scope.set(fresh)
  }
  async function run(action: () => Promise<void>, writing = false) {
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
        error.set(projectError(e, writing && !receipt()))
      }
    } finally {
      if (live) {
        busy.set(false)
        props.lock(false)
      }
    }
  }
  function save(action: () => Promise<string>) {
    if (!editable()) return
    void run(async () => {
      const text = await action()
      if (!live) return
      receipt.set(text)
      await load()
    }, true)
  }
  function review(item: Inspection, decision: Review) {
    const current = scope()
    if (!current || !rows().includes(item) || ("request" in decision && partial())) return
    save(async () => {
      const seq = await service.review(current, item, decision)
      return labels.processed + " " + item.view.ticket.id + " · " + labels.sequence + " " + seq
    })
  }
  async function readIngress() {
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
        <If when={!!scope() && !budget()}>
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
        <If when={!!pending()?.count}>
          <Card>
            <Text class="text-base font-medium text-foreground">{labels.unclassified + " · " + pending()?.count}</Text>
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
                options={[
                  { value: "all", label: labels.allTickets },
                  { value: "pending", label: labels.pending },
                  { value: "submitted", label: labels.submitted },
                ]}
              />
            </View>
          }
        >
          <Button
            id="supervisor-all"
            label={tr("supervisor_overview_all")}
            onPress={() => {
              selected.set("")
              query.set("")
              filter.set("all")
            }}
          />
        </If>
        <If when={!visible().length}>
          <Text class={muted}>{labels.noResults}</Text>
        </If>
        <Each of={visible()} key={(item) => item.view.ticket.id}>
          {(item) => (
            <WorkCard
              data={item()}
              api={props.api}
              origin={props.origin}
              disabled={unavailable()}
              editable={editable()}
              selected={!!selected()}
              focus={() => selected.set(item().view.ticket.id)}
              replyAllowed={(req) => editable() && !partial() && reviewable(scope()!, item().view.ticket, req)}
              review={(decision) => review(item(), decision)}
              reference={
                semantic() && scope()?.capabilities?.message_references_v1 === true ? props.reference : undefined
              }
            />
          )}
        </Each>
      </If>
    </View>
  )
}

function WorkCard(props: {
  data: Inspection
  api: ProjectClient
  origin: string
  disabled: boolean
  editable: boolean
  selected: boolean
  focus: () => void
  replyAllowed: (req: Inspection["view"]["requests"][number]) => boolean
  review: (decision: Review) => void
  reference?: Props["reference"]
}) {
  const t = () => props.data.view.ticket
  const verdict = signal<"accept" | "reject" | null>(null),
    reason = signal("")
  const canDecide = (op: string) => props.editable && props.data.grants.includes(op)
  const valid = () =>
    !props.disabled &&
    !!verdict() &&
    canDecide(verdict()!) &&
    (verdict() === "accept" || (reason().trim().length > 0 && reason().trim().length <= 512))
  function submit() {
    const op = verdict()
    if (!op || !valid()) return
    verdict.set(null)
    props.review({ op, reason: reason() })
  }
  return (
    <Card>
      <Text testID={"global-ticket-" + t().id} class="text-base font-medium text-foreground">
        {t().contract.title}
      </Text>
      <Text class={muted} style={{ color: workColor(t().state) }}>
        {t().id + " · " + ticketState(t().state) + (t().archived ? " · " + labels.archived : "")}
      </Text>
      <Text class="text-sm text-foreground">{t().contract.objective}</Text>
      <If when={!!t().blocked?.reason}>
        <Text class={muted}>{t().blocked?.reason}</Text>
      </If>
      <If when={!!t().contract.acceptance?.length}>
        <Text class={muted}>{labels.criteria + " · " + t().contract.acceptance.join(" · ")}</Text>
      </If>
      <If when={!props.selected}>
        <Button
          compact
          id={"global-focus-" + t().id}
          label={labels.focus}
          disabled={props.disabled}
          onPress={props.focus}
        />
      </If>
      <ProjectHistory
        data={props.data.view}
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
          cancel={() => verdict.set(null)}
          confirm={submit}
          disabled={!valid()}
        >
          <If when={verdict() === "reject"}>
            <TextField
              testID="global-reason"
              accessibilityLabel={labels.reason}
              placeholder={labels.reasonHint}
              value={reason()}
              onChange={(e) => reason.set(e.value)}
            />
          </If>
        </Modal>
      </If>
    </Card>
  )
}
