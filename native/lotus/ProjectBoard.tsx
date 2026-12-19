import { Button, Checkbox, focusRing, Icon, Segments, SelectField, TextField } from "../lotus-kit"
import { colorScheme, computed, signal, Text, token, View } from "nsh"
import { deadlineInstant, workDeadlineStatus } from "../../src/lib/project-work/workDeadline"
import type { SprintPage } from "../../src/services/tickets/sprintProtocol"
import type { ProjectManifest } from "./ProjectService"
import type { BoardPage, BoardQuery, Ticket } from "./ProjectTickets"

const muted = "text-xs text-muted-foreground"
export const workStates: Record<string, string> = {
  draft: "草稿",
  ready: "待派发",
  active: "进行中",
  submitted: "待验收",
  accepted: "已验收",
  blocked: "阻塞",
  cancelled: "已取消",
}
export const priorities = [
  { value: "low", label: "低" },
  { value: "medium", label: "中" },
  { value: "high", label: "高" },
  { value: "critical", label: "紧急" },
]
const order = [
  { value: "", label: "默认顺序" },
  { value: "updated", label: "最近更新" },
  { value: "priority", label: "优先级从高到低" },
  { value: "expected_completion", label: "预期时间从早到晚" },
]
const modes = [
  { value: "board", label: "看板", icon: "board" as const },
  { value: "list", label: "列表", icon: "list" as const },
]
// Same light and dark tones as the Lotus project board.
export function workColor(state: string) {
  const dark = colorScheme() === "dark"
  if (state === "active") return dark ? "#9ac5f3" : "#1d5c9f"
  if (state === "submitted" || state === "paused") return dark ? "#f0c477" : "#8b5b14"
  if (state === "accepted") return dark ? "#8ad9b4" : "#1d6b50"
  if (state === "blocked") return dark ? "#f3a8a8" : "#a33b3b"
  return token("muted-foreground")
}
const lanes = [
  { id: "todo", label: "待办", state: "ready", icon: "stageTodo" },
  { id: "doing", label: "进行中", state: "active", icon: "stageDoing" },
  { id: "testing", label: "待验收", state: "submitted", icon: "stageTesting" },
  { id: "done", label: "已验收", state: "accepted", icon: "stageDone" },
] as const
const phase = { active: "进行中", planned: "已计划", closed: "已结束" }

// Hold view preferences in the project tab, including while a detail is open.
// Only the host's query is sent on each page of the same snapshot.
export function boardView() {
  const criteria = signal<BoardQuery>({ includeCancelled: false })
  const asOf = signal(new Date().toISOString())
  const localOrder = signal(""),
    localPriority = signal("")
  const mode = signal("board"),
    search = signal(""),
    status = signal(""),
    context = signal(false)
  function reset() {
    search.set("")
    status.set("")
    localOrder.set("")
    localPriority.set("")
  }
  return { localOrder, localPriority, criteria, asOf, mode, search, status, context, reset }
}

type Props = {
  legacy?: boolean
  sprints: SprintPage | null
  moreSprints: () => void
  project: ProjectManifest
  page: BoardPage
  view: ReturnType<typeof boardView>
  disabled: boolean
  apply: (next: BoardQuery) => void
  inspect: (id: string) => void
  more: () => void
}

function localTime(value?: string | null) {
  return value && Number.isFinite(Date.parse(value)) ? new Date(value).toLocaleString() : "—"
}

