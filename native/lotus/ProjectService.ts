import { localize as l } from "./preferences"
import { sendRequest } from "./Transport"
import type {
  ProjectManifest,
  ProjectSummary,
  ProjectResourceSummary,
  PatchProjectRequest,
} from "../../src/services/project/types"
import type { BrowseFolderResponse, Workspace } from "../../src/services/workspace/types"
import { checkOwner } from "./settingsCatalog"
export type { ProjectManifest, ProjectSummary }
export const supervisorId = "bamboo-default-supervisor"
export type ProjectSession = {
  id: string
  title: string
  kind: string
  project_id?: string
  worker_origin?: string | null
  parent_session_id?: string | null
  created_at: string
  category?: string
  is_running: boolean
  workspace_path?: string
}
export interface ProjectSessions {
  sessions: ProjectSession[]
  total: number
  features?: string[]
}
type Tree = {
  path: string
  branch: string | null
  dirty: boolean | null
  occupied: boolean
  project_owned?: boolean
  openable?: boolean
  path_encoding?: string
  error?: string | null
  locked: boolean
  prunable: boolean
}
export type Inventory = {
  project_id: string
  default_root: string | null
  repositories: { path: string; error: string | null; worktrees: Tree[] }[]
}
export type ProjectEvent =
  | { type: "create"; name: string; path: string }
  | { type: "edit"; project: ProjectManifest; changes: PatchProjectRequest }
  | { type: "archive" | "unarchive"; project: ProjectManifest }
  | { type: "bind" | "unbind"; project: ProjectManifest; path: string; label?: string }
export function hostPath(path: unknown): path is string {
  return (
    typeof path === "string" &&
    !path.includes("\0") &&
    !/[\r\n]/.test(path) &&
    /^(?:\/|[A-Za-z]:[\\/]|\\\\[^\\]+\\[^\\]+)/.test(path)
  )
}
export const safeId = (id: unknown): id is string =>
  typeof id === "string" && !!id.trim() && !id.includes("\0") && !/[/\\]/.test(id) && id !== "." && id !== ".."
