import { initialization, initializeScope } from "./ProjectScope"
import { boardView, priorities, ProjectBoard } from "./ProjectBoard"
import { ProjectSprints, projectSprintClient } from "./ProjectSprints"
import type { SprintPage } from "../../src/services/tickets/sprintProtocol"
import { approval, reviewable, type RequestDecision } from "./ProjectReview"
import { Text, View, signal, computed, cleanup, untracked } from "nsh"
import { Input } from "nsh/base"
import { SelectField } from "./SelectField"
import { Button, Modal } from "./ui"
import { settingsCard, settingsField } from "./settingsStyle"
import {
  projectError,
  supervisorId,
  type ProjectClient,
  type ProjectManifest,
  type ProjectSession,
} from "./ProjectService"
import {
  labels,
  projectTickets,
  ticketActions,
  workUnavailable,
  type TicketScope,
  type Command,
  type BoardPage,
  type Details,
  type RunPlan,
} from "./ProjectTickets"

const card = settingsCard + " gap-3 p-4"
const muted = "text-sm text-muted-foreground"
const title = "text-base font-medium text-foreground"
interface Props {
  pending?: (id: string, birth: string) => void
  api: ProjectClient
  origin: string
  project?: ProjectManifest
  sessionId: string
  allowBind: boolean
  locked: boolean
  lock: (v: boolean) => void
}
export function ProjectWork(props: Props) {
  if (!props.project) return <Supervisor {...props} />
  const p = props.project,
    api = props.api,
    service = projectTickets(api, p, props.origin)
  const scope = signal<TicketScope | null>(null),
    notice = signal("")
  const page = signal<BoardPage | null>(null),
    selected = signal(""),
    view = signal<Details | null>(null),
    error = signal(""),
    message = signal("")
  const row = computed(() => page()?.data.rows.find((r) => r.ticket.id === selected())?.ticket)
  const board = boardView()
  const sprintClient = projectSprintClient(api)
  const sprints = signal<SprintPage | null>(null)
  const sprintError = signal("")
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
    const options = ticketActions(current, t, view()!)
    if (props.allowBind && s && s.id === props.sessionId && service.bindable(current, t, s)) options.push("bind")
    return options
  })
  let alive = true
  cleanup(() => {
    alive = false
  })
  const action = signal<Command | null>(null),
    draft = signal(""),
    plan = signal<RunPlan | null>(null),
    section = signal("")
  let sprintCommit = 0
  const sprintMode = signal(false)
  const response = signal<RequestDecision | null>(null)
  const replyLabel = () =>
    response()?.reply === "approve" ? "批准本次操作" : response()?.reply === "deny" ? "拒绝本次操作" : "答复问题"
  const replyAllowed = (req: RequestDecision["request"]) =>
    p.status === "active" &&
    scope()?.health === "writable" &&
    scope()?.mutation_enabled === true &&
    !!row() &&
    reviewable(scope()!, row()!, req)
  function sendReply() {
    const decision = response()
    if (
      !decision ||
      !replyAllowed(decision.request) ||
      disabled() ||
      (decision.reply === "answer" && !decision.answer.trim())
    )
      return
    response.set(null)
    void run(async () => {
      const seq = await service.respond(page()!, row()!, decision, scope()!)
      if (!alive) return
      await load()
      if (alive && page()) message.set(page()!.snapshot.seq >= seq ? "已处理请求" : "已提交，请刷新查看结果。")
    }, true)
  }
  const disabled = () => busy() || props.locked
  const hide = () => {
    selected.set("")
    view.set(null)
    action.set(null)
    session.set(null)
    response.set(null)
  }
  async function run(work: () => Promise<void>, write = false) {
    if (!alive || busy() || props.locked) return
    busy.set(true)
    props.lock(true)
    error.set("")
    message.set("")
    try {
      await work()
    } catch (e) {
      if (alive) {
        if (write || (e instanceof Error && e.message === "forbidden")) {
          hideBoard()
        }
        error.set(projectError(e, write))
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
  async function loadSprints(snapshot: BoardPage["snapshot"], more = false) {
    try {
      const next = await sprintClient.list(p.id, more ? (sprints() ?? undefined) : undefined, snapshot)
      if (alive) sprints.set(next)
    } catch (e) {
      // Older hosts may have a board without Sprints. Never publish a board
      // following an access denial or an unverifiable Sprint selection.
      if (more || board.criteria().sprintFilter || (e instanceof Error && e.message === "forbidden")) throw e
      if (alive) sprintError.set(projectError(e))
    }
  }
  async function load(more = false) {
    if (!more) {
      hideBoard()
      board.asOf.set(board.criteria().overdueAsOf ?? new Date().toISOString())
      notice.set("")
      const status = await api.call<TicketScope>("tickets/scope")
      if (!alive) return
      const unavailable = workUnavailable(status)
      if (unavailable) {
        notice.set(unavailable)
        return
      }
      scope.set(status)
      if (status.health !== "writable" || status.mutation_enabled !== true) notice.set("当前工单范围为只读。")
    }
    const next = await service.read(more && page() ? page()! : undefined, board.criteria())
    if (alive && next.data.rows.some((r) => r.ticket.scope_id !== scope()?.binding?.scope_id)) throw Error("invalid")
    if (next.snapshot.seq < sprintCommit) {
      if (alive) message.set("Sprint 已提交，请刷新查看结果。")
      return
    }
    if (alive && !more) await loadSprints(next.snapshot)
    if (alive) page.set(next)
  }
  // Mounting may happen while the owning page is finishing a manifest load.
  untracked(() => {
    busy.set(true)
    void load()
      .catch((e) => {
        if (alive) error.set(projectError(e))
      })
      .finally(() => {
        if (alive) busy.set(false)
      })
  })
  function inspect(ticketId: string) {
    void run(async () => {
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
      if (alive) view.set(result)
    })
  }
  function edit(cmd: Command) {
    if (!commands().includes(cmd) || disabled()) return
    draft.set(cmd === "planning" ? (row()?.priority ?? "medium") : "")
    section.set("")
    plan.set(null)
    if (cmd !== "start") {
      action.set(cmd)
      return
    }
    void run(async () => {
      const options = await service.plan(page()!, row()!)
      if (!alive) return
      if (!options.worktrees.length) {
        error.set("没有可用的工作树，请先在项目中关联工作树。")
        return
      }
      plan.set(options)
      action.set(cmd)
    })
  }
  const ok = () =>
    !disabled() &&
    !!action() &&
    commands().includes(action()!) &&
    (action() !== "start" || (!!draft() && (!plan()?.sections.length || !!section()))) &&
    (!["pause", "resolve_draft_questions"].includes(action()!) || !!draft().trim()) &&
    (action() !== "reject" || (!!draft().trim() && draft().trim().length <= 512)) &&
    (action() !== "planning" || draft() !== (row()?.priority ?? "medium"))
  function submit() {
    if (!ok()) return
    const cmd = action()!,
      t = row()!,
      snapshot = page()!
    action.set(null)
    void run(async () => {
      let outcome = "工单已更新",
        seq = 0
      if (cmd === "start") outcome = await service.start(snapshot, t, plan()!, draft(), section())
      else if (cmd === "bind") outcome = await service.bind(snapshot, t, session()!)
      else seq = await service.update(snapshot, t, cmd, draft(), view()!, scope()!)
      if (!alive) return
      await load()
      if (alive && page()) message.set(page()!.snapshot.seq >= seq ? outcome : "工单已提交，请刷新查看新版本。")
    }, true)
  }
  return (
    <View class="gap-3">
      <View class="flex-row items-center gap-2">
        <Text class="min-w-0 flex-1 text-sm font-medium text-foreground">
          {page()
            ? "共 " +
              page()!.data.counts.total +
              " 项 · 执行中 " +
              page()!.data.counts.doing +
              " · 阻塞 " +
              page()!.data.counts.blocked
            : "项目工单"}
        </Text>
        <If when={!!page() && !selected()}>
          <Button
            id="work-sprints"
            compact
            label={sprintMode() ? "返回工单" : "Sprint"}
            disabled={disabled()}
            onPress={() => sprintMode.set(!sprintMode())}
          />
        </If>
        <Button
          id="work-refresh"
          compact
          label="刷新"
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
        <Text class={muted}>正在读取…</Text>
      </If>
      <If when={!!notice()}>
        <View class={card}>
          <Text testID="work-status" class={muted}>
            {notice()}
          </Text>
        </View>
      </If>
      <If when={!!error()}>
        <Text testID="work-error" class="text-sm text-destructive">
          {error()}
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
          label="重置筛选"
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
        <Text class={muted}>{message()}</Text>
      </If>
      <If when={!!selected()}>
        <Button
          id="work-back"
          compact
          label="返回工单列表"
          disabled={disabled()}
          onPress={() => {
            hide()
            error.set("")
          }}
        />
        <View class={card}>
          <Text class={title}>{row()?.contract.title}</Text>
          <Text class={muted}>{row()?.contract.objective}</Text>
          <If when={!!row()?.blocked?.reason}>
            <Text class="text-sm text-destructive">{row()?.blocked?.reason}</Text>
          </If>
          <If when={!!row()?.contract.constraints?.length}>
            <Text class={muted}>{"约束 · " + row()?.contract.constraints.join(" · ")}</Text>
          </If>
          <If when={!!row()?.contract.acceptance?.length}>
            <Text class={muted}>{"验收 · " + row()?.contract.acceptance.join(" · ")}</Text>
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
        </View>
        <If when={!!view()}>
          <View class={card}>
            <Text class={title}>执行记录</Text>
            <Each of={view()?.assignments ?? []} key={(a) => a.id}>
              {(a) => <Text class={muted}>{a().state + " · " + (a().runtime?.session_id || a().id)}</Text>}
            </Each>
            <Each of={view()?.requests ?? []} key={(r) => r.id}>
              {(r) => (
                <View class="gap-2">
                  <Text class={title}>{(r().status === "open" ? "待处理" : r().status) + " · " + r().prompt}</Text>
                  <If when={!!approval(r())}>
                    <Text class={muted}>{approval(r())?.kind + " → " + approval(r())?.target}</Text>
                    <Text class={muted}>
                      {"风险 · " +
                        approval(r())?.risk +
                        "　权限 · " +
                        (approval(r())?.permissions?.join("、") || "无额外权限")}
                    </Text>
                    <If when={!!approval(r())?.amount}>
                      <Text class={muted}>{"金额 · " + approval(r())?.amount}</Text>
                    </If>
                    <Text class={muted}>{"数据摘要 · " + approval(r())?.data_hash}</Text>
                  </If>
                  <If when={!!r().answer}>
                    <Text class={muted}>{"答复 · " + r().answer}</Text>
                  </If>
                  <If when={replyAllowed(r())}>
                    <View class="flex-row flex-wrap gap-2">
                      <If
                        when={!!approval(r())}
                        else={
                          <Button
                            compact
                            id={"work-answer-" + r().id}
                            label="答复问题"
                            disabled={disabled()}
                            onPress={() => response.set({ request: r(), reply: "answer", answer: "" })}
                          />
                        }
                      >
                        <Button
                          compact
                          id={"work-approve-" + r().id}
                          label="批准本次操作"
                          disabled={disabled()}
                          onPress={() => response.set({ request: r(), reply: "approve", answer: "" })}
                        />
                        <Button
                          compact
                          id={"work-deny-" + r().id}
                          label="拒绝"
                          disabled={disabled()}
                          onPress={() => response.set({ request: r(), reply: "deny", answer: "" })}
                        />
                      </If>
                    </View>
                  </If>
                </View>
              )}
            </Each>
            <Each of={view()?.submissions ?? []} key={(r) => r.id}>
              {(r) => (
                <View class="gap-1">
                  <Text class={muted}>{"提交 · " + r().id}</Text>
                  <Text class={muted}>{r().evidence?.join("\n")}</Text>
                  <Text class={muted}>
                    {r()
                      .artifacts?.map((a) => a.uri + " · " + a.sha256)
                      .join("\n")}
                  </Text>
                </View>
              )}
            </Each>
            <If when={!view()?.assignments.length && !view()?.requests.length && !view()?.submissions.length}>
              <Text class={muted}>暂无分配、请求或提交</Text>
            </If>
          </View>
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
              if (alive && page())
                message.set(page()!.snapshot.seq >= committed ? "Sprint 已更新" : "Sprint 已提交，请刷新查看结果。")
            }, true)
          }
        />
      </If>
      <If when={!!page() && !selected() && !sprintMode()}>
        <ProjectBoard
          page={page()!}
          project={p}
          sprints={sprints()}
          moreSprints={() => void run(() => loadSprints(page()!.snapshot, true))}
          view={board}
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
      <If when={!!response()}>
        <Modal
          title={replyLabel()}
          action={replyLabel()}
          cancel={() => response.set(null)}
          confirm={sendReply}
          danger={response()?.reply === "approve"}
          subject={row()?.contract.title}
          disabled={disabled() || (response()?.reply === "answer" && !response()?.answer.trim())}
        >
          <Text class={title}>{response()?.request.prompt}</Text>
          <If
            when={response()?.reply === "answer"}
            else={
              <Text class={muted}>
                {response()
                  ? approval(response()!.request)?.kind +
                    " → " +
                    approval(response()!.request)?.target +
                    " · 风险 " +
                    approval(response()!.request)?.risk
                  : ""}
              </Text>
            }
          >
            <Input
              class={settingsField}
              testID="work-answer"
              accessibilityLabel="答复"
              placeholder="输入答复"
              value={response()?.answer ?? ""}
              onChange={(e) => {
                if (response()) response.set({ ...response()!, answer: e.value })
              }}
            />
          </If>
        </Modal>
      </If>
      <If when={!!action()}>
        <Modal
          title={labels[action()!]}
          subject={row()?.contract.title}
          description={
            action() === "bind"
              ? "将工单分配给当前会话并启动执行。" + session()?.title
              : action() === "start"
                ? "请确认本次执行使用的工作树和分组。"
                : action() === "cancel"
                  ? "将取消此工单，可能中断正在运行的工作。"
                  : "确认修改当前工单。"
          }
          cancel={() => action.set(null)}
          confirm={submit}
          action={labels[action()!]}
          disabled={!ok()}
          danger={action() === "cancel" || action() === "accept" || action() === "reject"}
        >
          <If when={action() === "accept" || action() === "reject"}>
            <Text class={muted}>{"提交 · " + row()?.current_submission}</Text>
            <Text class={muted}>
              {view()
                ?.submissions.find((s) => s.id === row()?.current_submission)
                ?.evidence.join("\n")}
            </Text>
            <If when={action() === "reject"}>
              <Input
                class={settingsField}
                testID="work-feedback"
                accessibilityLabel="退回原因"
                placeholder="请输入退回原因，最多 512 个字符"
                value={draft()}
                onChange={(e) => draft.set(e.value)}
              />
            </If>
          </If>
          <If when={action() === "planning"}>
            <SelectField id="work-priority" label="优先级" value={draft()} options={priorities} onChange={draft.set} />
          </If>
          <If when={action() === "start"}>
            <SelectField
              id="work-tree"
              label="工作树"
              placeholder="选择执行工作树"
              options={
                plan()?.worktrees.map((t) => ({ value: t.worktree, label: t.branch + " · " + t.worktree })) ?? []
              }
              value={draft()}
              onChange={draft.set}
              searchable
            />
            <If when={!!plan()?.sections.length}>
              <SelectField
                id="work-section"
                label="分组"
                placeholder="选择会话分组"
                options={plan()?.sections.map((s) => ({ value: s.id, label: s.name })) ?? []}
                value={section()}
                onChange={section.set}
              />
            </If>
          </If>
          <If when={action() === "pause" || action() === "resolve_draft_questions"}>
            <Input
              testID="work-reason"
              accessibilityLabel="说明"
              placeholder={action() === "pause" ? "请输入暂停原因" : "答复草稿中的问题"}
              class={settingsField}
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
  const approvals = signal<Awaited<ReturnType<ProjectClient["approvals"]>> | null>(null)
  const scope = signal<TicketScope | null>(null),
    loading = signal(true),
    error = signal("")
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
      if (alive) error.set(projectError(e, true))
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
          if (
            !workUnavailable(s) &&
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
            eligible.set(initialization(s))
            error.set(eligible() ? "Supervisor 尚未初始化工单范围。" : workUnavailable(s) || "工单概览不完整，请刷新。")
          }
        })
        .catch((e) => {
          if (alive) error.set(projectError(e))
        })
        .finally(() => {
          if (alive) loading.set(false)
        }),
  )
  return (
    <View class={card}>
      <If when={!!approvals()?.length}>
        <Text class={title}>待确认的会话</Text>
        <Each of={approvals() ?? []} key={(item) => item.session_id}>
          {(item) => (
            <Button
              id={"pending-" + item().session_id}
              disabled={props.locked}
              label={item().title || "未命名会话"}
              onPress={() => props.pending?.(item().session_id, item().created_at)}
            />
          )}
        </Each>
      </If>
      <Text class={title}>工单概览</Text>
      <If when={!!eligible()}>
        <Button
          id="scope-initialize"
          label="初始化工单范围"
          disabled={loading() || props.locked}
          onPress={() => confirm.set(true)}
        />
        <If when={confirm()}>
          <Modal
            title="初始化 Supervisor 工单范围"
            description="将在当前 Bamboo 主机上为此 Supervisor 创建并绑定工单范围，供所有项目共用。不会导入历史记录，也不会更改调度设置。"
            action="确认初始化"
            danger
            cancel={() => confirm.set(false)}
            confirm={() => void initialize()}
            disabled={loading() || props.locked}
          >
            <Text class={muted}>{"Supervisor 实例 · " + eligible()?.incarnation_id}</Text>
            <Text class={muted}>{"绑定版本 · " + eligible()?.binding_revision}</Text>
          </Modal>
        </If>
      </If>
      <If when={!!stats()} else={<Text class={muted}>{loading() ? "正在加载…" : error()}</Text>}>
        <Text class={muted}>{"工单 " + stats()?.work_count + " · 待验收 " + stats()?.needs_acceptance}</Text>
        <Text class={muted}>{"待答复 " + stats()?.open_questions + " · 待审批 " + stats()?.open_approvals}</Text>
        <Text class={muted}>{scope()?.dispatch_enabled ? "已启用调度" : "调度已关闭"}</Text>
      </If>
    </View>
  )
}