function TicketCard(props: {
  ticket: Ticket
  asOf: string
  column: boolean
  disabled: boolean
  inspect: (id: string) => void
}) {
  const t = () => props.ticket
  const tone = () => workColor(t().paused ? "paused" : t().state)
  const deadline = computed(() => workDeadlineStatus(t().expected_completion_at, props.asOf, t().state))
  return (
    <View
      testID={"ticket-" + t().id}
      role="button"
      accessible
      focusable
      accessibilityLabel={t().contract.title}
      disabled={props.disabled}
      onPress={() => props.inspect(t().id)}
      focusVisibleStyle={focusRing()}
      class={
        props.column
          ? "rounded-[10px] border border-border bg-background gap-1.5 p-2.5 hover:bg-accent"
          : "rounded-xl border border-border bg-background gap-2 p-4 hover:bg-accent"
      }
    >
      <View class="flex-row items-center gap-1">
        <Text class="min-w-0 flex-1 text-sm font-medium text-foreground">{t().contract.title}</Text>
        <Icon name="next" size={13} />
      </View>
      <If when={!props.column}>
        <Text class="text-sm text-muted-foreground">{t().contract.objective}</Text>
      </If>
      <View class="flex-row flex-wrap gap-1.5 items-center">
        <Text
          class="rounded px-1.5 py-0.5 text-xs"
          style={{ color: tone(), backgroundColor: tone().slice(0, 7) + "1c" }}
        >
          {t().paused ? "已暂停" : (workStates[t().state] ?? t().state)}
        </Text>
        <Text class={muted}>
          {"优先级 " + (priorities.find((o) => o.value === (t().priority ?? "medium"))?.label || "未知")}
        </Text>
      </View>
      <If when={!!t().expected_completion_at}>
        <Text class={muted}>
          {deadline() === "invalid" ? "预期时间无效" : "预期 " + localTime(t().expected_completion_at)}
        </Text>
        <If when={deadline() === "overdue"}>
          <Text testID={"overdue-" + t().id} class="text-xs font-medium text-destructive">
            已逾期
          </Text>
        </If>
      </If>
      <If when={!!t().blocked?.reason}>
        <Text class="text-xs text-destructive">{t().blocked?.reason}</Text>
      </If>
      <Text class="truncate font-mono text-xs text-muted-foreground">{t().id}</Text>
      <If when={!!t().current_submission || !!t().accepted_submission}>
        <View class="flex-row items-center gap-1">
          <Icon name="page" size={13} />
          <Text class={muted}>存在提交</Text>
        </View>
      </If>
    </View>
  )
}

function SprintChoice(props: Props) {
  const list = () => props.sprints
  const selected = () => props.view.criteria().sprintFilter
  const value = () => {
    const filter = selected()
    return filter?.kind === "sprint" ? "sprint:" + filter.sprint_id : (filter?.kind ?? "all")
  }
  const options = computed(() => {
    const choices = [
      { value: "all", label: "全部工单" },
      { value: "backlog", label: "待规划工单" },
    ]
    for (const s of list()?.data ?? [])
      choices.push({ value: "sprint:" + s.id, label: s.definition.name + " · " + phase[s.status] })
    const current = selected()
    if (current?.kind === "sprint" && !choices.some((o) => o.value === value()))
      choices.push({ value: value(), label: "Sprint · " + current.sprint_id })
    return choices
  })
  return (
    <View class="min-w-0 flex-1 flex-row items-center gap-2">
      <View class="min-w-0 flex-1">
        <SelectField
          compact
          id="work-scope"
          label="工单范围"
          options={options()}
          value={value()}
          searchable={options().length > 8}
          disabled={props.disabled || (!list() && !selected())}
          onChange={(v) =>
            props.apply({
              ...props.view.criteria(),
              sprintFilter:
                v === "all"
                  ? undefined
                  : v === "backlog"
                    ? { kind: "backlog" }
                    : { kind: "sprint", sprint_id: v.slice(7) },
            })
          }
        />
      </View>
      <If when={!!list()?.next_cursor}>
        <Button
          id="work-scope-more"
          compact
          label="更多 Sprint"
          disabled={props.disabled}
          onPress={props.moreSprints}
        />
      </If>
    </View>
  )
}

