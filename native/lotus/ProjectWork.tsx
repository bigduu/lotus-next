import { behindReply, clearReplyTexts, reconcileReplies, type ReplyVisit } from "./TicketReplies"
import { ticketSummary, projectText, type ProjectMessage } from "./locales/project"
import { supervisorLabels } from "./SupervisorLabels"
import { text } from "./preferences"
import { SupervisorWork, type SupervisorVisit } from "./SupervisorWork"
import { ProjectHistory } from "./ProjectHistory"
import { ProjectPatrolPanel } from "./ProjectPatrolPanel"
import { dispatchRun, prepareRun, UnconfirmedCodingRun, type RunChoice, type RunOptions } from "./ProjectRun"
import { ProjectRunDialog } from "./ProjectRunDialog"
import { sameAuthorization, watchAuthorization } from "./Transport"
import { profileVisit } from "./ProfileIdentity"
import { Button, Card, Checkbox, Modal, SelectField, TextField } from "../lotus-kit"
import { localClaim, outputPaths, registeredPaths, validDeadline, validOutputs } from "./ProjectDelivery"
import { initialization, initializeScope } from "./ProjectScope"
import { boardView, priorities, ProjectBoard } from "./ProjectBoard"
import { ProjectSprints, projectSprintClient } from "./ProjectSprints"
import type { SprintPage } from "../../src/services/tickets/sprintProtocol"
import { reviewable, type RequestDecision } from "./ProjectReview"
import { Clipboard, Text, View, signal, computed, cleanup, effect, network, untracked } from "nsh"
import {
  projectErrorKey,
  supervisorId,
  type ProjectClient,
  type ProjectManifest,
  type ProjectSession,
} from "./ProjectService"
import {
  labels,
  legacyBoard,
  projectTickets,
  ticketActions,
  replyScopeRevoked,
  workUnavailableKey,
  type TicketScope,
  type Command,
  type BoardPage,
  type Details,
} from "./ProjectTickets"

