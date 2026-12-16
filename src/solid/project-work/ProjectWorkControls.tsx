import { createMemo, createSignal, createUniqueId, For, Show } from "solid-js"
import {
  commandMatches, deadlineInstant, planningValue, workDeadlineStatus, workPriorities,
  type ControlCapability, type WorkControlCopy, type WorkPlanningDraft,
  type ProjectWorkOwnerControlsProps, type ProjectWorkPlanningControlsProps,
  type WorkOwnerAction, type WorkOwnerIntent, type WorkPlanningQuery, type WorkRequestReceipt, type WorkRequestStatus,
} from "@/lib/project-work/projectWorkControls"
import { Button } from "../ui/button"

export type {
  ProjectWorkOwnerControlsProps, ProjectWorkPlanningControlsProps, WorkAcceptanceConfirmation,
  WorkOwnerAction, WorkOwnerIntent, WorkUserAcceptance,
} from "@/lib/project-work/projectWorkControls"

const controlClass = "min-w-0 w-full rounded-md border bg-background px-3 py-2 text-sm disabled:opacity-50 outline-none focus-visible:ring-2 focus-visible:ring-ring"

function capabilityReason(capability: ControlCapability, fallback: string) {
  return capability.available ? null : capability.reason || fallback
}

function createWorkRequestGuard(activeIds: () => readonly string[]) {
  const sent = new Set<string>()
  let inFlight: string | undefined
  const [local, setLocal] = createSignal<{ id: string; phase: "submitting" | "uncertain" } | null>(null)
  const relevant = createMemo(() => {
    const status = local()
    return status && activeIds().includes(status.id) ? status : null
  })
  const send = async (id: string, callback: () => Promise<WorkRequestReceipt>) => {
    if (activeIds().some((active) => sent.has(active)) || (inFlight && activeIds().includes(inFlight))) return
    sent.add(id)
    inFlight = id
    setLocal({ id, phase: "submitting" })
    try {
      const receipt = await callback()
      // Delivery evidence alone does not change authoritative Work state.
      if (receipt.operationId !== id) throw new Error("Mismatched operation receipt")
      setLocal((current) => current?.id === id ? null : current)
    } catch {
      setLocal((current) => current?.id === id ? { id, phase: "uncertain" } : current)
    } finally {
      if (inFlight === id) inFlight = undefined
    }
  }
  return {
    send,
    sent: (id?: string) => Boolean(id && sent.has(id)),
    operationId: () => relevant()?.id ?? null,
    submitting: () => relevant()?.phase === "submitting",
    uncertain: () => relevant()?.phase === "uncertain",
  }
}
type RequestGuard = ReturnType<typeof createWorkRequestGuard>

export function WorkRequestFeedback(props: {
  status: WorkRequestStatus
  guard?: RequestGuard
  copy: WorkControlCopy
  onReload?: () => void
  onReconcile?: (operationId: string) => void
}) {
  const status = createMemo<WorkRequestStatus>(() => {
    const id = props.guard?.operationId()
    if (id && props.guard?.uncertain() && ["idle", "requested", "awaiting_ack"].includes(props.status.phase)) {
      return { phase: "outcome_unknown", operationId: id }
    }
    return props.status
  })
  const result = () => {
    const value = status()
    return value.phase === "idle" ? null : value
  }
  const reload = () => ["conflict", "denied", "outcome_unknown", "failed"].includes(status().phase)
  const label = (phase: Exclude<WorkRequestStatus["phase"], "idle">) => ({
    requested: props.copy.requestSent, awaiting_ack: props.copy.awaitingAck, acknowledged: props.copy.acknowledged,
    conflict: props.copy.conflict, denied: props.copy.denied, outcome_unknown: props.copy.outcomeUnknown, failed: props.copy.failed,
  })[phase]
  return (
    <div class="space-y-2 text-sm">
      <Show when={props.guard?.submitting()}><p role="status">{props.copy.submitting}</p></Show>
      <Show when={result()}>{(value) => (
        <div role={reload() ? "alert" : "status"} class="break-words">
          <p>{label(value().phase)}</p>
          <p class="text-xs text-muted-foreground">{props.copy.operation}: <span class="break-all">{value().operationId}</span></p>
          <Show when={value().detail}><p>{value().detail}</p></Show>
        </div>
      )}</Show>
      <Show when={reload() && (props.onReload || props.onReconcile)}>
        <div class="flex flex-wrap gap-2">
          <Show when={props.onReload}><Button type="button" variant="outline" onClick={props.onReload}>{props.copy.reload}</Button></Show>
          <Show when={props.onReconcile && result()}>{(value) => (
            <Button type="button" variant="outline" onClick={() => props.onReconcile?.(value().operationId)}>{props.copy.reconcile}</Button>
          )}</Show>
        </div>
      </Show>
    </div>
  )
}