export function ProjectBoard(props: Props) {
  const { view, project } = props
  const width = signal(0)
  const columns = () => (width() >= 640 ? 4 : width() >= 396 ? 2 : 1)
  const narrow = () => width() < 540
  const criteria = view.criteria
  const stageOptions = computed(() => [
    { value: "", label: "全部状态" },
    ...Object.keys(workStates)
      .filter((k) => k !== "cancelled" || criteria().includeCancelled)
      .map((value) => ({ value, label: workStates[value] })),
  ])
  const localFilter = () => !!view.search().trim() || !!view.status() || !!(props.legacy && view.localPriority())
  const rows = computed(() => {
    const term = view.search().trim().toLowerCase()
    const list = props.page.data.rows.filter(
      ({ ticket: t }) =>
        (!props.legacy || !view.localPriority() || (t.priority ?? "medium") === view.localPriority()) &&
        (!view.status() || t.state === view.status()) &&
        (!term || [t.contract.title, t.id, t.contract.objective].some((v) => v.toLowerCase().includes(term))),
    )
    if (!props.legacy || !view.localOrder()) return list
    const rank = (t: Ticket) => priorities.findIndex((item) => item.value === (t.priority ?? "medium"))
    return list.sort(({ ticket: a }, { ticket: b }) => {
      if (view.localOrder() === "updated") return (b.updated_seq ?? 0) - (a.updated_seq ?? 0)
      if (view.localOrder() === "priority") return rank(b) - rank(a)
      const left = deadlineInstant(a.expected_completion_at),
        right = deadlineInstant(b.expected_completion_at)
      return left === right ? 0 : left === null ? 1 : right === null ? -1 : left < right ? -1 : 1
    })
  })
  const unplaced = computed(() => rows().filter((r) => r.stage === null))
  const paths = [...new Set([project.project_path, ...project.workspace_bindings.map((w) => w.path)].filter(Boolean))]
  const filtered = () =>
    localFilter() ||
    (props.legacy && view.localOrder()) ||
    criteria().includeCancelled ||
    criteria().order ||
    criteria().priority ||
    criteria().overdueAsOf ||
    criteria().sprintFilter
  function change(next: Partial<BoardQuery>) {
    if (next.includeCancelled === false && view.status() === "cancelled") view.status.set("")
    props.apply({ ...criteria(), ...next })
  }
  return (
    <View class="gap-3 min-w-0" onLayout={(e) => width.set(Math.floor(e.bounds.size.width))}>
      <View class="flex-row flex-wrap items-center gap-3">
        <Segments
          compact
          id="work"
          value={view.mode()}
          options={modes}
          change={view.mode.set}
          disabled={props.disabled}
        />
        <Checkbox
          id="work-cancelled"
          label="显示已取消"
          checked={criteria().includeCancelled}
          disabled={props.disabled}
          onChange={(includeCancelled) => change({ includeCancelled })}
        />
        <View
          role="button"
          accessible
          focusable
          testID="work-context"
          accessibilityLabel="项目上下文"
          focusVisibleStyle={focusRing()}
          onPress={() => view.context.set(!view.context())}
          class="h-8 flex-row items-center rounded-lg gap-1 px-1 hover:bg-accent"
        >
          <Icon name={view.context() ? "down" : "next"} size={13} />
          <Text class={muted}>项目上下文</Text>
        </View>
        <If when={!!filtered()}>
          <Button
            id="work-reset"
            compact
            label="重置"
            disabled={props.disabled}
            onPress={() => {
              view.reset()
              props.apply({ includeCancelled: false })
            }}
          />
        </If>
      </View>
      <If when={view.context()}>
        <View class="gap-1 rounded-xl bg-muted/70 p-3">
          <Text class="text-sm text-foreground">
            {project.name + " · 项目版本 " + project.revision + " · 资源版本 " + project.resource_revision}
          </Text>
          <Text class={muted}>{project.id}</Text>
          <Each of={paths} key={(path) => path!}>
            {(path) => <Text class={muted}>{path()}</Text>}
          </Each>
        </View>
      </If>
      <View class={narrow() ? "gap-2" : "flex-row items-center gap-2"}>
        <View class={narrow() ? "h-9 flex-row" : "min-w-0 flex-1 flex-row"}>
          <SprintChoice {...props} />
        </View>
        <View class={narrow() ? "flex-row gap-2" : "min-w-0 flex-[2] flex-row gap-2"}>
          <View class="min-w-0 flex-1">
            <TextField
              testID="work-search"
              accessibilityLabel="搜索已加载工单"
              placeholder="搜索已加载工单"
              class="h-9"
              value={view.search()}
              onChange={(e) => view.search.set(e.value)}
            />
          </View>
          <SelectField
            compact
            id="work-state"
            label="状态"
            width={116}
            options={stageOptions()}
            value={view.status()}
            onChange={view.status.set}
          />
        </View>
      </View>
      <If when={props.page.project_board_planning_v1 === true || props.legacy}>
        <View class={narrow() ? "gap-2" : "flex-row gap-2"}>
          <View class={narrow() ? "gap-1" : "min-w-0 flex-1 gap-1"}>
            <Text class={muted}>排序</Text>
            <SelectField
              compact
              id="work-order"
              label="排序"
              options={order}
              value={props.legacy ? view.localOrder() : (criteria().order ?? "")}
              disabled={props.disabled}
              onChange={(v) =>
                props.legacy ? view.localOrder.set(v) : change({ order: (v || undefined) as BoardQuery["order"] })
              }
            />
          </View>
          <View class={narrow() ? "gap-1" : "min-w-0 flex-1 gap-1"}>
            <Text class={muted}>优先级过滤</Text>
            <SelectField
              compact
              id="work-priority"
              label="优先级过滤"
              options={[{ value: "", label: "全部优先级" }, ...priorities]}
              value={props.legacy ? view.localPriority() : (criteria().priority ?? "")}
              disabled={props.disabled}
              onChange={(v) =>
                props.legacy
                  ? view.localPriority.set(v)
                  : change({ priority: (v || undefined) as BoardQuery["priority"] })
              }
            />
          </View>
          <View class={narrow() ? "gap-1" : "min-w-0 flex-1 gap-1"}>
            <Text class={muted}>预期时间过滤</Text>
            <SelectField
              compact
              id="work-deadline"
              label="预期时间过滤"
              options={[
                { value: "", label: "全部预期时间" },
                { value: "overdue", label: "已逾期" },
              ]}
              value={criteria().overdueAsOf ? "overdue" : ""}
              disabled={props.disabled}
              onChange={(v) => change({ overdueAsOf: v ? new Date().toISOString() : undefined })}
            />
          </View>
        </View>
        <Text class={muted}>{"快照时间 · " + localTime(view.asOf())}</Text>
      </If>
      <If
        when={view.mode() === "board"}
        else={
          <Each of={rows()} key={(r) => r.ticket.id}>
            {(r) => (
              <TicketCard
                ticket={r().ticket}
                asOf={view.asOf()}
                column={false}
                disabled={props.disabled}
                inspect={props.inspect}
              />
            )}
          </Each>
        }
      >
        <View class="flex-row flex-wrap items-start gap-2">
          <Each of={lanes} key={(l) => l.id}>
            {(l) => {
              const items = computed(() => rows().filter((r) => r.stage === l().id))
              const count = () => (localFilter() ? items().length : props.page.data.counts[l().id])
              return (
                <View
                  testID={"work-lane-" + l().id}
                  class="rounded-xl bg-muted/70 p-1.5 gap-1.5"
                  style={{ width: Math.max(1, Math.floor((width() + 8) / columns()) - 8) }}
                >
                  <View class="flex-row items-center px-1.5 py-1 gap-1.5">
                    <Icon name={l().icon} size={14} color={workColor(l().state)} />
                    <Text class="min-w-0 flex-1 text-sm font-medium text-foreground">{l().label}</Text>
                    <Text class={muted}>{String(count())}</Text>
                  </View>
                  <Each of={items()} key={(r) => r.ticket.id}>
                    {(r) => (
                      <TicketCard
                        ticket={r().ticket}
                        asOf={view.asOf()}
                        column
                        disabled={props.disabled}
                        inspect={props.inspect}
                      />
                    )}
                  </Each>
                  <If when={rows().length > 0 && !items().length}>
                    <Text class="text-center text-xs text-muted-foreground py-4">
                      {count() > 0 ? "加载更多以查看" : "暂无工单"}
                    </Text>
                  </If>
                </View>
              )
            }}
          </Each>
        </View>
        <If when={!!unplaced().length}>
          <Text class={muted}>未分栏工单</Text>
          <Each of={unplaced()} key={(r) => r.ticket.id}>
            {(r) => (
              <TicketCard
                ticket={r().ticket}
                asOf={view.asOf()}
                column={false}
                disabled={props.disabled}
                inspect={props.inspect}
              />
            )}
          </Each>
        </If>
      </If>
      <If when={!rows().length}>
        <Text class="text-sm text-muted-foreground">
          {filtered() ? "没有匹配的工单" : "暂时没有工单，可前往项目经理会话安排工作。"}
        </Text>
      </If>
      <If when={!!props.page.next_cursor}>
        <Button id="work-more" label="加载更多" disabled={props.disabled} onPress={props.more} />
      </If>
    </View>
  )
}
