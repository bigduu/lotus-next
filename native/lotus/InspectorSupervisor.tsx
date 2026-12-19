import { Button, IconButton, Modal, SelectField } from "../lotus-kit"
import { View, Text, cleanup, signal, untracked, computed } from "nsh"
import type { ProjectScopeResponse, ProjectOption, ProjectScopeReceipt } from "../../src/services/supervisorScope/types"
import { ensure, safeId, supervisorId } from "./ProjectService"
import { panelMessage } from "./WorkbenchLabels"
import { localize as translate, text } from "./preferences"
import { inspectorError, type InspectorClient } from "./InspectorService"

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
    error = panelMessage(),
    notice = panelMessage(),
    candidate = signal(""),
    review = signal<string[] | null>(null)
  let live = true
  cleanup(() => {
    live = false
  })
  const muted = "text-xs text-muted-foreground"
  const addProject = () =>
    translate("添加项目", "Add project", "新增專案", "プロジェクトを追加", "Ajouter un projet", "प्रोजेक्ट जोड़ें")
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
      if (live) error.set(() => inspectorError(e))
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
        notice.set(() =>
          translate(
            "已核对项目范围。",
            "Project scope verified.",
            "已核對專案範圍。",
            "プロジェクトの範囲を確認しました。",
            "Périmètre des projets vérifié.",
            "प्रोजेक्ट के दायरे की पुष्टि हुई।",
          ),
        )
      }
    } catch (e) {
      if (live) error.set(() => inspectorError(e, true))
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
        <Text class="min-w-0 flex-1 text-sm font-medium text-foreground">
          {translate(
            "项目范围",
            "Project scope",
            "專案範圍",
            "プロジェクトの範囲",
            "Périmètre des projets",
            "प्रोजेक्ट का दायरा",
          )}
        </Text>
        <IconButton
          id="scope-refresh"
          icon="refresh"
          label={translate(
            "刷新管理范围",
            "Refresh management scope",
            "重新整理管理範圍",
            "管理範囲を更新",
            "Actualiser le périmètre de gestion",
            "प्रबंधन का दायरा रीफ़्रेश करें",
          )}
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
                <Text class={muted}>
                  {translate(
                    "尚未授权项目。",
                    "No projects authorized yet.",
                    "尚未授權任何專案。",
                    "許可したプロジェクトはありません。",
                    "Aucun projet autorisé.",
                    "अभी किसी प्रोजेक्ट को अनुमति नहीं दी गई है।",
                  )}
                </Text>
              </If>
              <Each of={allowed()} key={(p) => p}>
                {(p) => (
                  <View class="flex-row items-center gap-2">
                    <Text class="min-w-0 flex-1 text-sm text-foreground">{name(p())}</Text>
                    <If when={writable()}>
                      <Button
                        id={"scope-drop-" + p()}
                        label={translate("移除", "Remove", "移除", "除外", "Retirer", "हटाएँ")}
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
                  label={addProject()}
                  placeholder={translate(
                    "选择可管理的项目",
                    "Choose a project to manage",
                    "選擇可管理的專案",
                    "管理するプロジェクトを選択",
                    "Choisir un projet à gérer",
                    "प्रबंधन के लिए प्रोजेक्ट चुनें",
                  )}
                  searchable
                  options={options()}
                  value={candidate()}
                  onChange={candidate.set}
                />
                <Button
                  id="scope-add"
                  compact
                  label={addProject()}
                  disabled={!candidate()}
                  onPress={() => review.set([...allowed(), candidate()])}
                />
              </If>
            </View>
          }
        >
          <Text class={muted}>
            {translate(
              "当前用户的全部项目和会话均在管理范围内。",
              "All projects and sessions of the current user are in scope.",
              "目前使用者的所有專案和會話均在管理範圍內。",
              "現在のユーザーのすべてのプロジェクトとセッションが管理対象です。",
              "Tous les projets et sessions de l’utilisateur actuel sont inclus.",
              "मौजूदा उपयोगकर्ता के सभी प्रोजेक्ट और सत्र प्रबंधन के दायरे में हैं।",
            )}
          </Text>
        </If>
        <Text class="text-sm font-medium text-foreground">
          {translate(
            "托管会话",
            "Managed sessions",
            "受管理的會話",
            "管理対象のセッション",
            "Sessions gérées",
            "प्रबंधित सत्र",
          )}
        </Text>
        <If when={!links().length && !busy() && !error()}>
          <Text class={muted}>
            {translate(
              "暂无托管会话。",
              "No managed sessions yet.",
              "尚無受管理的會話。",
              "管理対象のセッションはありません。",
              "Aucune session gérée pour le moment.",
              "अभी कोई प्रबंधित सत्र नहीं है।",
            )}
          </Text>
        </If>
        <Each of={links()} key={(l) => l.session_id}>
          {(l) => (
            <View class="gap-1 border-t border-border pt-2">
              <Text class="text-sm text-foreground">{l().session_id}</Text>
              <Text class={muted}>
                {[
                  l().kind === "child"
                    ? translate("子会话", "Child session", "子會話", "子セッション", "Session enfant", "उप-सत्र")
                    : text("org_root"),
                  l().target_project_id
                    ? name(l().target_project_id!)
                    : translate("无项目", "No project", "無專案", "プロジェクトなし", "Aucun projet", "कोई प्रोजेक्ट नहीं"),
                  l().authorized
                    ? translate("已授权", "Authorized", "已授權", "許可済み", "Autorisée", "अनुमति दी गई")
                    : translate("未授权", "Not authorized", "未授權", "未許可", "Non autorisée", "अनुमति नहीं मिली"),
                ].join(" · ")}
              </Text>
            </View>
          )}
        </Each>
        <If when={!!next()}>
          <Button
            id="scope-more"
            compact
            label={translate("加载更多", "Load more", "載入更多", "さらに読み込む", "Charger la suite", "और लोड करें")}
            disabled={busy()}
            onPress={() => void load(next())}
          />
        </If>
      </If>
      <If when={!!review()}>
        <Modal
          title={translate(
            "确认 Supervisor 项目范围",
            "Confirm Supervisor project scope",
            "確認 Supervisor 專案範圍",
            "Supervisor のプロジェクト範囲を確認",
            "Confirmer le périmètre du Supervisor",
            "Supervisor के प्रोजेक्ट दायरे की पुष्टि करें",
          )}
          compact
          description={translate(
            "保存后 Supervisor 可管理下列项目。未列入的项目将从原授权范围移除。",
            "After saving, Supervisor can manage the projects below. Supervisor will lose access to any previously authorized projects that are not listed.",
            "儲存後 Supervisor 可管理下列專案。未列入的專案將從原授權範圍移除。",
            "保存すると、Supervisor は次のプロジェクトを管理できます。一覧にないプロジェクトへの管理権限は取り消されます。",
            "Après enregistrement, le Supervisor pourra gérer les projets ci-dessous. Son accès aux projets absents de cette liste sera révoqué.",
            "सहेजने के बाद Supervisor नीचे दिए गए प्रोजेक्ट प्रबंधित कर सकेगा। सूची से बाहर के प्रोजेक्ट की पिछली अनुमति हटा दी जाएगी।",
          )}
          detail={
            review()
              ?.map((id) => name(id) + " · " + id)
              .join("\n") ||
            translate(
              "不再授权任何项目",
              "Revoke access to all projects",
              "不再授權任何專案",
              "すべてのプロジェクトへの権限を取り消す",
              "Révoquer l’accès à tous les projets",
              "सभी प्रोजेक्ट की अनुमति हटाएँ",
            )
          }
          danger={(review()?.length ?? 0) < allowed().length}
          cancel={() => {
            if (!busy()) review.set(null)
          }}
          action={translate(
            "确认变更",
            "Confirm changes",
            "確認變更",
            "変更を確定",
            "Confirmer les modifications",
            "बदलावों की पुष्टि करें",
          )}
          disabled={busy()}
          confirm={() => void save()}
        />
      </If>
    </View>
  )
}