export function ProjectWorkQueryFields(props: {
  query: WorkPlanningQuery
  copy: WorkControlCopy
  disabled?: boolean
  defaultOrderLabel?: string
  onChange: (query: WorkPlanningQuery) => void
}) {
  const id = createUniqueId()
  const board = () => props.defaultOrderLabel !== undefined
  const labelClass = () => board() ? "min-w-0 flex-[1_1_9rem] space-y-1 text-xs" : "min-w-0 space-y-1"
  const update = (query: Partial<WorkPlanningQuery>) => props.onChange({ ...props.query, ...query })
  return (
    <fieldset disabled={props.disabled} aria-labelledby={id}
      class={board() ? "flex min-w-0 flex-wrap gap-2" : "grid min-w-0 gap-3 border-t pt-3 sm:grid-cols-2"}>
      <legend id={id} class={board() ? "sr-only" : "px-1 font-medium"}>{props.copy.query}</legend>
      <label class={labelClass()}>
        <span>{props.copy.order}</span>
        <select class={controlClass} data-testid={board() ? "project-work-order" : undefined}
          value={props.query.order ?? ""} onChange={(event) => {
            const select = event.currentTarget
            update({ order: select.value ? select.value as NonNullable<WorkPlanningQuery["order"]> : null })
            select.value = props.query.order ?? ""
          }}>
          <Show when={board()}><option value="">{props.defaultOrderLabel}</option></Show>
          <option value="updated">{props.copy.orderUpdated}</option>
          <option value="priority">{props.copy.orderPriority}</option>
          <option value="expected_completion">{props.copy.orderDeadline}</option>
        </select>
      </label>
      <label class={labelClass()}>
        <span>{props.copy.filterPriority}</span>
        <select class={controlClass} data-testid={board() ? "project-work-priority-filter" : undefined}
          value={props.query.priority ?? "all"} onChange={(event) => {
            const select = event.currentTarget
            update({ priority: select.value === "all" ? null : select.value as WorkPlanningDraft["priority"] })
            select.value = props.query.priority ?? "all"
          }}>
          <option value="all">{props.copy.allPriorities}</option>
          <For each={workPriorities}>{(priority) => <option value={priority}>{props.copy.priorities[priority]}</option>}</For>
        </select>
      </label>
      <label class={labelClass()}>
        <span>{props.copy.filterDeadline}</span>
        <select class={controlClass} data-testid={board() ? "project-work-deadline-filter" : undefined}
          value={props.query.deadline} onChange={(event) => {
            const select = event.currentTarget
            update({ deadline: select.value as WorkPlanningQuery["deadline"] })
            select.value = props.query.deadline
          }}>
          <option value="any">{props.copy.anyDeadline}</option>
          <option value="overdue" disabled={deadlineInstant(props.query.asOf) === null}>{props.copy.overdueOnly}</option>
          <Show when={!board()}><option value="unset">{props.copy.unsetOnly}</option></Show>
        </select>
      </label>
    </fieldset>
  )
}