const muted = "text-sm text-muted-foreground"
const title = "text-base font-medium text-foreground"
interface Props {
  visit?: SupervisorVisit
  patrolScope?: () => { key: string; ready: boolean }
  pending?: (id: string, birth: string) => void
  api: ProjectClient
  origin: string
  project?: ProjectManifest
  sessionId: string
  allowBind: boolean
  global?: boolean
  reference?: (request: { work_id: string; id: string; title: string }) => void
  managerReplies?: ReplyVisit
  initialTicketId?: string
  delivery?: { select: (id: string) => void; manager?: Pick<ProjectSession, "id" | "created_at" | "root_mode_birth_token"> }
  locked: boolean
  lock: (v: boolean) => void
}
export function ProjectWork(props: Props) {
  if (!props.project) return <Supervisor {...props} />
  const p = props.project,
    api = props.api,
    replies = props.managerReplies ?? {},
    service = projectTickets(api, p, props.origin, replies)
  const patrolKey = props.patrolScope?.().key
  const canReadPatrol = () => {
    const access = props.patrolScope?.()
    return !!access?.ready && access.key === patrolKey
  }
  const scope = signal<TicketScope | null>(null),
    notice = signal<ProjectMessage>("")
  const page = signal<BoardPage | null>(null),
    selected = signal(""),
    view = signal<Details | null>(null),
    error = signal<ProjectMessage | "codingUnconfirmed">(""),
    message = signal<ProjectMessage>("")
  const row = computed(() => page()?.data.rows.find((r) => r.ticket.id === selected())?.ticket)
  const board = boardView()
  const sprintClient = projectSprintClient(api)
  const sprints = signal<SprintPage | null>(null)
  const sprintError = signal<ProjectMessage>("")
  const busy = signal(false),
    session = signal<ProjectSession | null>(null)
  const commands = computed(() => {
    const t = row(),
      current = page(),
      s = session()
    if (
      !current ||
      !t ||
      !view() ||
      p.status !== "active" ||
      scope()?.health !== "writable" ||
      scope()?.mutation_enabled !== true
    )
      return []
    const options = ticketActions(current, t, view()!, api.version())
    if (props.allowBind && s && s.id === props.sessionId && service.bindable(current, t, s)) options.push("bind")
    return options.filter((command) =>
      command === "associate"
        ? !!localClaim(props.origin) && registeredPaths(p).length > 0
        : command !== "codex" || !!localClaim(props.origin),
    )
  })
  let alive = true
  cleanup(() => {
    alive = false
  })
  const action = signal<Command | null>(null),
    draft = signal(""),
    deadline = signal(""),
    consent = signal(false),
    command = signal(""),
    plan = signal<RunOptions | null>(null)
  const selection = () => ({
    base: props.origin, project: p, page: page()!, scope: scope()!, ticket: row()!, details: view()!,
    observeScope,
  })
  const account = sameAuthorization(props.origin), watch = watchAuthorization(props.origin), profile = profileVisit(props.origin)
  const activeVisit = () => alive && account()
  const ready = () => (!props.patrolScope || canReadPatrol()) && network().kind !== "none" && (!profile || profile.current())
  const reports = { selection, allowed: () => alive && account() && ready() && api.admitted(), revoke: clearAccess }
  function delivery() {
    const host = props.delivery, board = page(), status = scope()
    if (!host || !board || !status || p.status !== "active") return
    return {
      source: { base: props.origin, project: p, page: board, scope: status, manager: host.manager, observeScope },
      allowed: () => reports.allowed() && page() === board && scope() === status && !selected(),
      revoke: clearAccess,
      select: host.select,
    }
  }
  let interrupted = 0
  const confirmedRun = () => message() === "runSent" || message() === "assignmentFailed"
  const currentStream = () => {
    const revision = interrupted
    return () => activeVisit() && revision === interrupted
  }
  const currentReview = (coding = false) => {
    const current = currentStream(), source = selection()
    return () => current() && (!profile || profile.current()) && (!coding || ready()) &&
      page() === source.page && scope() === source.scope && row() === source.ticket && view() === source.details
  }
  function dismissRun() {
    plan.set(null)
    action.set(null)
  }
  let sprintCommit = 0
  const sprintMode = signal(false)
  const replyAllowed = (req: RequestDecision["request"]) =>
    p.status === "active" &&
    scope()?.health === "writable" &&
    scope()?.mutation_enabled === true &&
    !!row() &&
    reviewable(scope()!, row()!, req)
  function observeScope(next: TicketScope) {
    // A reply dialog may already hold its own copy. Withdraw the old
    // controls with it, without denying a board opened for reading only.
    if (service.observeScope(next) && view()?.requests.some(replyAllowed)) throw Error("forbidden")
  }
  async function sendReply(decision: RequestDecision): Promise<"retry" | undefined> {
    const current = currentReview()
    if (!view() || disabled() || !replyAllowed(decision.request)) return
    let retry = false
    await run(async () => {
      let send: () => Promise<number>
      try {
        send = await service.prepareReply(page()!, row()!, decision, scope()!)
      } catch (e) {
        if (!current()) return
        const failure = projectErrorKey(e)
        if (failure === "loadFailed" && api.admitted()) {
          retry = true
          return
        }
        if (failure === "forbidden") clearReplyTexts(replies)
        hideBoard()
        error.set(failure)
        return
      }
      if (!current() || !api.admitted()) return
      const seq = await send()
      if (!alive) return
      await load()
      if (alive && page()) message.set(page()!.snapshot.seq >= seq ? "processed" : "refreshResult")
    }, true)
    return retry ? "retry" : undefined
  }
  const disabled = () => busy() || props.locked
  let opening = true
  let linkedTicket = props.initialTicketId
  // Local filters do not pass through run(). Keep the incoming page subject
  // to the usual access checks, but never take over a user's new selection.
  if (linkedTicket) effect(() => {
    if (board.search() || board.status() || board.localOrder() || board.localPriority()) linkedTicket = undefined
  })
  const hide = () => {
    plan.set(null)
    command.set("")
    selected.set("")
    view.set(null)
    action.set(null)
    session.set(null)
  }
  async function run(work: () => Promise<void>, write: boolean | "coding" = false) {
    if (!activeVisit() || busy() || props.locked) return
    opening = false
    busy.set(true)
    props.lock(true)
    error.set("")
    message.set("")
    try {
      await work()
    } catch (e) {
      if (activeVisit()) {
        // Coding preflight uses a separate client. Its denial cannot reach
        // this board's owner listener, even when both inspect the same scope.
        if (write === "coding" && e instanceof Error && e.message === "forbidden") clearAccess()
        else if (write || (e instanceof Error && e.message === "forbidden")) hideBoard()
        error.set(e instanceof UnconfirmedCodingRun ? "codingUnconfirmed" : projectErrorKey(e, write === true && !confirmedRun()))
      }
    } finally {
      if (alive) {
        busy.set(false)
        props.lock(false)
      }
    }
  }
  function hideBoard() {
    hide()
    page.set(null)
    scope.set(null)
    sprints.set(null)
    sprintError.set("")
  }
  cleanup(api.onAccessLost(clearAccess))
  function clearAccess() {
    clearReplyTexts(replies)
    if (alive) {
      hideBoard()
      message.set("")
      notice.set("")
      error.set("forbidden")
    }
  }
  effect(() => {
    const authorized = watch()
    if (authorized && ready()) return
    interrupted++
    untracked(() => {
      if (action() === "start") dismissRun()
      if (confirmedRun()) message.set("")
      if (!authorized) clearAccess()
    })
  })
  async function loadSprints(snapshot: BoardPage["snapshot"], more = false, current = activeVisit) {
    try {
      const next = await sprintClient.list(p.id, more ? (sprints() ?? undefined) : undefined, snapshot)
      if (current()) sprints.set(next)
    } catch (e) {
      // Older hosts may have a board without Sprints. Never publish a board
      // following an access denial or an unverifiable Sprint selection.
      if (more || board.criteria().sprintFilter || (e instanceof Error && e.message === "forbidden")) throw e
      if (current()) sprintError.set(projectErrorKey(e))
    }
  }
  async function load(more = false, linkedPage?: BoardPage, active = activeVisit) {
    if (!more) {
      hideBoard()
      board.asOf.set(board.criteria().overdueAsOf ?? new Date().toISOString())
      notice.set("")
      const status = await api.call<TicketScope>("tickets/scope")
      if (!active()) return
      service.observeScope(status)
      const unavailable = workUnavailableKey(status)
      if (unavailable) {
        if (status.availability?.kind === "forbidden") message.set("")
        notice.set(unavailable)
        return
      }
      scope.set(status)
      if (status.health !== "writable" || status.mutation_enabled !== true) notice.set("readOnly")
    }
    const next = await service.read(more && page() ? page()! : undefined, board.criteria())
    if (!active() || (linkedPage && (!opening || page() !== linkedPage))) return
    if (next.data.rows.some((r) => r.ticket.scope_id !== scope()?.binding?.scope_id)) throw Error("invalid")
    if (next.snapshot.seq < sprintCommit) {
      if (alive) message.set("sprintSent")
      return
    }
    if (!more) await loadSprints(next.snapshot, false, active)
    if (!active()) return
    const current = scope()
    if (current && (behindReply(props.origin, current, next.snapshot) ||
      (current.overview && behindReply(props.origin, current, current.overview.snapshot)))) {
      hideBoard()
      message.set("refreshResult")
      return
    }
    page.set(next)
  }
  // Follow only this board's verified cursor. Leave the visible rows usable
  // between pages and yield the selection and busy state to a manual action.
  async function openLinkedTicket() {
    while (alive && opening && linkedTicket) {
      const id = linkedTicket
      const loaded = page()
      if (!loaded) return
      const row = loaded.data.rows.find(({ ticket }) => ticket.id === id)
      if (row) {
        if (row.ticket.kind !== "work" || row.ticket.archived) return
        busy.set(true)
        return showDetails(id)
      }
      if (!loaded.next_cursor) return
      busy.set(false)
      await load(true, loaded)
      if (page() === loaded) return
    }
  }
  // Mounting may happen while the owning page is finishing a manifest load.
  untracked(() => {
    busy.set(true)
    void load()
      .then(openLinkedTicket)
      .catch((e) => {
        if (!alive) return
        // A manual selection supersedes the link, but shares its access
        // until a fresh owner check succeeds.
        if (e instanceof Error && e.message === "forbidden") {
          if (!opening && api.admitted()) return
          hideBoard()
        } else if (!opening) return
        error.set(projectErrorKey(e))
      })
      .finally(() => {
        if (alive && opening) busy.set(false)
        opening = false
      })
  })
  function inspect(ticketId: string) {
    void run(() => showDetails(ticketId))
  }
  async function showDetails(ticketId: string) {
    selected.set(ticketId)
    view.set(null)
    session.set(null)
    const result = await service.inspect(page()!, row()!)
    if (!alive) return
    if (
      props.allowBind &&
      props.sessionId &&
      page()?.bind_execution_session_available === true &&
      props.sessionId !== p.project_manager_session_id &&
      props.sessionId !== supervisorId
    ) {
      try {
        const s = await api.session(props.sessionId, p.id)
        if (alive) session.set(s)
      } catch (e) {
        // A missing or unrelated session only removes the bind action.
        if (e instanceof Error && e.message === "forbidden") throw e
      }
    }
    if (alive) {
      if (scope()) reconcileReplies(props.origin, scope()!, result.requests)
      view.set(result)
    }
  }
  function edit(cmd: Command) {
    if (!commands().includes(cmd) || disabled()) return
    draft.set(
      cmd === "planning"
        ? (row()?.priority ?? "medium")
        : cmd === "outputs"
          ? (row()?.required_new_files ?? []).join("\n")
          : "",
    )
    if (cmd === "associate") draft.set(registeredPaths(p)[0] ?? "")
    deadline.set(row()?.expected_completion_at ?? "")
    consent.set(false)
    command.set("")
    plan.set(null)
    if (cmd !== "start") {
      action.set(cmd)
      return
    }
    void run(async () => {
      const current = currentReview()
      if (!current()) throw Error("forbidden")
      const options = await prepareRun(api, selection())
      if (!current()) return
      if (!options.worktrees.length) {
        error.set("linkTreeFirst")
        return
      }
      // A local Host can still serve an ordinary run without a chat stream.
      // A disconnected review must never offer or recover coding consent.
      plan.set(ready() ? options : { ...options, coding_available: false })
      action.set(cmd)
    })
  }
  const ok = () =>
    !disabled() &&
    !!action() &&
    commands().includes(action()!) &&
    (!["pause", "resolve_draft_questions"].includes(action()!) || !!draft().trim()) &&
    (action() !== "reject" || (!!draft().trim() && draft().trim().length <= 512)) &&
    (action() !== "associate" || registeredPaths(p).includes(draft())) &&
    (action() !== "outputs" || (consent() && validOutputs(outputPaths(draft())))) &&
    (action() !== "planning" ||
      (validDeadline(deadline()) &&
        (draft() !== (row()?.priority ?? "medium") || deadline().trim() !== (row()?.expected_completion_at ?? ""))))
  function submit(choice?: RunChoice) {
    if (!ok()) return
    const cmd = action()!,
      t = row()!,
      snapshot = page()!
    if (cmd === "start" && (!choice || choice.plan !== plan())) return
    action.set(null)
    plan.set(null)
    void run(async () => {
      let outcome: ProjectMessage = "ticketUpdated",
        seq = 0
      if (cmd === "codex") {
        const prepared = await service.handoff(snapshot, t, scope()!)
        if (alive) command.set(prepared)
        return
      }
      if (cmd === "start") {
        const current = currentReview(choice!.coding)
        outcome = await dispatchRun(api, selection(), choice!, current)
        if (!current()) return
        // The receipt is final. A failed read-back must not invite a retry.
        message.set(outcome)
        await load(false, undefined, currentStream())
        return
      } else if (cmd === "bind") outcome = await service.bind(snapshot, t, session()!)
      else seq = await service.update(snapshot, t, cmd, draft(), view()!, scope()!, deadline())
      if (!alive) return
      await load()
      if (alive && cmd === "associate" && page() && page()!.snapshot.seq >= seq) {
        const next = page()!.data.rows.find((r) => r.ticket.id === t.id)
        const context = next?.context
        if (
          !context ||
          context.project_id !== p.id ||
          context.project_revision !== p.revision ||
          context.resource_revision !== p.resource_revision ||
          context.contract_revision !== t.contract_revision ||
          context.workspace_binding.path !== draft()
        )
          throw Error("conflict")
        await showDetails(t.id)
        outcome = "linkedFolder"
      }
      if (alive && page()) message.set(page()!.snapshot.seq >= seq ? outcome : "ticketSent")
    }, choice?.coding ? "coding" : true)
  }
  return (
    <View class="gap-3">
      <View class="flex-row items-center gap-2">
        <Text class="min-w-0 flex-1 text-sm font-medium text-foreground">
          {page() ? ticketSummary(page()!.data.counts) : projectText("projectTickets")}
        </Text>
        <If when={!!page() && !selected()}>
          <Button
            id="work-sprints"
            compact
            label={sprintMode() ? projectText("backTickets") : projectText("sprint")}
            disabled={disabled()}
            onPress={() => {
              opening = false
              sprintMode.set(!sprintMode())
            }}
          />
        </If>
        <Button
          id="work-refresh"
          compact
          label={supervisorLabels.refresh}
          onPress={() =>
            void run(async () => {
              await api.owner()
              if (!alive) return
              const query = board.criteria()
              if (query.overdueAsOf) board.criteria.set({ ...query, overdueAsOf: new Date().toISOString() })
              await load()
            })
          }
          disabled={disabled()}
        />
      </View>
      <If when={busy()}>
        <Text class={muted}>{projectText("reading")}</Text>
      </If>
      <If when={!!page() && legacyBoard(page()!, api.version())}>
        <Text testID="work-version" class={muted}>
          {projectText("legacy")}
        </Text>
      </If>
      <If when={!!notice()}>
        <Card>
          <Text testID="work-status" class={muted}>
            {projectText(notice())}
          </Text>
        </Card>
      </If>
      <If when={!!error()}>
        <Text testID="work-error" class="text-sm text-destructive">
          {error() === "codingUnconfirmed" ? text("project_coding_uncertain") : projectText(error() as ProjectMessage)}
        </Text>
      </If>
      <If
        when={
          !page() &&
          !busy() &&
          !!error() &&
          !!(
            board.criteria().includeCancelled ||
            board.criteria().priority ||
            board.criteria().order ||
            board.criteria().sprintFilter ||
            board.criteria().overdueAsOf
          )
        }
      >
        <Button
          id="work-reset"
          label={projectText("resetFilters")}
          disabled={disabled()}
          onPress={() =>
            void run(async () => {
              board.criteria.set({ includeCancelled: false })
              board.reset()
              await api.owner()
              await load()
            })
          }
        />
      </If>
      <If when={!!message()}>
        <Text class={muted}>{projectText(message())}</Text>
      </If>
      <If when={!!selected()}>
        <Button
          id="work-back"
          compact
          label={projectText("backList")}
          disabled={disabled()}
          onPress={() => {
            hide()
            error.set("")
          }}
        />
        <Card>
          <Text class={title}>{row()?.contract.title}</Text>
          <Text class={muted}>{row()?.contract.objective}</Text>
          <If when={!!row()?.blocked?.reason}>
            <Text class="text-sm text-destructive">{row()?.blocked?.reason}</Text>
          </If>
          <If when={!!row()?.contract.constraints?.length}>
            <Text class={muted}>{projectText("constraints") + " · " + row()?.contract.constraints.join(" · ")}</Text>
          </If>
          <If when={!!row()?.contract.acceptance?.length}>
            <Text class={muted}>{projectText("acceptance") + " · " + row()?.contract.acceptance.join(" · ")}</Text>
          </If>
          <If when={!!row()?.draft_brief?.open_questions?.length}>
            <Text class={muted}>{row()?.draft_brief?.open_questions.join("\n")}</Text>
          </If>
          <If when={!!commands().length}>
            <View class="flex-row flex-wrap gap-2">
              <Each of={commands()} key={(cmd) => cmd}>
                {(cmd) => (
                  <Button
                    id={"work-" + cmd()}
                    compact
                    label={labels[cmd()]}
                    disabled={disabled()}
                    onPress={() => edit(cmd())}
                  />
                )}
              </Each>
            </View>
          </If>
        </Card>
        <If when={!!command()}>
          <Card>
            <Text class={title}>{projectText("localCodex")}</Text>
            <Text class={muted}>{projectText("codexSecret")}</Text>
            <View selectable>
              <Text class="font-mono text-xs text-foreground">{command()}</Text>
            </View>
            <Button
              id="work-codex-copy"
              label={projectText("copyCodex")}
              disabled={disabled()}
              onPress={() =>
                void run(async () => {
                  await api.owner()
                  if (!alive || !command()) return
                  const status = await Clipboard.writeText(command())
                  if (status === "failed") throw Error("copy")
                  command.set("")
                  message.set(status === "written" ? "copied" : "copyAsked")
                })
              }
            />
          </Card>
        </If>
        <If when={!!view()}>
          <If when={!!props.patrolScope && !!row() && !!scope() && !!page() && !disabled() && !action() && !command()}>
            <ProjectPatrolPanel allowed={canReadPatrol} selection={selection()} revoke={clearAccess} />
          </If>
          <Card>
            <Text class={title}>{projectText("runHistory")}</Text>
            <ProjectHistory
              visit={replies}
              reports={reports}
              data={view()!}
              api={api}
              origin={props.origin}
              disabled={disabled()}
              scope={scope()}
              replyAllowed={replyAllowed}
              respond={sendReply}
            />
          </Card>
        </If>
      </If>
      <If when={!!page() && !selected() && sprintMode()}>
        <ProjectSprints
          api={api}
          scope={scope()!}
          board={page()!}
          initial={sprints()}
          initialError={sprintError()}
          read={(work) => void run(work)}
          project={p}
          disabled={disabled()}
          write={(work) =>
            void run(async () => {
              const committed = await work()
              sprintCommit = committed
              if (!alive) return
              await load()
              if (alive && page()) message.set(page()!.snapshot.seq >= committed ? "sprintUpdated" : "sprintSent")
            }, true)
          }
        />
      </If>
      <If when={!!page() && !selected() && !sprintMode()}>
        <ProjectBoard
          delivery={delivery()}
          page={page()!}
          project={p}
          sprints={sprints()}
          moreSprints={() => void run(() => loadSprints(page()!.snapshot, true))}
          view={board}
          legacy={legacyBoard(page()!, api.version())}
          disabled={disabled()}
          inspect={inspect}
          more={() => void run(() => load(true))}
          apply={(next) =>
            void run(async () => {
              hideBoard()
              board.criteria.set(next)
              await api.owner()
              await load()
            })
          }
        />
      </If>
      <If when={action() === "start" && !!plan()}>
        <ProjectRunDialog plan={plan()!} title={row()!.contract.title} disabled={!ok()} cancel={dismissRun} submit={submit} />
      </If>
      <If when={!!action() && action() !== "start"}>
        <Modal
          title={labels[action()!]}
          subject={row()?.contract.title}
          description={
            action() === "associate"
              ? projectText("linkFolderHint")
              : action() === "codex"
                ? projectText("codexHint")
                : action() === "outputs"
                  ? projectText("outputHint")
                  : action() === "bind"
                    ? projectText("bindHint") + session()?.title
                    : action() === "cancel"
                      ? projectText("cancelHint")
                      : projectText("confirmEdit")
          }
          cancel={() => action.set(null)}
          confirm={submit}
          action={labels[action()!]}
          disabled={!ok()}
          danger={action() === "cancel" || action() === "accept" || action() === "reject"}
        >
          <If when={action() === "accept" || action() === "reject"}>
            <Text class={muted}>{text("project_work_controls_submission") + " · " + row()?.current_submission}</Text>
            <Text class={muted}>
              {view()
                ?.submissions.find((s) => s.id === row()?.current_submission)
                ?.evidence.join("\n")}
            </Text>
            <If when={action() === "reject"}>
              <TextField
                testID="work-feedback"
                accessibilityLabel={projectText("rejectReason")}
                placeholder={projectText("rejectHint")}
                value={draft()}
                onChange={(e) => draft.set(e.value)}
              />
            </If>
          </If>
          <If when={action() === "associate"}>
            <Text class={muted}>{projectText("workingFolder")}</Text>
            <SelectField
              id="work-associate-path"
              label={projectText("workingFolder")}
              value={draft()}
              options={registeredPaths(p).map((path) => ({ label: path, value: path }))}
              onChange={draft.set}
            />
            <Text class={muted}>{draft()}</Text>
          </If>
          <If when={action() === "planning"}>
            <Text class={muted}>{text("project_work_controls_priority")}</Text>
            <SelectField
              id="work-priority"
              label={text("project_work_controls_priority")}
              value={draft()}
              options={priorities}
              onChange={draft.set}
            />
            <Text class={muted}>{projectText("deadlineLabel")}</Text>
            <TextField
              testID="work-deadline"
              accessibilityLabel={projectText("deadline")}
              placeholder="2026-12-31T18:00:00+08:00"
              value={deadline()}
              onChange={(e) => deadline.set(e.value)}
            />
            <If when={!validDeadline(deadline())}>
              <Text class="text-sm text-destructive">{projectText("deadlineError")}</Text>
            </If>
            <Button
              id="work-deadline-clear"
              compact
              label={projectText("clearTime")}
              disabled={!deadline()}
              onPress={() => deadline.set("")}
            />
          </If>
          <If when={action() === "outputs"}>
            <TextField
              testID="work-output-paths"
              variant="textarea"
              class="h-24 font-mono"
              accessibilityLabel={projectText("files")}
              placeholder="reports/summary.md"
              value={draft()}
              onChange={(e) => {
                draft.set(e.value)
                consent.set(false)
              }}
            />
            <If when={!!draft() && !validOutputs(outputPaths(draft()))}>
              <Text class="text-sm text-destructive">{projectText("invalidFiles")}</Text>
            </If>
            <Checkbox
              id="work-outputs-consent"
              label={projectText("fileConsent")}
              checked={consent()}
              onChange={consent.set}
            />
          </If>
          <If when={action() === "pause" || action() === "resolve_draft_questions"}>
            <TextField
              testID="work-reason"
              accessibilityLabel={projectText("notes")}
              placeholder={action() === "pause" ? projectText("pauseHint") : projectText("answerHint")}
              value={draft()}
              onChange={(e) => draft.set(e.value)}
            />
          </If>
        </Modal>
      </If>
    </View>
  )
}

