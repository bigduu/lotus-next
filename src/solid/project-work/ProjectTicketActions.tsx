import { createSignal, For, onCleanup, Show } from "solid-js"

import { getBackendStorageScope, getErrorMessage, isApiError } from "@services/api"
import type { Maintenance } from "@services/tickets/ownerControlReceipts"
import { projectBoardClient, type ProjectBoardTicket } from "@services/tickets/projectBoard"
import { codingOperation, runInBamboo, runOptions, type RunOptions, updateTicket, validOutputs } from "@services/tickets/projectRun"
import type { SnapshotRef } from "@services/tickets/types"

import { createUiText } from "../shell/uiText"
import { Button } from "../ui/button"
import { createTicketMaintenance } from "./createTicketMaintenance"
import type { ControlResult } from "./ownerControlState"

// The board keys this component by project, snapshot and ticket revision.
// Leaving that scope invalidates any outstanding read, never a sent command.
export function ProjectTicketActions(props: {
  projectId: string
  ticket: ProjectBoardTicket
  snapshot: SnapshotRef
  canRun: boolean
  canClarify: boolean
  canConfigure: boolean
  maintenance: string[]
  boardBusy: boolean
  onRefresh: (cancelled?: boolean) => Promise<void>
  onResult: (result?: ControlResult) => void
}) {
  const text = createUiText()
  const control = createTicketMaintenance(props)
  const controller = new AbortController()
  onCleanup(() => controller.abort())
  const [resolution, setResolution] = createSignal("")
  const questions = () => props.canClarify ? props.ticket.draft_brief?.open_questions ?? [] : []
  const clarified = () => !!questions().length && !!resolution().trim() && new TextEncoder().encode(resolution().trim()).length <= 2048
  const [reason, setReason] = createSignal("")
  const [action, setAction] = createSignal<Maintenance | null>(null)
  const options = () => (["pause", "resume", "cancel", "reopen"] as const).filter((kind) => props.maintenance.includes(kind))
  const label = (kind: Maintenance) => text(({ pause: "project_work_controls_pause", resume: "project_work_controls_resume",
    cancel: "project_work_controls_cancel", reopen: "project_work_reopen" } as const)[kind])
  const [busy, setBusy] = createSignal(false)
  const [message, setMessage] = createSignal("")
  const [error, setError] = createSignal("")
  const [plan, setPlan] = createSignal<RunOptions | null>(null)
  const backend = getBackendStorageScope()
  const [coding, setCoding] = createSignal(false)
  const [path, setPath] = createSignal("")
  const [section, setSection] = createSignal("")
  const [outputs, setOutputs] = createSignal((props.ticket.required_new_files ?? []).join("\n"))
  const [consent, setConsent] = createSignal(false)
  const files = () => outputs().split("\n").map((line) => line.trim()).filter(Boolean)
  const locked = () => backend !== getBackendStorageScope() || props.boardBusy || busy() || !!message() || controller.signal.aborted
    || control.checking() || !!control.pending() || control.awaitingReadback()
  const configurable = () => props.canConfigure && props.ticket.contract.allowed_tools?.every((tool) => ["Task", "Read", "Write"].includes(tool))
  const prepare = async () => {
    if (locked() || !props.canRun) return
    setBusy(true)
    setError("")
    const { id, scope_id, record_revision } = props.ticket
    try {
      const result = await runOptions({ project_id: props.projectId, scope_id, work_id: id,
        record_revision, authority_epoch: props.snapshot.authority_epoch }, controller.signal)
      if (!controller.signal.aborted && backend === getBackendStorageScope()) {
        setCoding(false)
        setPlan(result)
        setPath(result.worktrees.length === 1 ? result.worktrees[0].worktree : "")
        setSection(result.sections.length === 1 ? result.sections[0].id : "")
      }
    } catch (failure) {
      if (!controller.signal.aborted) setError(getErrorMessage(failure))
    } finally {
      if (!controller.signal.aborted) setBusy(false)
    }
  }
  const send = async (kind: "run" | "outputs" | "clarify") => {
    const selection = plan(), edits = files(), refreshBoard = props.onRefresh
    const allowed = () => kind === "clarify" ? clarified() : configurable() && consent() && validOutputs(edits)
    if (locked()) return
    if (!navigator.onLine) { setError(text("assignment_health_stale_hint")); return }
    if (kind === "run" ? !props.canRun || !selection || !path() || (selection.sections.length && !section()) : !allowed()) return
    setBusy(true)
    setError("")
    let sent = false
    const useCoding = kind === "run" && coding()
    try {
      const operationId = useCoding && selection ? codingOperation(selection, path(), section()) : crypto.randomUUID()
      if (kind === "run") {
        if (!selection) return
        sent = true
        const receipt = useCoding
          ? await runInBamboo(selection, path(), section(), operationId, "allow_host_commands")
          : await runInBamboo(selection, path(), section(), operationId)
        if (!controller.signal.aborted) setMessage(text(receipt.launchFailed ? "project_work_run_check" : "project_work_run_sent"))
      } else {
        const binding = await projectBoardClient.acceptanceBinding(props.ticket.scope_id, props.snapshot, controller.signal)
        if (controller.signal.aborted) return
        if (!binding || props.boardBusy || !navigator.onLine || !allowed()) throw new Error(text("project_work_controls_conflict"))
        sent = true
        await updateTicket(props.ticket, binding, props.snapshot, kind === "clarify" ? { kind, resolution: resolution() }
          : { kind, files: edits }, operationId)
        if (!controller.signal.aborted) setMessage(text(kind === "outputs" ? "project_work_outputs_saved" : "project_work_change_sent"))
      }
    } catch (failure) {
      if (!controller.signal.aborted) {
        if (sent && useCoding) {
          setPlan(null)
          setCoding(false)
          const status = isApiError(failure) ? failure.status : null
          if (status === 409) setError(text("project_work_controls_conflict"))
          else if (status === 401 || status === 403) setError(text("project_work_controls_denied"))
          else if (status && status >= 400 && status < 500 && status !== 408) setError(getErrorMessage(failure))
          else setError(text("project_coding_uncertain") + " " + getErrorMessage(failure))
        } else {
          setError(getErrorMessage(failure))
          if (sent) setMessage(text("project_work_controls_outcome_unknown"))
        }
      }
    } finally {
      if (!controller.signal.aborted) setBusy(false)
      if (sent) void refreshBoard()
    }
  }

  return <div class="grid min-w-0 gap-2 break-words text-sm">
    <Show when={questions().length}>
      <fieldset class="grid min-w-0 gap-2 pt-2" disabled={locked()}>
        <legend class="font-semibold">{text("project_clarify")}</legend>
        <For each={questions()}>{(question) => <p class="whitespace-pre-wrap">{question}</p>}</For>
        <textarea class="min-w-0 rounded-md border bg-background p-2" aria-label={text("project_clarify")}
          value={resolution()} onInput={e => setResolution(e.currentTarget.value)} />
        <p class="text-xs text-muted-foreground">{text("project_clarify_hint")}</p>
        <Button type="button" class="justify-self-start" disabled={!clarified()} onClick={() => void send("clarify")}>{text("project_clarify_save")}</Button>
      </fieldset>
    </Show>
    <Show when={props.canRun}>
      <Show when={plan()} fallback={
        <Button class="justify-self-start" type="button" disabled={locked()} onClick={() => void prepare()}>{text("project_work_run_native")}</Button>
      }>{(options) => (
        <fieldset class="grid min-w-0 gap-2 pt-2" disabled={locked()}>
          <legend class="font-semibold">{text("project_work_run_native")}</legend>
          <Show when={options().worktrees.length} fallback={<p>{text("project_work_run_no_tree")}</p>}>
            <Show when={options().sections.length}>
              <label class="grid gap-1">{text("project_work_run_section")}
                <select class="min-w-0 rounded border bg-background p-1" value={section()} onChange={(e) => { setCoding(false); setSection(e.currentTarget.value) }}>
                  <option value="">—</option>
                  <For each={options().sections}>{(s) => <option value={s.id}>{s.name}</option>}</For>
                </select>
              </label>
            </Show>
            <label class="grid gap-1">{text("project_work_run_tree")}
              <select class="min-w-0 rounded border bg-background p-1" value={path()} onChange={(e) => { setCoding(false); setPath(e.currentTarget.value) }}>
                <option value="">—</option>
                <For each={options().worktrees}>{(tree) => <option value={tree.worktree}>{tree.branch} · {tree.worktree}</option>}</For>
              </select>
            </label>
            <Show when={options().worktrees.find((item) => item.worktree === path())}>{(tree) => <>
              <Show when={options().coding_available === true}
                fallback={<p class="break-all font-mono text-xs">{tree().worktree} · {tree().head}</p>}>
                <div class="grid min-w-0 gap-2 rounded-lg border p-3">
                  <p class="break-all text-xs text-muted-foreground">{text("project_coding_target", {
                    project: props.projectId, revision: options().project_revision, ticket: props.ticket.id,
                    record: props.ticket.record_revision,
                  })}</p>
                  <div class="grid min-w-0 gap-1 break-all font-mono text-xs" dir="ltr">
                    <span>{tree().worktree}</span>
                    <span>{tree().branch} · {tree().head}</span>
                  </div>
                  <label class="flex cursor-pointer items-start gap-2 border-t pt-2">
                    <input class="mt-1 shrink-0" type="checkbox" checked={coding()}
                      disabled={!!options().sections.length && !section()} onChange={e => setCoding(e.currentTarget.checked)} />
                    <span class="min-w-0 font-medium">{text("project_coding_allow")}
                      <small class="mt-1 block text-xs font-normal leading-relaxed text-muted-foreground">{text("project_coding_scope")}</small>
                    </span>
                  </label>
                </div>
              </Show>
            </>}</Show>
            <Button type="button" class="justify-self-start" disabled={!path() || (!!options().sections.length && !section())}
              onClick={() => void send("run")}>{text(coding() ? "project_coding_confirm" : "project_work_run_confirm")}</Button>
          </Show>
        </fieldset>
      )}</Show>
    </Show>
    <Show when={configurable()}>
      <details>
        <summary class="cursor-pointer">{text("project_work_outputs")}</summary>
        <fieldset class="mt-2 grid min-w-0 gap-2" disabled={locked()}>
          <label class="grid gap-1">{text("project_work_outputs_hint")}
            <textarea class="min-w-0 rounded border p-2 font-mono" rows={3} value={outputs()}
              onInput={(e) => { setOutputs(e.currentTarget.value); setConsent(false) }} />
          </label>
          <Show when={outputs().trim() && !validOutputs(files())}><span role="alert">{text("project_work_outputs_invalid")}</span></Show>
          <label><input type="checkbox" checked={consent()} onChange={(e) => setConsent(e.currentTarget.checked)} /> {text("project_work_outputs_confirm")}</label>
          <Button type="button" class="justify-self-start" disabled={!consent() || !validOutputs(files())}
            onClick={() => void send("outputs")}>{text("project_work_outputs_save")}</Button>
        </fieldset>
      </details>
    </Show>
    <Show when={control.pending() === "unreadable"}>
      <p role="alert">{text("project_work_control_storage")}</p>
    </Show>
    <Show when={control.item()}>{(item) => (
      <div class="grid min-w-0 gap-2">
        <p role="status">{label(item().decision.kind)} · {text(control.inFlight() ? "project_work_controls_submitting"
          : control.canRetry() ? "project_work_control_missing" : "project_work_controls_outcome_unknown")}</p>
        <p class="break-all text-xs">{text("project_work_controls_operation")} · {item().operationId}</p>
        <Show when={!control.inFlight()}>
          <Button type="button" class="justify-self-start" variant="outline" disabled={props.boardBusy || control.checking()}
            onClick={() => void control.reconcile()}>{text("project_work_controls_reconcile")}</Button>
          <Show when={control.canRetry()}>{(original) => <>
            <Show when={original().decision.reason}><p class="whitespace-pre-wrap">{original().decision.reason}</p></Show>
            <Button type="button" class="justify-self-start" disabled={props.boardBusy || control.checking()}
              onClick={() => void control.retry(original())}>{text("project_work_control_retry", { action: label(original().decision.kind) })}</Button>
          </>}</Show>
        </Show>
      </div>
    )}</Show>
    <Show when={control.error()}><p role="alert" class="text-destructive">{control.error()}</p></Show>
    <Show when={!control.pending() && options().length}>
      <details>
        <summary class="cursor-pointer">{text("project_work_maintenance")}</summary>
        <fieldset class="mt-2 grid min-w-0 gap-2" disabled={locked()}>
          <div class="flex flex-wrap gap-1">
            <For each={options()}>{(kind) =>
              <Button type="button" variant="outline" size="sm" aria-pressed={action() === kind ? "true" : "false"}
                onClick={() => { setAction(kind); setReason("") }}>{label(kind)}</Button>
            }</For>
          </div>
          <Show when={action()}>{(kind) => <>
            <Show when={kind() === "pause"}>
              <label class="grid gap-1">{text("project_work_pause_reason")}
                <textarea class="min-w-0 rounded border p-2" maxlength={512} value={reason()} onInput={(e) => setReason(e.currentTarget.value)} />
              </label>
            </Show>
            <p>{text(kind() === "pause" || kind() === "cancel" ? "project_work_change_stop" : "project_work_change_ready")}</p>
            <Button type="button" class="justify-self-start" disabled={kind() === "pause" && !reason().trim()}
              onClick={() => {
                if (!locked() && action() === kind() && options().includes(kind()) && (kind() !== "pause" || reason().trim())) {
                  void control.send({ kind: kind(), reason: reason().trim() })
                }
              }}>{text("project_work_change_confirm", { action: label(kind()) })}</Button>
          </>}</Show>
        </fieldset>
      </details>
    </Show>
    <Show when={busy()}><p role="status">{text("project_work_loading")}</p></Show>
    <Show when={message()}><p role="status">{message()}</p></Show>
    <Show when={error()}><p role="alert" class="text-destructive">{error()}</p></Show>
  </div>
}
