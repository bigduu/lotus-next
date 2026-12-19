import { Scroll, windowSize, Text, View, computed, untracked, signal, cleanup } from "nsh"
import { Input } from "nsh/base"
import { Button, Modal } from "./ui"
import { SelectField } from "./SelectField"
import { settingsCard, settingsField } from "./settingsStyle"
import { ensure, projectError, type ProjectClient, type ProjectManifest } from "./ProjectService"
import { workUnavailable, type BoardPage, type TicketScope } from "./ProjectTickets"
import {
  createSprintClient,
  type SprintAction,
  type SprintCommand,
  type SprintPage,
  type SprintSummary,
  type SprintDestination,
  type SprintView,
} from "../../src/services/tickets/sprintProtocol"
import { formatSprintUtcDateTime, parseSprintUtcDateTime } from "../../src/lib/project-work/sprintUtcDateTime"

const subtitle = "text-sm text-muted-foreground"
const title = "text-base font-medium text-foreground"
const card = settingsCard + " gap-3 p-4"
const actions = {
  create: "创建 Sprint",
  edit: "修改 Sprint",
  add: "添加工单",
  remove: "移出工单",
  start: "启动 Sprint",
  close: "结束 Sprint",
}
const state = { active: "进行中", planned: "计划中", closed: "已结束" }
const backlog = "backlog"
type Props = {
  api: ProjectClient
  scope: TicketScope
  board: BoardPage
  initial: SprintPage | null
  forbidden: () => void
  project: ProjectManifest
  disabled: boolean
  write: (work: () => Promise<number>) => void
}
function canWrite(scope: TicketScope, board: BoardPage) {
  const o = scope.overview,
    b = scope.binding
  return (
    !workUnavailable(scope) &&
    scope.mutation_enabled === true &&
    scope.health === "writable" &&
    !!b &&
    Number.isSafeInteger(b.binding_revision) &&
    b.binding_revision > 0 &&
    !!o &&
    o.snapshot.commit === board.snapshot.commit &&
    o.snapshot.authority_epoch === board.snapshot.authority_epoch &&
    o.snapshot.seq === board.snapshot.seq &&
    o.truncated === false &&
    o.omitted_count === 0 &&
    o.index_seq >= o.snapshot.seq &&
    ["complete", "authoritative_scope"].includes(o.coverage)
  )
}
export function projectSprintClient(api: ProjectClient) {
  const { sprintClient } = createSprintClient(
    {
      get: <T,>(path: string) => api.call<T>(path),
      post: <T,>(path: string, data: object) => api.call<T>(path, "POST", data),
      postOnce: <T,>(path: string, data: object) => api.call<T>(path, "POST", data),
    },
    () => Error("invalid"),
  )
  return sprintClient
}
export function ProjectSprints(props: Props) {
  const { api, scope, board, project } = props
  const sprintClient = projectSprintClient(api)
  const list = signal<SprintPage | null>(props.initial),
    detail = signal<SprintView | null>(null),
    loading = signal(false),
    error = signal("")
  const op = signal<SprintAction["op"] | null>(null),
    name = signal(""),
    goal = signal(""),
    start = signal(""),
    end = signal(""),
    member = signal("")
  const choices = signal<Record<string, string>>({})
  const enabled = () =>
    !props.disabled && !loading() && !!list() && !error() && project.status === "active" && canWrite(scope, board)
  const current = () => detail()?.sprint
  const unfinished = computed(
    () =>
      current()?.members.filter(
        (id) => !detail()!.current_members[id].accepted && detail()!.current_members[id].state !== "cancelled",
      ) ?? [],
  )
  const targets = computed(() => list()?.data.filter((s) => s.id !== current()?.id && s.status !== "closed") ?? [])
  const hasActive = () => list()?.data.some((s) => s.status === "active")
  const tickets = computed(() =>
    board.data.rows
      .filter((r) => r.ticket.kind === "work" && !r.ticket.archived && !current()?.members.includes(r.ticket.id))
      .map((r) => ({ label: r.ticket.contract.title + " · " + r.ticket.id, value: r.ticket.id })),
  )
  const label = (id: string) => board.data.rows.find((r) => r.ticket.id === id)?.ticket.contract.title ?? id
  let alive = true
  cleanup(() => {
    alive = false
  })
  async function read(summary?: SprintSummary) {
    if (loading() || !alive) return
    loading.set(true)
    error.set("")
    try {
      if (summary) {
        const item = await sprintClient.inspect(project.id, summary.id, board.snapshot)
        ensure(
          item.data.sprint.revision === summary.revision &&
            item.data.sprint.status === summary.status &&
            item.data.sprint.members.length === summary.member_count,
        )
        if (alive) detail.set(item.data)
      } else {
        const page = await sprintClient.list(project.id, list() ?? undefined, board.snapshot)
        if (alive) list.set(page)
      }
    } catch (e) {
      if (alive && e instanceof Error && e.message === "forbidden") props.forbidden()
      else if (alive) error.set(projectError(e))
    } finally {
      if (alive) loading.set(false)
    }
  }
  if (!props.initial) untracked(() => void read())
  function open(key: SprintAction["op"], id = "") {
    if (!enabled()) return
    const def = current()?.definition
    name.set(def?.name ?? "")
    goal.set(def?.goal ?? "")
    start.set(formatSprintUtcDateTime(def?.starts_at ?? null) ?? "")
    end.set(formatSprintUtcDateTime(def?.ends_at ?? null) ?? "")
    member.set(id)
    choices.set({})
    op.set(key)
  }
  const action = computed((): SprintAction | null => {
    const key = op(),
      s = current()
    if (!key || (key !== "create" && (!s || s.status === "closed"))) return null
    if (key === "create" || key === "edit") {
      const starts_at = start() ? parseSprintUtcDateTime(start()) : null,
        ends_at = end() ? parseSprintUtcDateTime(end()) : null
      const bytes = new TextEncoder()
      if (
        !name().trim() ||
        !goal().trim() ||
        bytes.encode(name()).length > 256 ||
        bytes.encode(goal()).length > 4096 ||
        starts_at === undefined ||
        ends_at === undefined ||
        (starts_at !== null && ends_at !== null && starts_at > ends_at)
      )
        return null
      const definition = { name: name(), goal: goal(), starts_at, ends_at }
      if (key === "edit" && s) {
        if (Object.entries(definition).every(([k, v]) => s.definition[k as keyof typeof definition] === v)) return null
        return { op: key, expected_revision: s.revision, definition }
      }
      return { op: "create", definition }
    }
    if (!s) return null
    const expected_revision = s.revision
    if (key === "add" || key === "remove")
      return (key === "remove" ? s.members.includes(member()) : tickets().some((t) => t.value === member()))
        ? { op: key, expected_revision, work_id: member() }
        : null
    if (key === "start")
      return s.status === "planned" && !hasActive() && !list()?.next_cursor ? { op: key, expected_revision } : null
    if (key !== "close" || s.status !== "active") return null
    const moves: [string, SprintDestination][] = [],
      revisions: [string, number][] = []
    for (const id of unfinished()) {
      const choice = choices()[id]
      if (choice === backlog) moves.push([id, { destination: "backlog" }])
      else {
        const dest = targets().find((t) => "sprint:" + t.id === choice)
        if (!dest || detail()?.current_members[id].archived) return null
        moves.push([id, { destination: "sprint", sprint_id: dest.id }])
        revisions.push([dest.id, dest.revision])
      }
    }
    return {
      op: key,
      expected_revision,
      dispositions: Object.fromEntries(moves),
      target_revisions: Object.fromEntries(revisions),
    }
  })
  function confirm() {
    const selected = action()
    if (!enabled() || !selected) return
    const item = current()
    const command: SprintCommand = {
      operation_id: crypto.randomUUID(),
      binding: {
        scope_id: scope.binding!.scope_id,
        binding_revision: scope.binding!.binding_revision,
        supervisor_session_id: scope.binding!.supervisor_session_id,
      },
      expected_seq: board.snapshot.seq,
      expected_epoch: board.snapshot.authority_epoch,
      project_id: project.id,
      sprint_id: selected.op === "create" ? crypto.randomUUID() : item!.id,
      source: "Explicit owner Sprint planning",
      action: selected,
    }
    op.set(null)
    props.write(async () => {
      await api.owner()
      const manifest = await api.manifest(project.id)
      const fresh = await api.call<TicketScope>("tickets/scope")
      if (
        !alive ||
        manifest.status !== "active" ||
        manifest.revision !== project.revision ||
        !canWrite(fresh, board) ||
        fresh.binding?.scope_id !== command.binding.scope_id ||
        fresh.binding.binding_revision !== command.binding.binding_revision
      )
        throw Error("conflict")
      const receipt = await sprintClient.command(command)
      return receipt.operation.committed_seq
    })
  }
  return (
    <View class="gap-3">
      <If when={loading()}>
        <Text class={subtitle}>正在读取 Sprint…</Text>
      </If>
      <If when={!!error()}>
        <Text testID="sprint-error" class="text-sm text-destructive">
          {error()}
        </Text>
      </If>
      <If when={!!list() && !current()}>
        <View class="flex-row items-center gap-2">
          <Text class="min-w-0 flex-1 text-base font-medium text-foreground">Sprint 计划</Text>
          <Button
            id="sprint-create"
            compact
            label={actions.create}
            disabled={!enabled()}
            onPress={() => open("create")}
          />
        </View>
        <If when={!list()?.data.length}>
          <Text class={subtitle}>暂无 Sprint</Text>
        </If>
        <Each of={list()?.data ?? []} key={(s) => s.id}>
          {(s) => (
            <View class={card}>
              <View class="flex-row items-center gap-2">
                <Text class="min-w-0 flex-1 text-base font-medium text-foreground">
                  {s().definition.name + " · " + state[s().status]}
                </Text>
                <Button
                  compact
                  id={"sprint-open-" + s().id}
                  label="详情"
                  disabled={props.disabled || loading()}
                  onPress={() => void read(s())}
                />
              </View>
              <Text class={subtitle}>{s().definition.goal}</Text>
              <Text class={subtitle}>
                {"工单 " +
                  s().member_count +
                  " · " +
                  (formatSprintUtcDateTime(s().definition.starts_at) || "未指定开始") +
                  " – " +
                  (formatSprintUtcDateTime(s().definition.ends_at) || "未指定结束") +
                  " UTC"}
              </Text>
            </View>
          )}
        </Each>
        <If when={!!list()?.next_cursor}>
          <Button
            id="sprint-more"
            label="加载更多 Sprint"
            disabled={loading() || props.disabled}
            onPress={() => void read()}
          />
        </If>
      </If>
      <If when={!!current()}>
        <View class="flex-row flex-wrap gap-2">
          <Button
            compact
            id="sprint-back"
            label="返回 Sprint 列表"
            disabled={props.disabled}
            onPress={() => detail.set(null)}
          />
          <If when={current()?.status !== "closed"}>
            <Button compact id="sprint-edit" label={actions.edit} disabled={!enabled()} onPress={() => open("edit")} />
            <Button
              compact
              id="sprint-add"
              label={actions.add}
              disabled={!enabled() || !tickets().length}
              onPress={() => open("add")}
            />
            <If when={current()?.status === "planned"}>
              <Button
                compact
                id="sprint-start"
                label={actions.start}
                disabled={!enabled() || hasActive() || !!list()?.next_cursor}
                onPress={() => open("start")}
              />
            </If>
            <If when={current()?.status === "active"}>
              <Button
                compact
                id="sprint-close"
                label={actions.close}
                disabled={!enabled()}
                onPress={() => open("close")}
              />
            </If>
          </If>
        </View>
        <View class={card}>
          <Text class={title}>{current()?.definition.name}</Text>
          <Text class={subtitle}>{current()?.definition.goal}</Text>
          <Text class={subtitle}>
            {"当前 · 已验收 " +
              detail()?.current_counts.accepted +
              " · 未完成 " +
              detail()?.current_counts.unfinished +
              " · 已取消 " +
              detail()?.current_counts.cancelled}
          </Text>
          <If when={!!current()?.closure}>
            <Text class={subtitle}>
              {"结束时 · 已验收 " +
                current()?.closure?.counts.accepted +
                " · 未完成 " +
                current()?.closure?.counts.unfinished +
                " · 已取消 " +
                current()?.closure?.counts.cancelled}
            </Text>
          </If>
          <Each of={current()?.members ?? []} key={(id) => id}>
            {(id) => (
              <View class="flex-row items-center gap-2">
                <Text class="min-w-0 flex-1 text-sm text-foreground">
                  {label(id()) + " · " + detail()?.current_members[id()]?.state}
                </Text>
                <If when={current()?.status !== "closed"}>
                  <Button
                    compact
                    id={"sprint-remove-" + id()}
                    label="移出"
                    disabled={!enabled()}
                    onPress={() => open("remove", id())}
                  />
                </If>
              </View>
            )}
          </Each>
        </View>
      </If>
      <If when={!!op()}>
        <Modal
          title={actions[op()!]}
          action={actions[op()!]}
          subject={current()?.definition.name}
          confirm={confirm}
          cancel={() => op.set(null)}
          disabled={!enabled() || !action()}
          danger={op() === "close" || op() === "remove"}
        >
          <If when={op() === "create" || op() === "edit"}>
            <Input
              testID="sprint-name"
              class={settingsField}
              accessibilityLabel="名称"
              placeholder="Sprint 名称"
              value={name()}
              onChange={(e) => name.set(e.value)}
            />
            <Input
              testID="sprint-goal"
              class={settingsField}
              accessibilityLabel="目标"
              placeholder="目标"
              value={goal()}
              onChange={(e) => goal.set(e.value)}
            />
            <Text class={subtitle}>时间可选，使用 UTC，例如 2026-01-01T09:00</Text>
            <Input
              testID="sprint-date-start"
              class={settingsField}
              accessibilityLabel="开始时间"
              placeholder="开始时间"
              value={start()}
              onChange={(e) => start.set(e.value)}
            />
            <Input
              testID="sprint-date-end"
              class={settingsField}
              accessibilityLabel="结束时间"
              placeholder="结束时间"
              value={end()}
              onChange={(e) => end.set(e.value)}
            />
          </If>
          <If when={op() === "add"}>
            <SelectField
              id="sprint-work"
              label="工单"
              placeholder="选择已加载的工单"
              options={tickets()}
              searchable
              value={member()}
              onChange={member.set}
            />
          </If>
          <If when={op() === "remove"}>
            <Text class={subtitle}>{"将移出工单 · " + label(member())}</Text>
          </If>
          <If when={op() === "start"}>
            <Text class={subtitle}>启动后，同一项目不能同时启动其他 Sprint。</Text>
          </If>
          <If when={op() === "close"}>
            <Text class={subtitle}>结束后无法修改。请为每项未完成的工单选择去向。</Text>
            <Scroll class="shrink" style={{ maxHeight: Math.max(80, windowSize().height - 260) }}>
              <View class="gap-2">
                <Each of={unfinished()} key={(id) => id}>
                  {(id) => (
                    <View class="gap-1">
                      <Text class={title}>{label(id())}</Text>
                      <SelectField
                        id={"sprint-move-" + id()}
                        label={label(id())}
                        placeholder="选择去向"
                        options={[
                          { value: backlog, label: "待办池" },
                          ...targets().map((t) => ({
                            label: t.definition.name,
                            value: "sprint:" + t.id,
                            disabled: detail()?.current_members[id()]?.archived,
                          })),
                        ]}
                        value={choices()[id()] ?? ""}
                        onChange={(v) => choices.set({ ...choices(), [id()]: v })}
                      />
                    </View>
                  )}
                </Each>
              </View>
            </Scroll>
          </If>
        </Modal>
      </If>
    </View>
  )
}