export function ProjectWorkPlanningControls(props: ProjectWorkPlanningControlsProps) {
  const id = createUniqueId()
  const copy = () => props.copy
  const guard = createWorkRequestGuard(() => props.command ? [props.command.operationId] : [])
  const value = createMemo(() => planningValue(props.draft))
  // An unstarted Work has generation zero and still has owner planning fields.
  const matchesPlanning = () => commandMatches(props.command, props.work, 0)
  const busy = () => (props.request.phase !== "idle" && !(props.editorOnly && props.request.phase === "acknowledged"))
    || guard.submitting() || guard.uncertain() || guard.sent(props.command?.operationId)
  const writable = () => props.owner && props.editCapability.available && props.current !== null && matchesPlanning() && !busy()
  const unchanged = () => Boolean(value() && props.current && value()!.priority === props.current.priority
    && value()!.expectedCompletionAt === props.current.expectedCompletionAt)
  const deadline = () => workDeadlineStatus(props.current?.expectedCompletionAt, props.query.asOf, props.work.state)
  const deadlineLabel = () => ({ unknown: copy().deadlineUnknown, unset: copy().deadlineUnset, invalid: copy().deadlineInvalid,
    as_of_unknown: copy().asOfUnknown, overdue: copy().overdue, within_deadline: copy().withinDeadline, terminal: copy().terminalDeadline })[deadline()]
  const editReason = () => !props.owner ? copy().ownerRequired : !props.editCapability.available ? props.editCapability.reason || copy().unsupported
    : props.current === null ? copy().unsupported : !matchesPlanning() ? copy().unavailableContext : null
  const updateDraft = (value: Partial<WorkPlanningDraft>) => {
    if (props.onDraftPatch) props.onDraftPatch(value)
    else props.onDraftChange({ ...props.draft, ...value })
  }
  const save = () => {
    const planning = value(), command = props.command
    if (writable() && planning && !unchanged() && command) void guard.send(command.operationId, () => props.onSavePlanning(planning, command))
  }
  return (
    <section aria-labelledby={`${id}-title`} class="min-w-0 space-y-4 rounded-xl border bg-background p-4 text-sm" data-testid="project-work-planning-controls">
      <h3 id={`${id}-title`} class="font-semibold">{copy().planning}</h3>
      <Show when={!props.editorOnly}>
        <div class="space-y-1 break-words" aria-label={copy().currentPlanning}>
          <p>{copy().priority}: {props.current ? copy().priorities[props.current.priority] : copy().unsupported}</p>
          <p>{copy().desiredDeadline}: <Show when={props.current} fallback={copy().deadlineUnknown}>{(current) => (
            <Show when={current().expectedCompletionAt !== null} fallback={copy().deadlineUnset}>
              <time class="break-all" datetime={deadlineInstant(current().expectedCompletionAt) !== null ? current().expectedCompletionAt! : undefined}>
                {current().expectedCompletionAt || copy().deadlineInvalid}
              </time>
            </Show>
          )}</Show></p>
          <p class={deadline() === "overdue" ? "font-medium text-destructive" : "text-muted-foreground"} data-deadline-status={deadline()}>{deadlineLabel()}</p>
        </div>
      </Show>
      <form class="space-y-3" onSubmit={(event) => { event.preventDefault(); save() }}>
        <fieldset disabled={!writable()} class="grid min-w-0 gap-3 sm:grid-cols-2">
          <label class="min-w-0 space-y-1">
            <span>{copy().priority}</span>
            <select class={controlClass} value={props.draft.priority}
              onChange={(event) => {
                const select = event.currentTarget
                updateDraft({ priority: select.value as WorkPlanningDraft["priority"] })
                select.value = props.draft.priority
              }}>
              <For each={workPriorities}>{(priority) => <option value={priority}>{copy().priorities[priority]}</option>}</For>
            </select>
          </label>
          <div class="min-w-0 space-y-1">
            <label for={`${id}-deadline`}>{copy().desiredDeadline}</label>
            <input id={`${id}-deadline`} class={controlClass} type="text" value={props.draft.expectedCompletionAt}
              placeholder="2026-10-18T18:00:00+08:00" aria-describedby={`${id}-deadline-help${value() ? "" : ` ${id}-deadline-error`}`}
              aria-invalid={value() ? "false" : "true"} onInput={(event) => updateDraft({ expectedCompletionAt: event.currentTarget.value })} />
            <button type="button" class="rounded px-1 py-1 text-xs underline disabled:opacity-50 outline-none focus-visible:ring-2 focus-visible:ring-ring"
              disabled={!props.draft.expectedCompletionAt} onClick={() => updateDraft({ expectedCompletionAt: "" })}>{copy().clearDeadline}</button>
          </div>
        </fieldset>
        <p id={`${id}-deadline-help`} class="text-xs text-muted-foreground">{copy().deadlineHelp}</p>
        <Show when={!value()}><p id={`${id}-deadline-error`} role="alert" class="text-destructive">{copy().invalidDeadline}</p></Show>
        <Show when={editReason()}><p role="status" class="text-muted-foreground">{editReason()}</p></Show>
        <Show when={props.reviewDraft && props.request.phase === "idle"}>
          <Button type="button" size="sm" variant="outline" onClick={props.onReload}>{copy().reload}</Button>
        </Show>
        <Button type="submit" size="sm" disabled={!writable() || !value() || unchanged()}>{copy().savePlanning}</Button>
      </form>
      <WorkRequestFeedback status={props.request} guard={guard} copy={copy()} onReload={props.onReload} onReconcile={props.onReconcile} />
      <Show when={!props.editorOnly}>
        <ProjectWorkQueryFields disabled={!props.queryCapability.available} query={props.query} copy={copy()} onChange={props.onQueryChange} />
        <p class="text-xs text-muted-foreground">{copy().serverQueryHelp}</p>
        <Show when={!props.queryCapability.available}>
          <p role="status" class="text-xs text-muted-foreground">{capabilityReason(props.queryCapability, copy().unsupported)}</p>
        </Show>
        <p class="break-all text-xs text-muted-foreground">{copy().asOf}: {
          deadlineInstant(props.query.asOf) !== null ? <time datetime={props.query.asOf!}>{props.query.asOf}</time> : copy().asOfUnknown
        }</p>
      </Show>
    </section>
  )
}

