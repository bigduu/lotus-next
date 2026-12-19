import { View, Text, cleanup, signal, untracked, computed } from "nsh"
import type { ProjectScopeResponse, ProjectOption, ProjectScopeReceipt } from "../../src/services/supervisorScope/types"
import { ensure, safeId, supervisorId } from "./ProjectService"
import { inspectorError, type InspectorClient } from "./InspectorService"
import { Button, Modal } from "./ui"
import { SelectField } from "./SelectField"
import { IconButton } from "./Icons"

type Scope = ProjectScopeResponse
type Link = {
  session_id: string
  kind?: "child" | "root"
  target_created_at: string
  target_project_id: string | null
  enabled: boolean
  authorized: boolean
}
interface Directory {
  scope: Scope["scope"]
  sessions: Link[]
  next_after?: string | null
  capabilities: { managed_sessions_http_v1: boolean; supervisor_current_user_scope_v1?: boolean }
  management_access?: { kind: string; requires_session_attachment: boolean }
}
const path = "supervisor/default/scope"
const revision = (v: number) => Number.isSafeInteger(v) && v >= 0
const projectId = (v: string) => /^[A-Za-z0-9_-]{1,64}$/.test(v)
const same = (a: readonly string[], b: readonly string[]) =>
  a.length === b.length && [...a].sort().every((s, i) => s === [...b].sort()[i])
const ownerWrite = (s: Scope) =>
  s.management_access === undefined &&
  s.capabilities.supervisor_current_user_scope_v1 === undefined &&
  s.capabilities.project_scope_http_write_v1 === true &&
  s.owner_authorization.available === true &&
  s.owner_authorization.kind === "existing_access" &&
  s.owner_authorization.code === null
