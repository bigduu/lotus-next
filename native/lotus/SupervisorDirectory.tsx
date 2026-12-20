import { Button, Card, Modal, TextField, typography } from "../lotus-kit"
import { cleanup, signal, Text, View } from "nsh"
import type { ProjectSummary } from "./ProjectService"
import type { SessionItem } from "./BambooChat"
import { supervisorDirectory, type Directory, type Review } from "./SupervisorAccess"
import {
  canWriteManagedSessions,
  managedSessionId,
  type ManagedSessionLink,
} from "../../src/services/supervisorScope/managedSessionProtocol"
import { canWriteProjectScope, sameSupervisor } from "../../src/services/supervisorScope/projectScopeProtocol"

export function SupervisorDirectory(p: {
  base: string
  projects: ProjectSummary[]
  sessions: SessionItem[]
  locked: boolean
  lock(v: boolean): void
}) {
  const controller = new AbortController()
  const api = supervisorDirectory(p.base, controller.signal)
  const snapshot = signal<Directory | undefined>(undefined)
  const review = signal<Review | null>(null)
  const message = signal("")
  const query = signal("")
  const appliedQuery = signal("")
  const showing = signal<{ id: string; rows: { role: string; body: string }[] } | undefined>(undefined)
  const expanded = signal(false)
  const title = (id: string, created?: string, projectId?: string | null) => {
    const target = rows().find((row) => row.session_id === id)?.current_user_target
    const label = p.sessions.find(
      (s) =>
        s.id === id &&
        created &&
        s.created_at === created &&
        (s.project_id ?? null) === projectId &&
        (!target ||
          (s.kind === target.kind &&
            s.root_session_id === target.root_session_id &&
            (s.parent_session_id ?? null) === target.parent_session_id)),
    )
    return label?.title || id
  }
  const project = (id: string) => p.projects.find((s) => s.id === id)?.name || id
  const links = () => snapshot()?.links
  const legacy = () => !!snapshot() && !links()?.management_access
  const selected = (id: string) => !!links()?.scope.allowed_projects.includes(id)
  const rows = () => links()?.sessions ?? []
  let inflight = false
  cleanup(() => {
    controller.abort()
    if (inflight) p.lock(false)
  })
  async function run(fn: () => Promise<void>, writing = false) {
    if (p.locked || inflight) return
    message.set("")
    showing.set(undefined)
    inflight = true
    p.lock(true)
    try {
      await fn()
    } catch {
      if (controller.signal.aborted) return
      snapshot.set(undefined)
      message.set(
        writing ? "尚未核实更改，请刷新并核对管理范围。" : "无法核对管理范围。请先打开 Supervisor，确认权限后重试。",
      )
    } finally {
      inflight = false
      if (!controller.signal.aborted) p.lock(false)
    }
  }
  const load = (after?: string) =>
    run(async () => {
      expanded.set(true)
      const previous = links()
      const filter = query().trim()
      if (after && filter !== appliedQuery()) return
      const page = await api.load(after, filter)
      if (after) {
        if (
          !previous ||
          !previous.management_access ||
          !page.links.management_access ||
          !sameSupervisor(previous.scope.supervisor, page.links.scope.supervisor) ||
          previous.scope.state_revision !== page.links.scope.state_revision ||
          page.links.sessions.some((next) => previous.sessions.some((row) => row.session_id === next.session_id))
        )
          throw Error()
        page.links = { ...page.links, sessions: [...previous.sessions, ...page.links.sessions] }
      }
      appliedQuery.set(filter)
      snapshot.set(page)
    })
  const change = () => {
    const seen = snapshot(),
      intent = review()
    review.set(null)
    if (!seen || !intent) return
    void run(async () => {
      snapshot.set(await api.change(seen, intent))
      message.set("管理范围已更新并核对")
    }, true)
  }
  const preview = (row: ManagedSessionLink) =>
    run(async () => {
      const current = snapshot()
      if (!current) return
      const messages = await api.preview(current, row)
      if (!controller.signal.aborted) showing.set({ id: row.session_id, rows: messages })
    })
  const describe = () => {
    const intent = review()
    if (!intent) return ""
    if (intent.type === "projects")
      return (
        "更新后，Supervisor 的项目范围将包括\n" +
        (intent.projects.map((id) => project(id) + " · " + id).join("\n") || "无项目") +
        "\n\n移出范围可能会使已经关联的会话失去授权。"
      )
    return (
      (intent.enable ? "允许 Supervisor 管理此会话" : "解除 Supervisor 与此会话的关联") +
      "\n" +
      (intent.target
        ? title(intent.id, intent.target.created, intent.target.project)
        : title(
            intent.id,
            rows().find((s) => s.session_id === intent.id)?.target_created_at,
            rows().find((s) => s.session_id === intent.id)?.target_project_id,
          )) +
      "\n" +
      intent.id +
      (intent.target ? "\n" + project(intent.target.project) : "")
    )
  }
  const attachable = () =>
    p.sessions.filter(
      (session) =>
        managedSessionId(session.id) &&
        session.created_at &&
        Number.isFinite(Date.parse(session.created_at)) &&
        session.project_id &&
        selected(session.project_id) &&
        !rows().some((link) => link.session_id === session.id && (link.authorized || !!link.authorization_error)),
    )
  const options = () => [
    ...new Set([
      ...p.projects.filter((item) => item.status === "active").map((s) => s.id),
      ...(links()?.scope.allowed_projects ?? []),
    ]),
  ]
  return (
    <Card variant="panel">
      <View class="flex-row items-center gap-2">
        <Text class="min-w-0 flex-1 text-sm font-semibold text-foreground">管理范围</Text>
        <Button
          id="scope-load"
          compact
          disabled={p.locked}
          label={expanded() ? "刷新" : "查看项目与会话"}
          onPress={() => void load()}
        />
      </View>
      <If when={!!message()}>
        <Text class={typography.muted}>{message()}</Text>
      </If>
      <If when={!!snapshot()}>
        <If when={!!links()?.management_access}>
          <Text class={typography.muted}>当前用户的项目和会话自动纳入管理范围。文件权限和工单权限独立生效。</Text>
          <View class="flex-row items-center gap-2">
            <TextField
              variant="inline"
              testID="scope-query"
              value={query()}
              placeholder="搜索会话"
              disabled={p.locked}
              onChange={(e) => query.set(e.value)}
            />
            <Button id="scope-search" compact label="搜索" disabled={p.locked} onPress={() => void load()} />
          </View>
        </If>
        <If when={legacy()}>
          <Text class={typography.subtitle}>可管理的项目</Text>
          <Each of={options()} key={(id) => id}>
            {(id) => (
              <View class="flex-row items-center gap-2">
                <Text class="min-w-0 flex-1 text-sm text-foreground">{project(id())}</Text>
                <Button
                  compact
                  id={"scope-project-" + id()}
                  label={selected(id()) ? "移出范围" : "加入范围"}
                  disabled={p.locked || !canWriteProjectScope(snapshot()?.projects ?? null)}
                  onPress={() => {
                    const list = links()?.scope.allowed_projects ?? []
                    review.set({
                      type: "projects",
                      projects: selected(id()) ? list.filter((v) => v !== id()) : [...list, id()],
                    })
                  }}
                />
              </View>
            )}
          </Each>
        </If>
        <Text class={typography.subtitle}>管理的会话</Text>
        <If when={!rows().length}>
          <Text class={typography.muted}>暂时没有会话</Text>
        </If>
        <Each of={rows()} key={(s) => s.session_id}>
          {(s) => (
            <View class="gap-2">
              <View class="flex-row items-center gap-2">
                <View class="flex-1 gap-1">
                  <Text class={typography.body}>{title(s().session_id, s().target_created_at, s().target_project_id)}</Text>
                  <Text class={typography.muted}>
                    {(s().target_project_id ? project(s().target_project_id!) + " · " : "") +
                      (s().authorized ? "已授权" : s().enabled ? "待重新确认" : "已解除")}
                  </Text>
                </View>
                <If when={!!links()?.management_access && !!links()?.capabilities.current_user_bound_history_v1}>
                  <Button
                    compact
                    id={"scope-view-" + s().session_id}
                    label="最近记录"
                    disabled={p.locked}
                    onPress={() => void preview(s())}
                  />
                </If>
                <If when={legacy() && s().enabled}>
                  <Button
                    compact
                    id={"scope-detach-" + s().session_id}
                    label="解除关联"
                    disabled={p.locked || !canWriteManagedSessions(links() ?? null)}
                    onPress={() => review.set({ type: "session", id: s().session_id, enable: false })}
                  />
                </If>
              </View>
              <If when={showing()?.id === s().session_id}>
                <View class="gap-2 rounded-lg bg-muted p-3">
                  <Text class={typography.muted}>最近 12 条文字消息 · 只读</Text>
                  <If when={!showing()?.rows.length}>
                    <Text class={typography.muted}>暂无文字消息</Text>
                  </If>
                  <Each of={showing()?.rows ?? []}>
                    {(r) => <Text class={typography.body}>{(r().role === "user" ? "你 · " : "助手 · ") + r().body}</Text>}
                  </Each>
                  <Button compact id="scope-close-history" label="收起记录" onPress={() => showing.set(undefined)} />
                </View>
              </If>
            </View>
          )}
        </Each>
        <If when={!!links()?.next_after}>
          <Button
            compact
            id="scope-more"
            label="加载更多"
            disabled={p.locked || appliedQuery() !== query().trim()}
            onPress={() => void load(links()?.next_after ?? undefined)}
          />
        </If>
        <If when={legacy() && canWriteManagedSessions(links() ?? null) && !!attachable().length}>
          <Text class={typography.subtitle}>最近会话中可关联的项目会话</Text>
          <Each of={attachable()} key={(s) => s.id}>
            {(s) => (
              <Button
                compact
                id={"scope-attach-" + s().id}
                label={"关联 · " + (s().title || s().id)}
                disabled={p.locked}
                onPress={() =>
                  review.set({
                    type: "session",
                    id: s().id,
                    enable: true,
                    target: { id: s().id, created: s().created_at!, project: s().project_id! },
                  })
                }
              />
            )}
          </Each>
        </If>
      </If>
      <If when={!!review()}>
        <Modal
          title="更改管理范围"
          description={describe()}
          action="确认更改"
          disabled={p.locked}
          cancel={() => review.set(null)}
          confirm={change}
        />
      </If>
    </Card>
  )
}