export function ensure(ok: unknown): asserts ok {
  if (!ok) throw Error("invalid")
}
function summary(p: ProjectSummary) {
  return (
    safeId(p?.id) &&
    typeof p.name === "string" &&
    !!p.name.trim() &&
    ["active", "archived"].includes(p.status) &&
    Number.isSafeInteger(p.revision) &&
    p.revision >= 0 &&
    (p.project_path == null || hostPath(p.project_path))
  )
}
function verify(p: ProjectManifest, id?: string) {
  ensure(summary(p) && (!id || p.id === id))
  const bindings = p.workspace_bindings === undefined ? [] : p.workspace_bindings
  ensure(Array.isArray(bindings) && bindings.every((w) => hostPath(w.path)))
  return { ...p, workspace_bindings: bindings }
}
export function projectError(e: unknown, write = false) {
  const code = e instanceof Error ? e.message : ""
  if (code === "planning-unsupported")
    return l(
      "当前 Bamboo 版本不支持工单排序和时间筛选，请重置筛选。",
      "This Bamboo version cannot sort work items or filter by date. Reset the filters.",
      "目前的 Bamboo 版本不支援工單排序和時間篩選，請重設篩選。",
      "この Bamboo では並べ替えと日付の絞り込みができません。フィルターをリセットしてください。",
      "Cette version de Bamboo ne permet pas le tri et le filtrage par date. Réinitialisez les filtres.",
      "Bamboo का यह संस्करण क्रम या तारीख़ के फ़िल्टर नहीं संभालता। फ़िल्टर रीसेट करें।",
    )
  if (code === "sprint-unlinked")
    return l(
      "当前工单范围尚未关联此项目。请先在项目经理会话中建立关联工单，再刷新。",
      "No work items are linked to this project. Link one in the project manager session and refresh.",
      "目前的工單範圍尚未連結此專案。請在專案經理對話中連結工單後重新整理。",
      "このプロジェクトに紐付く作業がありません。マネージャーのセッションで関連付けてから更新してください。",
      "Aucun ticket lié. Associez un ticket dans la conversation du responsable du projet, puis actualisez.",
      "इस प्रोजेक्ट से कोई कार्य नहीं जुड़ा है। प्रोजेक्ट मैनेजर के सत्र में कार्य जोड़कर रीफ़्रेश करें।",
    )
  if (code === "forbidden")
    return l(
      "仅 Bamboo 所有者可访问，请重新连接。",
      "Only the Bamboo owner has access. Reconnect to continue.",
      "僅 Bamboo 擁有者可存取，請重新連線。",
      "Bamboo の所有者のみアクセスできます。再接続してください。",
      "Accès réservé au propriétaire de Bamboo. Reconnectez-vous.",
      "सिर्फ़ Bamboo के मालिक को पहुँच है। फिर से कनेक्ट करें।",
    )
  if (code === "conflict")
    return l(
      "数据已变更或路径冲突，请刷新后核对。",
      "Data changed or paths conflict. Refresh to review.",
      "資料已變更或路徑衝突，請重新整理後確認。",
      "データの変更またはパスの競合があります。更新して確認してください。",
      "Données modifiées ou conflit de chemins. Actualisez pour vérifier.",
      "डेटा बदल गया है या पथ टकरा रहे हैं। रीफ़्रेश करके जाँचें।",
    )
  if (code === "unsupported")
    return l(
      "当前 Bamboo 版本不支持工单功能。",
      "This Bamboo version does not support work items.",
      "目前的 Bamboo 版本不支援工單功能。",
      "この Bamboo は作業項目に対応していません。",
      "Cette version de Bamboo ne prend pas en charge les tickets.",
      "Bamboo के इस संस्करण में कार्य समर्थित नहीं हैं।",
    )
  if (code === "handoff-blocked")
    return l(
      "交接目录未关联、已变更或仍在使用。请核对项目工作目录后刷新。",
      "The handoff folder is unlinked, has changed or is in use. Check the project folder and refresh.",
      "交接目錄未連結、已變更或仍在使用中。請確認專案目錄後重新整理。",
      "引き継ぎ先が未設定、変更済み、または使用中です。プロジェクトのフォルダーを確認して更新してください。",
      "Le dossier de transfert est dissocié, modifié ou occupé. Vérifiez le dossier du projet et actualisez.",
      "हस्तांतरण फ़ोल्डर जुड़ा नहीं है, बदल गया है या उपयोग में है। प्रोजेक्ट फ़ोल्डर जाँचकर रीफ़्रेश करें।",
    )
  if (code === "folder")
    return l(
      "无法访问该目录，请检查 Bamboo 所在主机的路径。",
      "Folder unavailable. Check the path on the Bamboo host.",
      "無法存取目錄，請確認 Bamboo 主機上的路徑。",
      "フォルダーにアクセスできません。Bamboo ホストのパスを確認してください。",
      "Dossier inaccessible. Vérifiez le chemin sur l’hôte Bamboo.",
      "फ़ोल्डर उपलब्ध नहीं है। Bamboo होस्ट पर पथ जाँचें।",
    )
  if (code === "rejected")
    return l(
      "Bamboo 拒绝了此操作，请核对输入和当前状态。",
      "Bamboo rejected this action. Check your input and the current state.",
      "Bamboo 拒絕此操作，請確認輸入和目前狀態。",
      "Bamboo が操作を拒否しました。入力内容と現在の状態を確認してください。",
      "Bamboo a refusé cette action. Vérifiez la saisie et l’état actuel.",
      "Bamboo ने कार्रवाई अस्वीकार की। इनपुट और वर्तमान स्थिति जाँचें।",
    )
  if (write)
    return l(
      "操作结果未确认，请先刷新核对。",
      "Result unconfirmed. Refresh to verify.",
      "操作結果未確認，請先重新整理。",
      "結果を確認できません。更新して確認してください。",
      "Résultat non confirmé. Actualisez pour vérifier.",
      "नतीजे की पुष्टि नहीं हुई। रीफ़्रेश करके देखें।",
    )
  return code === "invalid"
    ? l(
        "数据与当前项目或版本不一致，请刷新。",
        "The data does not match this project or revision. Refresh to verify.",
        "資料與目前專案或版本不符，請重新整理。",
        "プロジェクトまたはバージョンが一致しません。更新してください。",
        "Les données ne correspondent pas au projet ou à la version. Actualisez.",
        "डेटा इस प्रोजेक्ट या संस्करण से मेल नहीं खाता। रीफ़्रेश करें।",
      )
    : l(
        "读取失败，请检查 Bamboo 连接后重试。",
        "Could not load data. Check your Bamboo connection and try again.",
        "讀取失敗，請檢查 Bamboo 連線後再試。",
        "取得できません。Bamboo の接続を確認して再試行してください。",
        "Lecture impossible. Vérifiez la connexion à Bamboo et réessayez.",
        "डेटा लोड नहीं हुआ। Bamboo कनेक्शन जाँचकर फिर कोशिश करें।",
      )
}
export function projectClient(base: string, alive: () => boolean) {
  const valid = () => ensure(alive())
  let admitted = false
  let version = ""
  const owner = async () => {
    valid()
    let observed = ""
    admitted = await checkOwner(base, undefined, (value) => {
      observed = value
    })
    valid()
    version = admitted ? observed : ""
    if (!admitted) throw Error("forbidden")
  }
  async function call<T>(path: string, method = "GET", body?: unknown, revision?: number): Promise<T> {
    valid()
    if (!admitted) throw Error("forbidden")
    const response = await sendRequest(base + "/api/v1/" + path, {
      method,
      redirect: "error",
      credentials: "omit",
      signal: AbortSignal.timeout(20000),
      headers: {
        ...(body === undefined ? {} : { "Content-Type": "application/json" }),
        ...(revision === undefined ? {} : { "If-Match": '"' + revision + '"' }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    })
    valid()
    if ([401, 403].includes(response.status)) {
      admitted = false
      // Bamboo also uses 403 for a valid owner planning a Sprint before the
      // first verified project link. Never echo a server-provided diagnostic.
      if (response.status === 403 && path === "tickets/sprints/command") {
        const denial = await response.json().catch(() => null)
        valid()
        if (denial?.error?.message === "scope_denied: Project has no verified link in this scope")
          throw Error("sprint-unlinked")
      }
      throw Error("forbidden")
    }
    if (response.status === 404 && ["tickets/scope", "tickets/project-board"].includes(path)) throw Error("unsupported")
    if ([409, 412].includes(response.status)) throw Error("conflict")
    if (response.status === 423 && path === "tickets/codex-handoff") throw Error("handoff-blocked")
    if (response.status === 422 && path === "tickets/inspect") {
      const denial = await response.json().catch(() => null)
      valid()
      if (denial?.error?.message === "context_budget_exceeded" || denial?.message === "context_budget_exceeded")
        throw Error("context_budget_exceeded")
    }
    if ([400, 422].includes(response.status)) throw Error("rejected")
    if (!response.ok) throw Error("request")
    const result: T = await response.json()
    valid()
    return result
  }
  const projectPath = (id: string) => {
    ensure(safeId(id))
    return "projects/" + encodeURIComponent(id)
  }
  async function list() {
    await owner()
    const result = await call<{ projects: ProjectSummary[] }>("projects")
    ensure(
      Array.isArray(result.projects) &&
        result.projects.every(summary) &&
        new Set(result.projects.map((p) => p.id)).size === result.projects.length,
    )
    return result.projects
  }
  async function manifest(id: string) {
    return verify(await call<ProjectManifest>(projectPath(id)), id)
  }
  async function resources(id: string) {
    const result = await call<ProjectResourceSummary>(projectPath(id) + "/resources")
    ensure(
      result.project_id === id &&
        Array.isArray(result.resources) &&
        result.resources.every((r) => Number.isSafeInteger(r.item_count) && r.item_count >= 0),
    )
    return result
  }
  async function folder(path?: string) {
    const data = await call<BrowseFolderResponse>("workspace/browse-folder", "POST", { path, scope: "workspace" })
    ensure(
      hostPath(data.current_path) &&
        (!data.parent_path || hostPath(data.parent_path)) &&
        Array.isArray(data.folders) &&
        data.folders.every((f) => hostPath(f.path) && typeof f.name === "string"),
    )
    return data
  }
  async function validate(path: string) {
    ensure(hostPath(path))
    const data = await call<Workspace>("workspace/validate", "POST", { path, scope: "workspace" })
    if (data.is_valid !== true || !hostPath(data.path)) throw Error("folder")
    return data.path
  }
  async function mutate(action: ProjectEvent) {
    await owner()
    if (action.type === "create") {
      const project_path = await validate(action.path)
      const result = verify(await call<ProjectManifest>("projects", "POST", { name: action.name, project_path }))
      ensure(result.status === "active" && result.name === action.name && result.project_path === project_path)
      return result
    }
    const p = action.project,
      url = projectPath(p.id)
    verify(p)
    async function write(path: string, method: string, body: unknown) {
      const result = verify(await call<ProjectManifest>(url + path, method, body, p.revision), p.id)
      ensure(result.revision >= p.revision)
      return result
    }
    if (action.type === "archive" || action.type === "unarchive") {
      const result = await write("/" + action.type, "POST", {})
      ensure(result.status === (action.type === "archive" ? "archived" : "active"))
      return result
    }
    ensure(p.status === "active")
    if (action.type === "edit") {
      const changes = { ...action.changes }
      if (changes.project_path !== undefined) changes.project_path = await validate(changes.project_path)
      const result = await write("", "PATCH", changes)
      for (const key of Object.keys(changes) as (keyof PatchProjectRequest)[]) {
        ensure(key !== "import_sidebar" && (result[key] ?? null) === (changes[key] ?? null))
      }
      return result
    }
    if (action.type === "bind" || action.type === "unbind") {
      const adding = action.type === "bind",
        path = adding ? await validate(action.path) : action.path
      ensure(path !== p.project_path && p.workspace_bindings.some((w) => w.path === path) !== adding)
      const result = await write("/workspaces", adding ? "POST" : "DELETE", {
        path,
        label: adding ? action.label : undefined,
      })
      ensure(result.workspace_bindings.some((w) => w.path === path) === adding)
      return result
    }
    throw Error("invalid")
  }
  async function manager(id?: string) {
    await owner()
    if (!id) {
      const result = await call<{ session_id: string; incarnation_id: string }>("supervisor/default", "POST", {})
      ensure(result.session_id === supervisorId && safeId(result.incarnation_id))
      return result.session_id
    }
    const result = await call<{ project_id: string; session_id: string }>(projectPath(id) + "/manager", "POST", {})
    ensure(result.project_id === id && safeId(result.session_id) && result.session_id !== supervisorId)
    return result.session_id
  }
  async function sessions(id: string, offset = 0, category = "") {
    const query =
      category === "none" ? "&uncategorized=true" : category ? "&category=" + encodeURIComponent(category.slice(1)) : ""
    const result = await call<ProjectSessions>(
      "sessions?kind=root&project_id=" + encodeURIComponent(id) + "&limit=60&offset=" + offset + query,
    )
    ensure(
      Number.isSafeInteger(result.total) &&
        result.total >= 0 &&
        Array.isArray(result.sessions) &&
        result.sessions.every((s) => s.project_id === id && s.kind === "root" && safeId(s.id)) &&
        new Set(result.sessions.map((s) => s.id)).size === result.sessions.length,
    )
    return result
  }
  async function categories(id: string) {
    const result = await call<{ categories: { name: string; session_count: number }[] }>(
      projectPath(id) + "/session-categories",
    )
    ensure(
      Array.isArray(result.categories) &&
        result.categories.every(
          (c) => typeof c.name === "string" && c.name.trim() && Number.isSafeInteger(c.session_count),
        ),
    )
    return result.categories
  }
  async function session(id: string, project: string, createdAt?: string) {
    ensure(safeId(id))
    const { session } = await call<{ session: ProjectSession }>("sessions/" + encodeURIComponent(id))
    ensure(
      session.id === id &&
        session.kind === "root" &&
        session.project_id === project &&
        (!createdAt || createdAt === session.created_at),
    )
    return session
  }
  async function inventory(id: string) {
    const result = await call<Inventory>(projectPath(id) + "/worktrees")
    ensure(
      result.project_id === id &&
        Array.isArray(result.repositories) &&
        result.repositories.every((r) => Array.isArray(r.worktrees) && typeof r.path === "string"),
    )
    return result
  }
  async function createTree(p: ProjectManifest, repository: string, root: string, name: string, branch: string) {
    ensure(
      hostPath(repository) &&
        hostPath(root) &&
        /^[a-zA-Z0-9_-]{1,80}$/.test(name) &&
        branch &&
        branch !== "HEAD" &&
        !branch.startsWith("-") &&
        !branch.includes("\0") &&
        !/[\r\n]/.test(branch),
    )
    await owner()
    const current = await manifest(p.id)
    if (current.status !== "active" || current.revision !== p.revision) throw Error("conflict")
    // Git may have created the checkout even when the HTTP reply is lost. Never replay this POST.
    const result = await call<{ path: string }>(projectPath(p.id) + "/worktrees", "POST", {
      repository,
      root,
      name,
      branch,
    })
    ensure(hostPath(result.path))
    return result.path
  }
  async function approvals() {
    const data = await call<{
      approvals: {
        session_id: string
        created_at: string
        title: string
        pending: { has_pending_question: boolean; interaction_kind: string }
      }[]
    }>("supervisor/default/approvals")
    ensure(
      Array.isArray(data.approvals) &&
        data.approvals.length <= 8 &&
        data.approvals.every(
          (row) =>
            safeId(row.session_id) &&
            Number.isFinite(Date.parse(row.created_at)) &&
            typeof row.title === "string" &&
            row.pending.has_pending_question === true &&
            row.pending.interaction_kind === "permission",
        ),
    )
    return data.approvals.map(({ session_id, created_at, title }) => ({ session_id, created_at, title }))
  }
  async function pending(id: string, birth: string) {
    ensure(safeId(id) && Number.isFinite(Date.parse(birth)))
    const { session } = await call<{ session: ProjectSession }>("sessions/" + encodeURIComponent(id))
    ensure(session.id === id && session.created_at === birth && session.kind === "root")
    return id
  }
  return {
    owner,
    version: () => version,
    call,
    approvals,
    pending,
    list,
    manifest,
    resources,
    folder,
    validate,
    mutate,
    manager,
    sessions,
    categories,
    session,
    inventory,
    createTree,
  }
}
export type ProjectClient = ReturnType<typeof projectClient>
