import { projectText } from "./locales/project"
import { supervisorLabels, ticketState } from "./SupervisorLabels"
import { text } from "./preferences"
import { Button, Checkbox, focusRing, Icon, Segments, SelectField, TextField } from "../lotus-kit"
import { colorScheme, computed, signal, Text, token, View } from "nsh"
import { deadlineInstant, workDeadlineStatus } from "../../src/lib/project-work/workDeadline"
import type { SprintPage } from "../../src/services/tickets/sprintProtocol"
import type { ProjectManifest } from "./ProjectService"
import type { BoardPage, BoardQuery, Ticket } from "./ProjectTickets"
import { ProjectDeliveryPanel, type DeliveryProps, type DeliveryPosition } from "./ProjectDeliveryPanel"

const muted = "text-xs text-muted-foreground"
const workStates = ["draft", "ready", "active", "submitted", "accepted", "blocked", "cancelled"] as const
export const priorities = [
  {
    value: "low",
    get label() {
      return text("low_aa9e366f")
    },
  },
  {
    value: "medium",
    get label() {
      return text("medium_a567bdaa")
    },
  },
  {
    value: "high",
    get label() {
      return text("high_b1c27820")
    },
  },
  {
    value: "critical",
    get label() {
      return text("project_work_controls_priorities_critical")
    },
  },
]
const order = [
  {
    value: "",
    get label() {
      return text("project_work_order_default")
    },
  },
  {
    value: "updated",
    get label() {
      return text("project_work_controls_order_updated")
    },
  },
  {
    value: "priority",
    get label() {
      return text("project_work_controls_order_priority")
    },
  },
  {
    value: "expected_completion",
    get label() {
      return text("project_work_controls_order_deadline")
    },
  },
]
const modes = [
  {
    value: "board",
    get label() {
      return text("project_work_board")
    },
    icon: "board" as const,
  },
  {
    value: "list",
    get label() {
      return text("project_work_list")
    },
    icon: "list" as const,
  },
]
const deliveryModes = [...modes, { value: "delivery", get label() { return text("delivery_tab") } }]
const compactModes = deliveryModes.map(item => ({ value: item.value, get label() { return item.label } }))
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
  {
    id: "todo",
    get label() {
      return text("project_work_todo")
    },
    state: "ready",
    icon: "stageTodo",
  },
  {
    id: "doing",
    get label() {
      return supervisorLabels.active
    },
    state: "active",
    icon: "stageDoing",
  },
  {
    id: "testing",
    get label() {
      return supervisorLabels.submitted
    },
    state: "submitted",
    icon: "stageTesting",
  },
  {
    id: "done",
    get label() {
      return supervisorLabels.accepted
    },
    state: "accepted",
    icon: "stageDone",
  },
] as const
const phase = {
  get active() {
    return supervisorLabels.active
  },
  get planned() {
    return text("project_sprint_planned")
  },
  get closed() {
    return projectText("closed")
  },
}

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
  const delivery: DeliveryPosition = { count: 0 }
  function reset() {
    search.set("")
    status.set("")
    localOrder.set("")
    localPriority.set("")
  }
  return { localOrder, localPriority, criteria, asOf, mode, search, status, context, reset, delivery }
}