async function scope(api: InspectorClient) {
  const s = await api.call<Scope>(path)
  const ref = s.scope.supervisor,
    auth = s.owner_authorization,
    ids = s.scope.allowed_projects
  ensure(
    ref.session_id === supervisorId &&
      /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(ref.incarnation_id) &&
      revision(s.scope.state_revision),
  )
  ensure(Array.isArray(ids) && ids.length <= 64 && ids.every(projectId) && new Set(ids).size === ids.length)
  ensure(
    s.capabilities.project_scope_v1 === true &&
      typeof s.capabilities.supervised_root_create_v1 === "boolean" &&
      auth.required === true &&
      auth.http_registration === false &&
      typeof auth.available === "boolean",
  )
  if (s.code === "current_user_scope_ready") {
    const management = s.management_access
    ensure(
      s.capabilities.supervisor_current_user_scope_v1 === true &&
        management?.kind === "current_user" &&
        management.default_all_projects === true &&
        management.default_all_sessions === true &&
        management.requires_project_authorization === false &&
        management.requires_session_attachment === false &&
        revision(management.orchestration_revision),
    )
  } else
    ensure(
      s.code === (ids.length ? "project_scope_configured" : "project_scope_uninitialized") &&
        s.management_access === undefined &&
        s.capabilities.supervisor_current_user_scope_v1 === undefined,
    )
  return s
}
export function InspectorSupervisor(props: { api: InspectorClient }) {
  const api = props.api,
    details = signal<Scope | null>(null),
    projects = signal<ProjectOption[]>([]),
    links = signal<Link[]>([]),
    next = signal("")
  const busy = signal(false),
    error = signal(""),
    notice = signal(""),
    candidate = signal(""),
    review = signal<string[] | null>(null)
  let live = true
  cleanup(() => {
    live = false
  })
  const muted = "text-xs text-muted-foreground"
  const allowed = () => details()?.scope.allowed_projects ?? []
  const writable = () => !!details() && ownerWrite(details()!) && !busy() && !error()
  const options = computed(() =>
    projects()
      .filter((p) => p.status === "active" && !allowed().includes(p.id))
      .map((p) => ({ value: p.id, label: p.name })),
  )
  const name = (id: string) => projects().find((p) => p.id === id)?.name ?? id
  async function directory(observed: Scope, after = "") {
    const page = await api.call<Directory>(
      "supervisor/default/sessions" + (after ? "?limit=20&after=" + encodeURIComponent(after) : ""),
    )
    ensure(
      page.scope.supervisor.session_id === supervisorId &&
        page.scope.supervisor.incarnation_id === observed.scope.supervisor.incarnation_id &&
        page.scope.state_revision === observed.scope.state_revision &&
        same(page.scope.allowed_projects, observed.scope.allowed_projects) &&
        page.capabilities.managed_sessions_http_v1 === true,
    )
    const all = !!observed.management_access
    if (all)
      ensure(
        page.management_access?.kind === "current_user" &&
          page.management_access.requires_session_attachment === false &&
          page.capabilities.supervisor_current_user_scope_v1 === true,
      )
    else ensure(!page.management_access && !page.capabilities.supervisor_current_user_scope_v1 && !page.next_after)
    ensure(
      Array.isArray(page.sessions) &&
        page.sessions.length <= (all ? 20 : 256) &&
        page.sessions.every(
          (l) =>
            safeId(l.session_id) &&
            typeof l.authorized === "boolean" &&
            typeof l.enabled === "boolean" &&
            Number.isFinite(Date.parse(l.target_created_at)) &&
            (l.target_project_id === null || projectId(l.target_project_id)),
        ),
    )
    ensure(!page.next_after || (safeId(page.next_after) && page.next_after !== after))
    const rows = [...(after ? links() : []), ...page.sessions]
    ensure(new Set(rows.map((l) => l.session_id)).size === rows.length)
    if (live) {
      links.set(rows)
      next.set(page.next_after || "")
    }
  }
  async function load(after = "") {
    if (!live || busy()) return
    busy.set(true)
    error.set("")
    notice.set("")
    try {
      if (after && details()) {
        await directory(details()!, after)
        return
      }
      details.set(null)
      projects.set([])
      links.set([])
      candidate.set("")
      next.set("")
      const observed = await scope(api)
      const catalog = await api.call<{ projects: ProjectOption[] }>("projects")
      ensure(
        Array.isArray(catalog.projects) &&
          catalog.projects.every((p) => projectId(p.id) && !!p.name && ["active", "archived"].includes(p.status)) &&
          new Set(catalog.projects.map((p) => p.id)).size === catalog.projects.length,
      )
      if (live) {
        details.set(observed)
        projects.set(catalog.projects)
        await directory(observed)
      }
    } catch (e) {
      if (live) error.set(inspectorError(e))
    } finally {
      if (live) busy.set(false)
    }
  }
  untracked(() => void load())
  async function save() {
    const observed = details(),
      ids = review()
    if (!writable() || !observed || !ids || ids.length > 64 || same(ids, allowed())) return
    const original = observed.scope
    busy.set(true)
    error.set("")
    notice.set("")
    try {
      await api.verify(false)
      const current = await scope(api)
      if (!live) return
      if (
        !ownerWrite(current) ||
        current.scope.state_revision !== original.state_revision ||
        current.scope.supervisor.incarnation_id !== original.supervisor.incarnation_id ||
        !same(current.scope.allowed_projects, original.allowed_projects)
      )
        throw Error("conflict")
      const { receipt } = await api.call<{ receipt: ProjectScopeReceipt }>(path, "PUT", {
        incarnation_id: original.supervisor.incarnation_id,
        expected_state_revision: original.state_revision,
        allowed_projects: ids,
      })
      ensure(
        receipt.supervisor.session_id === supervisorId &&
          receipt.supervisor.incarnation_id === original.supervisor.incarnation_id &&
          receipt.changed === true &&
          revision(receipt.state_revision) &&
          receipt.state_revision > original.state_revision,
      )
      const fresh = await scope(api)
      ensure(
        !fresh.management_access &&
          fresh.scope.supervisor.incarnation_id === original.supervisor.incarnation_id &&
          fresh.scope.state_revision === receipt.state_revision &&
          same(ids, fresh.scope.allowed_projects),
      )
      if (live) {
        details.set(fresh)
        candidate.set("")
        links.set([])
        next.set("")
        await directory(fresh)
        notice.set("已核对项目范围。")
      }
    } catch (e) {
      if (live) error.set(inspectorError(e, true))
    } finally {
      if (live) {
        busy.set(false)
        review.set(null)
      }
    }
  }
  return (
    <View class="gap-2">
      <View class="flex-row items-center gap-2">
        <Text class="min-w-0 flex-1 text-sm font-medium text-foreground">项目范围</Text>
        <IconButton
          id="scope-refresh"
          icon="refresh"
          label="刷新管理范围"
          disabled={busy()}
          onPress={() => void load()}
        />
      </View>
      <If when={!!error()}>
        <Text testID="scope-error" class="text-xs text-destructive">
          {error()}
        </Text>
      </If>
      <If when={!!notice()}>
        <Text class={muted}>{notice()}</Text>
      </If>
      <If when={!!details()}>
        <If
          when={!!details()?.management_access}
          else={
            <View class="gap-2">
              <If when={!allowed().length}>
                <Text class={muted}>尚未授权项目。</Text>
              </If>
              <Each of={allowed()} key={(p) => p}>
                {(p) => (
                  <View class="flex-row items-center gap-2">
                    <Text class="min-w-0 flex-1 text-sm text-foreground">{name(p())}</Text>
                    <If when={writable()}>
                      <Button
                        id={"scope-drop-" + p()}
                        label="移除"
                        compact
                        onPress={() => review.set(allowed().filter((v) => v !== p()))}
                      />
                    </If>
                  </View>
                )}
              </Each>
              <If when={writable() && options().length > 0 && allowed().length < 64}>
                <SelectField
                  id="scope-project"
                  compact
                  label="添加项目"
                  placeholder="选择可管理的项目"
                  searchable
                  options={options()}
                  value={candidate()}
                  onChange={candidate.set}
                />
                <Button
                  id="scope-add"
                  compact
                  label="添加项目"
                  disabled={!candidate()}
                  onPress={() => review.set([...allowed(), candidate()])}
                />
              </If>
            </View>
          }
        >
          <Text class={muted}>当前用户的全部项目和会话均在管理范围内。</Text>
        </If>
        <Text class="text-sm font-medium text-foreground">托管会话</Text>
        <If when={!links().length && !busy() && !error()}>
          <Text class={muted}>暂无托管会话。</Text>
        </If>
        <Each of={links()} key={(l) => l.session_id}>
          {(l) => (
            <View class="gap-1 border-t border-border pt-2">
              <Text class="text-sm text-foreground">{l().session_id}</Text>
              <Text class={muted}>
                {[
                  l().kind === "child" ? "子会话" : "主会话",
                  l().target_project_id ? name(l().target_project_id!) : "无项目",
                  l().authorized ? "已授权" : "未授权",
                ].join(" · ")}
              </Text>
            </View>
          )}
        </Each>
        <If when={!!next()}>
          <Button id="scope-more" compact label="加载更多" disabled={busy()} onPress={() => void load(next())} />
        </If>
      </If>
      <If when={!!review()}>
        <Modal
          title="确认 Supervisor 项目范围"
          compact
          description="保存后 Supervisor 可管理下列项目。未列入的项目将从原授权范围移除。"
          detail={
            review()
              ?.map((id) => name(id) + " · " + id)
              .join("\n") || "不再授权任何项目"
          }
          danger={(review()?.length ?? 0) < allowed().length}
          cancel={() => {
            if (!busy()) review.set(null)
          }}
          action="确认变更"
          disabled={busy()}
          confirm={() => void save()}
        />
      </If>
    </View>
  )
}