export function ProjectWorkOwnerControls(props: ProjectWorkOwnerControlsProps) {
  const id = createUniqueId()
  const copy = () => props.copy
  const ids = createMemo(() => Object.values(props.commands).map((command) => command.operationId))
  const guard = createWorkRequestGuard(ids)
  const busy = () => props.request.phase !== "idle" || guard.submitting() || guard.uncertain() || ids().some(guard.sent)
  const acceptanceSafe = createMemo(() => {
    const current = props.acceptance
    return Boolean(props.work.state === "submitted" && current && current.stopGuardEnforced === true && current.processStopped === true && !current.stale
      && current.generation === props.work.generation && current.submissionId && current.submissionId === props.work.currentSubmissionId
      && current.contractRevision === props.work.contractRevision && Number.isSafeInteger(current.contractRevision) && current.contractRevision >= 1)
  })
  const confirmed = createMemo(() => {
    const current = props.acceptance, confirmation = props.acceptanceConfirmation
    return Boolean(current && confirmation && current.submissionId === confirmation.submissionId
      && current.generation === confirmation.generation && current.contractRevision === confirmation.contractRevision)
  })
  const allowed = (action: WorkOwnerAction) => props.owner && props.capabilities[action].available && commandMatches(props.commands[action], props.work)
    && !busy() && (action !== "accept" || (acceptanceSafe() && confirmed()))
  const requestAction = (action: WorkOwnerAction) => {
    const command = props.commands[action]
    if (!allowed(action) || !command) return
    const current = props.acceptance
    const intent: WorkOwnerIntent | null = action !== "accept" ? { kind: action } : current ? { kind: "accept", source: "user",
      submissionId: current.submissionId, generation: current.generation,
      contractRevision: current.contractRevision, unverifiedItems: [...current.unverifiedItems],
    } : null
    if (intent) void guard.send(command.operationId, () => props.onRequestAction(intent, command))
  }
  const confirm = (checked: boolean) => {
    const current = props.acceptance
    props.onAcceptanceConfirmationChange(checked && current ? {
      submissionId: current.submissionId, generation: current.generation, contractRevision: current.contractRevision,
    } : null)
  }
  return (
    <section aria-labelledby={`${id}-title`} class={props.embedded ? "min-w-0 text-sm" : "min-w-0 space-y-3 rounded-xl border bg-background p-4 text-sm"} data-testid="project-work-owner-controls">
      <div class={props.embedded ? "sr-only" : "contents"}>
      <h3 id={`${id}-title`} class="font-semibold">{copy().ownerControls}</h3>
      <p>{copy().actualState}: <strong data-testid="work-authoritative-state">{copy().states[props.work.state]}</strong>{
        !props.acceptanceOnly && (props.work.paused === true ? ` · ${copy().paused}` : props.work.paused === null ? ` · ${copy().pauseUnknown}` : "")
      }</p>
      </div>
      <Show when={!props.acceptanceOnly}><p class="text-xs text-muted-foreground">{copy().actualStateHelp}</p></Show>
      <Show when={!props.owner}><p role="status">{copy().ownerRequired}</p></Show>
      <Show when={!props.acceptanceOnly}>
        <div class="flex flex-wrap gap-2">
          <For each={["pause", "resume", "cancel"] as const}>{(action) => (
            <div class="min-w-0 max-w-full space-y-1">
              <Button type="button" size="sm" variant={action === "cancel" ? "destructive" : "outline"}
                disabled={!allowed(action)} onClick={() => requestAction(action)}>{copy()[action]}</Button>
              <Show when={!props.capabilities[action].available} fallback={
                <Show when={!commandMatches(props.commands[action], props.work)}><p class="max-w-xs text-xs text-muted-foreground">{copy().unavailableContext}</p></Show>
              }><p class="max-w-xs break-words text-xs text-muted-foreground">{capabilityReason(props.capabilities[action], copy().unsupported)}</p></Show>
            </div>
          )}</For>
        </div>
      </Show>
      <div class="min-w-0 space-y-2 border-t pt-3">
        <Show when={props.showAcceptance !== false && (!props.acceptanceOnly || props.work.state !== "accepted")}>
          <Show when={!props.embedded && props.acceptance}>{(current) => (
            <>
              <p class="break-all">{copy().submission}: {current().submissionId}</p>
              <p class="font-medium">{copy().evidence}</p>
              <Show when={current().evidence.length} fallback={<p>{copy().evidenceNotRecorded}</p>}>
                <ul class="list-inside list-disc break-words"><For each={current().evidence}>{(item) => <li>{item}</li>}</For></ul>
              </Show>
              <p class="font-medium">{copy().unverified}</p>
              <Show when={current().unverifiedItems.length} fallback={<p class="text-muted-foreground">{copy().noUnverifiedRecorded}</p>}>
                <ul class="list-inside list-disc break-words"><For each={current().unverifiedItems}>{(item) => <li>{item}</li>}</For></ul>
              </Show>
            </>
          )}</Show>
          <Show when={!props.embedded}><p class="text-xs text-muted-foreground">{copy().userAcceptance}</p></Show>
          <Show when={!acceptanceSafe()}><p role="status" class="text-xs text-muted-foreground">{copy().completionGuard}</p></Show>
          <Show when={!props.acceptanceOnly && !props.capabilities.accept.available}>
            <p role="status" class="text-xs text-muted-foreground">{capabilityReason(props.capabilities.accept, copy().unsupported)}</p>
          </Show>
          <label class="flex items-start gap-2">
            <input type="checkbox" class="mt-1" checked={confirmed()} disabled={!props.owner || !props.capabilities.accept.available || !acceptanceSafe() || busy()}
              onChange={(event) => {
                const confirmation = event.currentTarget
                confirm(confirmation.checked)
                confirmation.checked = confirmed()
              }} />
            <span>{copy().acceptanceConfirmation}</span>
          </label>
          <Button type="button" size="sm" disabled={!allowed("accept")} onClick={() => requestAction("accept")}>{copy().accept}</Button>
        </Show>
        <Show when={props.work.state === "accepted" && props.acceptedByUser}><p class="font-medium">{copy().acceptedByUser}</p></Show>
      </div>
      <WorkRequestFeedback status={props.request} guard={guard} copy={copy()} onReload={props.onReload} onReconcile={props.onReconcile} />
    </section>
  )
}