type Props = {
  delivery?: Omit<DeliveryProps, "visible" | "position" | "inspect" | "disabled">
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
          {t().paused ? text("project_work_controls_paused") : ticketState(t().state)}
        </Text>
        <Text class={muted}>
          {text("project_work_controls_priority") +
            " " +
            (priorities.find((o) => o.value === (t().priority ?? "medium"))?.label || supervisorLabels.unknown)}
        </Text>
      </View>
      <If when={!!t().expected_completion_at}>
        <Text class={muted}>
          {deadline() === "invalid"
            ? projectText("invalidDeadline")
            : projectText("due") + " " + localTime(t().expected_completion_at)}
        </Text>
        <If when={deadline() === "overdue"}>
          <Text testID={"overdue-" + t().id} class="text-xs font-medium text-destructive">
            {text("project_work_controls_overdue_only")}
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
          <Text class={muted}>{text("project_work_evidence_pending")}</Text>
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
      { value: "all", label: supervisorLabels.allTickets },
      { value: "backlog", label: text("project_sprint_backlog") },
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
          label={text("project_sprint_filter")}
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
          label={projectText("moreSprints")}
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
    { value: "", label: projectText("allStates") },
    ...workStates
      .filter((k) => k !== "cancelled" || criteria().includeCancelled)
      .map((value) => ({ value, label: ticketState(value) })),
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
  const visible = computed(() => new Set(rows().map(row => row.ticket.id)))
  const delivery = () => view.mode() === "delivery" && !!props.delivery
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
          options={props.delivery ? narrow() ? compactModes : deliveryModes : modes}
          change={view.mode.set}
          disabled={props.disabled}
        />
        <Checkbox
          id="work-cancelled"
          label={text("project_work_cancelled")}
          checked={criteria().includeCancelled}
          disabled={props.disabled}
          onChange={(includeCancelled) => change({ includeCancelled })}
        />
        <View
          role="button"
          accessible
          focusable
          testID="work-context"
          accessibilityLabel={text("project_work_context")}
          focusVisibleStyle={focusRing()}
          onPress={() => view.context.set(!view.context())}
          class="h-8 flex-row items-center rounded-lg gap-1 px-1 hover:bg-accent"
        >
          <Icon name={view.context() ? "down" : "next"} size={13} />
          <Text class={muted}>{text("project_work_context")}</Text>
        </View>
        <If when={!!filtered()}>
          <Button
            id="work-reset"
            compact
            label={text("reset_cb5d682b")}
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
            {project.name +
              " · " +
              projectText("projectRevision") +
              " " +
              project.revision +
              " · " +
              projectText("resourceRevision") +
              " " +
              project.resource_revision}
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
              accessibilityLabel={projectText("searchTickets")}
              placeholder={projectText("searchTickets")}
              class="h-9"
              value={view.search()}
              onChange={(e) => view.search.set(e.value)}
            />
          </View>
          <SelectField
            compact
            id="work-state"
            label={text("status_6320b4a8")}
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
            <Text class={muted}>{text("project_work_controls_order")}</Text>
            <SelectField
              compact
              id="work-order"
              label={text("project_work_controls_order")}
              options={order}
              value={props.legacy ? view.localOrder() : (criteria().order ?? "")}
              disabled={props.disabled}
              onChange={(v) =>
                props.legacy ? view.localOrder.set(v) : change({ order: (v || undefined) as BoardQuery["order"] })
              }
            />
          </View>
          <View class={narrow() ? "gap-1" : "min-w-0 flex-1 gap-1"}>
            <Text class={muted}>{text("project_work_controls_filter_priority")}</Text>
            <SelectField
              compact
              id="work-priority"
              label={text("project_work_controls_filter_priority")}
              options={[{ value: "", label: text("project_work_controls_all_priorities") }, ...priorities]}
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
            <Text class={muted}>{text("project_work_controls_filter_deadline")}</Text>
            <SelectField
              compact
              id="work-deadline"
              label={text("project_work_controls_filter_deadline")}
              options={[
                { value: "", label: text("project_work_controls_any_deadline") },
                { value: "overdue", label: text("project_work_controls_overdue_only") },
              ]}
              value={criteria().overdueAsOf ? "overdue" : ""}
              disabled={props.disabled}
              onChange={(v) => change({ overdueAsOf: v ? new Date().toISOString() : undefined })}
            />
          </View>
        </View>
        <Text class={muted}>{text("project_work_controls_as_of") + " · " + localTime(view.asOf())}</Text>
      </If>
      <If when={delivery()}>
        <Each of={[props.page]} key={page => JSON.stringify([page.snapshot, page.data.rows.length])}>
          {() => <ProjectDeliveryPanel {...props.delivery!} visible={visible}
            disabled={() => props.disabled} inspect={props.inspect} position={view.delivery} />}
        </Each>
      </If>
      <If
        when={view.mode() === "board"}
        else={
          <Each of={delivery() ? [] : rows()} key={(r) => r.ticket.id}>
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
                      {count() > 0 ? projectText("loadToView") : text("project_work_empty_stage")}
                    </Text>
                  </If>
                </View>
              )
            }}
          </Each>
        </View>
        <If when={!!unplaced().length}>
          <Text class={muted}>{projectText("uncategorized")}</Text>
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
      <If when={!rows().length && (!delivery() || !!localFilter())}>
        <Text class="text-sm text-muted-foreground">
          {filtered() ? projectText("noMatches") : projectText("noTickets")}
        </Text>
      </If>
      <If when={!!props.page.next_cursor}>
        <Button id="work-more" label={text("project_work_more")} disabled={props.disabled} onPress={props.more} />
      </If>
    </View>
  )
}