function Supervisor(props: Props) {
  const focused = signal(!!props.initialTicketId)
  const approvals = signal<Awaited<ReturnType<ProjectClient["approvals"]>> | null>(null)
  const scope = signal<TicketScope | null>(null),
    loading = signal(true),
    error = signal<ProjectMessage>("")
  const eligible = signal<ReturnType<typeof initialization>>(null),
    confirm = signal(false)
  async function initialize() {
    const proof = eligible()
    if (!proof || loading() || props.locked || !confirm()) return
    confirm.set(false)
    eligible.set(null)
    loading.set(true)
    props.lock(true)
    error.set("")
    try {
      const verified = await initializeScope(props.api, proof)
      if (alive) scope.set(verified)
    } catch (e) {
      if (alive) error.set(projectErrorKey(e, true))
    } finally {
      if (alive) {
        props.lock(false)
        loading.set(false)
      }
    }
  }
  const stats = () => scope()?.overview?.data
  let alive = true
  cleanup(() => {
    alive = false
  })
  untracked(
    () =>
      void props.api
        .approvals()
        .then((items) => {
          if (alive) approvals.set(items)
        })
        .catch(() => {}),
  )
  untracked(
    () =>
      void props.api
        .call<TicketScope>("tickets/scope")
        .then((s) => {
          if (!alive) return
          const unavailable = workUnavailableKey(s)
          if (
            !unavailable &&
            s.readable === true &&
            s.binding?.supervisor_session_id === supervisorId &&
            s.overview &&
            ["complete", "authoritative_scope"].includes(s.overview.coverage) &&
            s.overview.index_seq >= s.overview.snapshot.seq &&
            !s.overview.truncated &&
            !s.overview.omitted_count
          )
            scope.set(s)
          else {
            if (replyScopeRevoked(s, unavailable)) clearReplyTexts(props.visit)
            eligible.set(initialization(s))
            error.set(eligible() ? "uninitialized" : unavailable || "incomplete")
          }
        })
        .catch((e) => {
          if (alive) {
            const key = projectErrorKey(e)
            if (key === "forbidden") clearReplyTexts(props.visit)
            error.set(key)
          }
        })
        .finally(() => {
          if (alive) loading.set(false)
        }),
  )
  return (
    <View class="gap-2">
      <If when={!focused() || !scope()}>
        <Card>
          <If when={!!approvals()?.length}>
            <Text class={title}>{projectText("pendingSessions")}</Text>
            <Each of={approvals() ?? []} key={(item) => item.session_id}>
              {(item) => (
                <Button
                  id={"pending-" + item().session_id}
                  disabled={props.locked}
                  label={item().title || projectText("unnamed")}
                  onPress={() => props.pending?.(item().session_id, item().created_at)}
                />
              )}
            </Each>
          </If>
          <Text class={title}>{projectText("overview")}</Text>
          <If when={!!eligible()}>
            <Button
              id="scope-initialize"
              label={projectText("initScope")}
              disabled={loading() || props.locked}
              onPress={() => confirm.set(true)}
            />
            <If when={confirm()}>
              <Modal
                title={projectText("initSupervisor")}
                description={projectText("initHint")}
                action={projectText("confirmInit")}
                danger
                cancel={() => confirm.set(false)}
                confirm={() => void initialize()}
                disabled={loading() || props.locked}
              >
                <Text class={muted}>{projectText("supervisorId") + " · " + eligible()?.incarnation_id}</Text>
                <Text class={muted}>{projectText("bindingRevision") + " · " + eligible()?.binding_revision}</Text>
              </Modal>
            </If>
          </If>
          <If
            when={!!stats()}
            else={<Text class={muted}>{loading() ? projectText("loading") : projectText(error())}</Text>}
          >
            <Text class={muted}>
              {text("project_work_title") +
                " " +
                stats()?.work_count +
                " · " +
                supervisorLabels.submitted +
                " " +
                stats()?.needs_acceptance}
            </Text>
            <Text class={muted}>
              {projectText("pendingAnswer") +
                " " +
                stats()?.open_questions +
                " · " +
                text("project_work_approval") +
                " " +
                stats()?.open_approvals}
            </Text>
            <Text class={muted}>
              {scope()?.dispatch_enabled ? projectText("dispatchOn") : projectText("dispatchOff")}
            </Text>
          </If>
        </Card>
      </If>
      <If when={!!scope()}>
        <SupervisorWork
          visit={props.visit}
          api={props.api}
          origin={props.origin}
          initial={scope()!}
          updated={scope.set}
          initialOpen={props.global}
          focus={props.initialTicketId}
          focused={focused.set}
          locked={props.locked}
          lock={props.lock}
          reference={props.reference}
        />
      </If>
    </View>
  )
}
