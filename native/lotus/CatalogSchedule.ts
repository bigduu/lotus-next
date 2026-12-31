import { request } from "./BambooSession"
import { hostPath, safeId } from "./ProjectService"
import { workflowCatalogClient, type WorkflowCatalogEntry } from "../../src/services/workflow/catalogProtocol"
import { object, ensure, unconfirmed, conflict, SettingError } from "./ProviderAPI"
import { get, original, pathId, loadCatalog, loadRuns, type ScheduleRun, type Entry } from "./CatalogService"
import {
  fresh,
  numberIn,
  bool,
  post,
  required,
  str,
  type Action,
  type Field,
  type Values,
  type Context,
} from "./CatalogActions"
import { ORDINARY_EFFORTS, effortLabels } from "./modelEffort"
import { uiZhCn as zh } from "../../src/shared/i18n/resources/ui-zh-CN"
import { localize as l, text as t } from "./preferences"

const choices = (values: Record<string, string>) => Object.entries(values).map(([value, label]) => ({ value, label }))
const frequencies = choices({
  interval: "固定间隔",
  daily: "每天",
  weekly: "每周",
  monthly: "每月",
  once: "单次",
  cron: "Cron",
})
const weekday = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"]
const units: Record<string, number> = { seconds: 1, minutes: 60, hours: 3600 }
function instant(value: string) {
  const raw = value.trim()
  const match = /^(\d{4})-(\d\d)-(\d\d)T(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d{1,9})?)?(?:Z|[+-]\d\d:\d\d)$/i.exec(
    raw,
  )
  ensure(
    match &&
      Number.isFinite(Date.parse(raw)) &&
      Number(match[3]) <= new Date(Date.UTC(+match[1], +match[2], 0)).getUTCDate(),
    "请填写有效且带时区的时间，例如 2027-01-01T12:00:00+08:00。",
  )
  // Preserve the nanoseconds of a previously saved interval anchor.
  return /\.\d{4,}/.test(raw) ? raw : new Date(raw).toISOString()
}
function interval(v: Values) {
  const raw = v.seconds.trim()
  const result = Math.round(Number(raw) * units[v.unit])
  ensure(/^\d+(?:\.\d+)?$/.test(raw) && Number.isSafeInteger(result) && result > 0, "请填写不少于一秒的有效间隔。")
  return result
}
const pad = (n: unknown) => String(n ?? 0).padStart(2, "0")
function timing(v: Values) {
  const type = v.type
  const start_at = v.start.trim() ? instant(v.start) : undefined
  const end_at = v.end.trim() ? instant(v.end) : undefined
  ensure(!start_at || !end_at || Date.parse(start_at) < Date.parse(end_at), "结束时间必须晚于开始时间。")
  const options = { timezone: v.zone.trim() || undefined, start_at, end_at }
  if (type === "interval")
    return {
      ...options,
      trigger: {
        type,
        every_seconds: interval(v),
        anchor_at: v.anchor.trim() ? instant(v.anchor) : undefined,
      },
    }
  if (type === "once") {
    const at = instant(v.once)
    ensure(Date.parse(at) > Date.now(), "单次执行时间必须在未来。")
    ensure(
      (!start_at || Date.parse(start_at) <= Date.parse(at)) && (!end_at || Date.parse(at) <= Date.parse(end_at)),
      "单次执行时间需位于生效时段内。",
    )
    return { ...options, trigger: { type, at } }
  }
  if (type === "cron") return { ...options, trigger: { type, expr: required(v.expr, "Cron 表达式") } }
  const match = /^(\d{1,2}):(\d{2})(?::(\d{2}))?$/.exec(v.time.trim())
  ensure(match, "时间格式应为 HH:mm 或 HH:mm:ss。")
  const time = {
    hour: numberIn(match[1], 0, 23, "小时"),
    minute: numberIn(match[2], 0, 59, "分钟"),
    second: numberIn(match[3] ?? "0", 0, 59, "秒"),
  }
  if (type === "daily") return { ...options, trigger: { type, ...time } }
  const days = [
    ...new Set(
      required(v.days, "日期")
        .split(/[，,\s]+/)
        .map((d) => numberIn(d, 1, type === "weekly" ? 7 : 31, "日期")),
    ),
  ]
  return {
    ...options,
    trigger: { type, ...time, ...(type === "weekly" ? { weekdays: days.map((day) => weekday[day - 1]) } : { days }) },
  }
}

// A scheduled Workflow starts a fresh session. Project/workspace entries
// are offered only when the same scope can be bound on that new session.
type Scope = { session: string; birth: string; project_id?: string; workspace_path?: string }
type Candidate = WorkflowCatalogEntry & { scope?: Scope; digest?: string }
function workflowCatalog(base: string) {
  const port = {
    async get<T>(path: string) {
      return (await request(base + "/api/v1" + path, { headers: { "Cache-Control": "no-store" } })).json() as Promise<T>
    },
  }
  const client = workflowCatalogClient(port, () => "工作流目录或参数格式不正确。")
  async function candidates(session?: string): Promise<Candidate[]> {
    let scope: Scope | undefined
    if (session) {
      const s = (await get(base, "sessions/" + pathId(session))).session
      if (
        !object(s) ||
        s.id !== session ||
        s.kind !== "root" ||
        s.parent_session_id ||
        !object(s.execution_compatibility) ||
        s.execution_compatibility.execution_allowed !== true ||
        !/^[a-f0-9]{64}$/i.test(str(s.root_mode_birth_token)) ||
        (s.project_id != null && !safeId(s.project_id)) ||
        (s.workspace_path != null && !hostPath(s.workspace_path)) ||
        (!s.project_id && !s.workspace_path)
      )
        return []
      scope = {
        session,
        birth: str(s.root_mode_birth_token),
        project_id: str(s.project_id) || undefined,
        workspace_path: str(s.workspace_path) || undefined,
      }
    }
    const raw = await port.get<unknown>(
      "/bamboo/workflow-catalog?orchestration_only=true" +
        (session ? "&session_id=" + encodeURIComponent(session) : ""),
    )
    const { entries } = client.parseWorkflowCatalog(raw)
    ensure(object(raw) && Array.isArray(raw.entries))
    const source = raw.entries
    const available = entries.flatMap((entry, i) => {
      if (
        !entry.winner ||
        entry.status !== "valid" ||
        entry.kind !== "orchestration" ||
        entry.invocation_policy.automatic !== true ||
        entry.revision <= 0
      )
        return []
      if (
        (entry.source === "project" && !scope?.project_id) ||
        (entry.source === "workspace" && !scope?.workspace_path)
      )
        return []
      return [{ ...entry, scope, digest: str(source[i].content_digest) || undefined }]
    })
    ensure(new Set(available.map((e) => e.id)).size === available.length, "工作流标识重复，请刷新。")
    return available
  }
  return { candidates, parse: client.parseWorkflowArguments }
}
export async function workflowScheduleEditor(ctx: Context, currentSession: () => string | undefined) {
  const client = workflowCatalog(ctx.base)
  const session = currentSession()
  const task = ctx.row ? original(ctx.row).run_config : undefined
  if (ctx.row) ensure(object(task) && object(task.workflow_target), conflict)
  const bound = object(task) && !!(task.project_id || task.workspace_path)
  const [global, scoped] = await Promise.all([
    bound ? [] : client.candidates(),
    session && (!ctx.row || bound) ? client.candidates(session).catch(() => []) : [],
  ])
  const entries =
    bound && object(task)
      ? scoped.filter(
          (entry) =>
            entry.scope &&
            str(entry.scope.project_id) === str(task.project_id) &&
            str(entry.scope.workspace_path) === str(task.workspace_path),
        )
      : [...global, ...scoped]
  ensure(
    entries.length,
    bound
      ? "请先打开相同项目和工作目录的根会话，并确认该范围内有可自动调用的编排工作流。"
      : "没有可用于此次调度的自动编排工作流。",
  )
  return scheduleEditor(ctx, entries, currentSession)
}
const candidateId = (entry: Candidate) => (entry.scope ? "session:" : "global:") + entry.id
function equal(a: unknown, b: unknown): boolean {
  if (a === b) return true
  if (Array.isArray(a) && Array.isArray(b)) return a.length === b.length && a.every((v, i) => equal(v, b[i]))
  if (object(a) && object(b)) {
    const keys = (v: Record<string, unknown>) => Object.keys(v).filter((k) => v[k] !== undefined)
    return keys(a).length === keys(b).length && keys(a).every((k) => Object.hasOwn(b, k) && equal(a[k], b[k]))
  }
  return false
}
// Bamboo 2026.12.41 serializes the default even for workflows. Compare only
// this top-level default, keeping workflow args and every other field exact.
function confirmedRun(saved: unknown, expected: unknown) {
  if (!object(saved) || !object(expected)) return false
  return equal({ isolated_context: false, ...saved }, { isolated_context: false, ...expected })
}
function confirmedTiming(saved: Record<string, unknown>, expected: ReturnType<typeof timing>) {
  const trigger = saved.trigger
  if (!object(trigger) || trigger.type !== expected.trigger.type || str(saved.timezone) !== str(expected.timezone))
    return false
  const matches = (a: unknown, b: unknown) => a === b || Date.parse(str(a)) === Date.parse(str(b))
  if (!matches(saved.start_at, expected.start_at) || !matches(saved.end_at, expected.end_at)) return false
  return Object.entries(expected.trigger).every(
    ([k, v]) => v === undefined || (["at", "anchor_at"].includes(k) ? matches(trigger[k], v) : equal(trigger[k], v)),
  )
}
function runDescription(task: Record<string, unknown>) {
  const target = task.workflow_target
  return [
    object(target)
      ? "单次工作流 · " + str(target.workflow_id) + " · v" + target.revision
      : task.auto_execute
        ? "创建会话并自动执行任务"
        : "仅准备会话，等待手动开始",
    object(target) && !task.project_id && !task.workspace_path ? "全局工作流" : "",
    task.model ? "模型 · " + task.model : "",
    task.project_id ? "项目 · " + task.project_id : "",
    task.workspace_path ? "工作目录 · " + task.workspace_path : "",
    task.terminal_marker ? "最终回复匹配结束标记后停止重复触发。" : "",
  ]
    .filter(Boolean)
    .join("\n")
}
export function scheduleEditor(ctx: Context, entries?: Candidate[], currentSession?: () => string | undefined): Action {
  const row = ctx.row
  const source = row ? original(row) : {}
  const task = object(source.run_config) ? source.run_config : {}
  const trigger = object(source.trigger) ? source.trigger : {}
  const missed = object(source.misfire_policy) ? source.misfire_policy : {}
  const isWorkflow = !!entries || !!task.workflow_target
  const recurringChat = (v: Values) => !isWorkflow && v.type !== "once" && !!v.message.trim()
  const intervalSeconds = Number(trigger.every_seconds ?? 3600)
  const unit =
    trigger.type === "interval"
      ? intervalSeconds % 3600 === 0
        ? "hours"
        : intervalSeconds % 60 === 0
          ? "minutes"
          : "seconds"
      : "minutes"
  const selected = (v: Values) => entries?.find((e) => candidateId(e) === v.workflow)
  const days = Array.isArray(trigger.weekdays)
    ? trigger.weekdays.map((d) => weekday.indexOf(d) + 1)
    : Array.isArray(trigger.days)
      ? trigger.days
      : []
  const fields: Field[] = [
    { key: "name", label: "任务名称", value: str(source.name) },
    bool("enabled", "按计划触发", !!source.enabled),
    {
      key: "type",
      label: "触发方式",
      options: isWorkflow ? frequencies.filter((f) => f.value === "once") : frequencies,
      value: isWorkflow ? "once" : str(trigger.type) || "interval",
    },
    {
      key: "time",
      label: "触发时间",
      value: trigger.hour === undefined ? "09:00" : [trigger.hour, trigger.minute, trigger.second].map(pad).join(":"),
      show: (v) => ["weekly", "monthly", "daily"].includes(v.type),
    },
    {
      key: "days",
      label: "执行日期",
      value: days.join(", ") || "1",
      hint: "每周填 1–7（周一至周日），每月填 1–31。多个日期用逗号分隔。",
      show: (v) => ["weekly", "monthly"].includes(v.type),
    },
    {
      key: "seconds",
      label: "间隔",
      value: String(intervalSeconds / units[unit]),
      show: (v) => v.type === "interval",
    },
    {
      key: "unit",
      label: "间隔单位",
      value: unit,
      options: choices({ minutes: "分钟", hours: "小时", seconds: "秒" }),
      show: (v) => v.type === "interval",
    },
    { key: "anchor", label: "起算时间（可选）", value: str(trigger.anchor_at), show: (v) => v.type === "interval" },
    { key: "expr", label: "Cron 表达式", value: str(trigger.expr) || "0 0 9 * * *", show: (v) => v.type === "cron" },
    {
      key: "once",
      label: "执行时间",
      value: str(trigger.at),
      placeholder: "2027-01-01T12:00:00+08:00",
      show: (v) => v.type === "once",
    },
    {
      key: "zone",
      label: "时区",
      value: str(source.timezone),
      placeholder: "例如 Asia/Shanghai，留空使用 UTC",
      show: (v) => !!source.timezone || !["once", "interval"].includes(v.type),
    },
    { key: "start", label: "开始时间（可选）", value: str(source.start_at), placeholder: "2027-01-01T00:00:00+08:00" },
    { key: "end", label: "结束时间（可选）", value: str(source.end_at), placeholder: "2027-02-01T00:00:00+08:00" },
    {
      key: "missed",
      label: "错过触发时间",
      value: str(missed.type) || "run_once",
      options: choices({
        run_once: "补跑一次",
        skip: "跳过",
        catch_up_all: "全部补跑",
        catch_up_window: "限定补跑范围",
      }),
    },
    {
      key: "maxRuns",
      label: "最多补跑次数",
      value: String(missed.max_catch_up_runs ?? 1),
      show: (v) => v.missed === "catch_up_window",
    },
    {
      key: "late",
      label: "最长延迟（秒）",
      value: String(missed.max_lateness_seconds ?? 60),
      show: (v) => v.missed === "catch_up_window",
    },
    {
      key: "overlap",
      label: "上次任务仍在运行时",
      value: str(source.overlap_policy) || "queue_one",
      options: choices({ allow: "允许并行", skip: "跳过", queue_one: "排队一次" }),
    },
  ]
  if (entries) {
    fields.push({
      key: "workflow",
      label: "自动工作流",
      options: [
        { value: "", label: "选择工作流" },
        ...entries.map((e) => ({
          value: candidateId(e),
          label:
            e.name + " · v" + e.revision + (e.scope ? " · 当前" + (e.scope.project_id ? "项目" : "工作区") : " · 全局"),
        })),
      ],
    })
    for (const entry of entries) {
      const schema = entry.argument_schema
      const keys = object(schema.properties)
        ? Object.keys(schema.properties)
            .map((k) => k + (Array.isArray(schema.required) && schema.required.includes(k) ? "（必填）" : ""))
            .join("、")
        : ""
      fields.push({
        key: "args-" + candidateId(entry),
        label: "工作流参数（JSON）",
        verbatim: true,
        value: "{}",
        multiline: true,
        hint: (keys ? "参数 · " + keys + "。" : "") + "参数会保存在 Bamboo，请勿填写明文密钥。",
        show: (v) => v.workflow === candidateId(entry),
      })
    }
    fields.push({ key: "model", label: "模型（可选）", value: str(task.model) })
  }
  if (!isWorkflow)
    fields.push(
      { key: "message", label: "任务内容", multiline: true, value: str(task.task_message) },
      {
        key: "context",
        label: l("会话上下文", "Conversation context", "對話上下文", "会話のコンテキスト", "Contexte de la conversation", "बातचीत का संदर्भ"),
        value: task.isolated_context === true ? "isolated" : "shared",
        options: choices({ shared: t("schedule_shared_context"), isolated: t("schedule_isolated_context") }),
        show: recurringChat,
        hint: t("schedule_context_hint") + " " + t("schedule_parallel_hint"),
      },
      { ...bool("auto", "自动执行", row ? !!task.auto_execute : true), hint: zh.schedule_auto_execute_hint },
      {
        key: "marker",
        label: "结束标记（可选）",
        value: str(task.terminal_marker),
        show: (v) => v.auto === "yes",
        hint: "设置或更换结束标记后，请先暂停并保存，核实主机支持后再开启。最终回复完全匹配时停止重复调度。",
      },
      { key: "system", label: "系统提示词", value: str(task.system_prompt), multiline: true },
      { key: "enhance", label: "补充提示词", value: str(task.enhance_prompt), multiline: true },
      { key: "workspace", label: "工作目录", value: str(task.workspace_path) },
      { key: "model", label: "模型", value: str(task.model) },
      {
        key: "effort",
        label: "推理强度",
        value: str(task.reasoning_effort) || "auto",
        options: ORDINARY_EFFORTS.map((value) => ({ value, label: zh[effortLabels[value]] })),
      },
    )
  const scheduleTiming = (v: Values) => {
    ensure(
      (!source.timezone || v.zone.trim()) && (!source.start_at || v.start.trim()) && (!source.end_at || v.end.trim()),
      "当前服务只能修改已有时区、开始和结束时间，无法清空。",
    )
    return timing(!source.timezone && ["interval", "once"].includes(v.type) ? { ...v, zone: "" } : v)
  }
  const build = (v: Values) => {
    const name = required(v.name, "任务名称")
    ensure(isWorkflow || v.auto !== "yes" || !!v.message.trim(), "自动执行需要填写任务内容。")
    const isolated = recurringChat(v) && v.context === "isolated"
    // Older servers may silently discard the choice. Do not arm a new
    // isolated task until a paused save proves that this host supports it.
    ensure(!isolated || v.enabled !== "yes" || typeof task.isolated_context === "boolean",
      l("请先暂停并保存，确认主机支持独立上下文后再启用。",
        "Save the task paused to verify support for isolated conversations before enabling it.",
        "請先暫停並儲存，確認主機支援獨立上下文後再啟用。",
        "一時停止して保存し、独立した会話に対応していることを確認してから有効にしてください。",
        "Enregistrez la tâche en pause pour vérifier la prise en charge des conversations isolées avant de l’activer.",
        "अलग बातचीत की सुविधा जाँचने के लिए पहले कार्य को रोककर सहेजें, फिर चालू करें।"))
    const marker = v.auto === "yes" ? v.marker.trim() : ""
    if (!isWorkflow && v.workspace.trim())
      ensure(hostPath(v.workspace.trim()), "请填写 Bamboo 所在主机上的绝对工作目录。")
    ensure(
      !marker ||
        ([...marker].length <= 128 &&
          ![...marker].some((c) => c.charCodeAt(0) < 32 || (c.charCodeAt(0) >= 127 && c.charCodeAt(0) <= 159))),
      "结束标记须为 128 个字符以内的单行文本。",
    )
    // Older Bamboo versions may accept the schedule but silently drop the marker.
    // Require a paused write and a round trip before allowing it to control a recurring run.
    ensure(
      !marker || v.type === "once" || v.enabled !== "yes" || (!!row && task.terminal_marker === marker),
      "请先关闭按计划触发并保存，确认服务端已保留结束标记后再开启。",
    )
    ensure(!isWorkflow || v.type === "once", "工作流只支持单次调度。")
    function workflowConfig() {
      const entry = selected(v)
      ensure(entry, "请选择可自动调用的工作流。")
      let args: unknown
      try {
        args = workflowCatalog(ctx.base).parse(entry, v["args-" + candidateId(entry)])
      } catch {
        throw new SettingError("请检查工作流参数是否是有效 JSON，且符合所选工作流的定义。")
      }
      return {
        ...task,
        auto_execute: true,
        project_id: entry.scope?.project_id,
        workspace_path: entry.scope?.workspace_path,
        model: v.model.trim() || undefined,
        workflow_target: { workflow_id: entry.id, revision: entry.revision, args },
      }
    }
    const run_config = entries
      ? workflowConfig()
      : isWorkflow
        ? undefined
        : {
            ...task,
            task_message: v.message.trim() || undefined,
            ...(isolated || (recurringChat(v) && task.isolated_context !== undefined) ? { isolated_context: isolated } : {}),
            auto_execute: v.auto === "yes",
            terminal_marker: marker || undefined,
            model: v.model.trim() || undefined,
            system_prompt: v.system.trim() || undefined,
            enhance_prompt: v.enhance.trim() || undefined,
            workspace_path: v.workspace.trim() || undefined,
            reasoning_effort: v.effort === "auto" ? undefined : v.effort,
          }
    const misfire_policy =
      v.missed === "catch_up_window"
        ? {
            type: v.missed,
            max_catch_up_runs: numberIn(v.maxRuns, 1, 1000000, "补跑次数"),
            max_lateness_seconds: numberIn(v.late, 1, 2147483647, "最长延迟"),
          }
        : { type: v.missed }
    return {
      name,
      enabled: v.enabled === "yes",
      ...scheduleTiming(v),
      misfire_policy,
      overlap_policy: v.overlap,
      run_config,
    }
  }
  return {
    id: row ? "edit" : "add",
    fields,
    title: entries ? (row ? "更换工作流" : "创建工作流任务") : row ? "编辑定时任务" : "创建定时任务",
    danger: true,
    description: entries
      ? "仅支持单次自动工作流。任务将在新会话中执行，选择项目或工作区条目将保留当前范围。更换工作流需要重新填写参数。"
      : isWorkflow
        ? "保留当前工作流版本、参数和项目绑定。" + runDescription(task)
        : undefined,
    review(v) {
      const data = build(v)
      return [
        "「" + data.name + "」 · " + (frequencies.find((f) => f.value === data.trigger.type)?.label ?? ""),
        v.type === "interval"
          ? "每 " + interval(v) + " 秒"
          : v.type === "once"
            ? v.once.trim()
            : v.type === "cron"
              ? v.expr.trim()
              : v.time.trim() + " " + (v.zone.trim() || "UTC"),
        v.type === "weekly" || v.type === "monthly" ? "日期 · " + v.days.trim() : "",
        runDescription(data.run_config ?? task),
        recurringChat(v) ? t(v.context === "isolated" ? "schedule_isolated_context" : "schedule_shared_context") : "",
        recurringChat(v) && v.context === "shared" && v.overlap === "allow" ? t("schedule_parallel_hint") : "",
        data.enabled ? "保存后按计划触发。自动执行可能调用工具并产生模型费用。" : "保存为已暂停任务，不会自动触发。",
        !isWorkflow && task.terminal_marker && (!v.marker?.trim() || v.auto !== "yes") ? "将清除原有结束标记。" : "",
        selected(v)
          ? "工作流 · " +
            selected(v)?.name +
            "。参数会按已填写的内容保存。" +
            (row ? "将替换原工作流及其全部参数。" : "")
          : "",
      ]
        .filter(Boolean)
        .join("\n")
    },
    async preview(v) {
      const data = await post(ctx.base, "schedules/preview", "POST", scheduleTiming(v))
      ensure(typeof data.timezone === "string" && (data.next_fire_at === null || typeof data.next_fire_at === "string"))
      if (!data.next_fire_at) return zh.schedule_preview_no_occurrence
      const fire = new Date(data.next_fire_at)
      ensure(Number.isFinite(fire.getTime()))
      try {
        return (
          "预计首次触发 " +
          new Intl.DateTimeFormat("zh-CN", {
            timeZone: data.timezone,
            dateStyle: "medium",
            timeStyle: "medium",
          }).format(fire) +
          "（" +
          data.timezone +
          "）"
        )
      } catch {
        return "预计首次触发 " + fire.toISOString() + "（UTC）"
      }
    },
    async apply(v, active) {
      const body = build(v)
      if (entries) {
        const before = selected(v)
        const latest = (await workflowCatalog(ctx.base).candidates(before?.scope?.session)).find(
          (e) => e.id === before?.id,
        )
        ensure(active() && before && latest && equal(before, latest), "工作流或版本已变更，请重新打开编辑器。")
      }
      if (row) await fresh(ctx, active)
      const scope = selected(v)?.scope
      ensure(!scope || scope.session === currentSession?.(), "当前会话已更改，请重新打开编辑器。")
      ensure(active(), conflict)
      const result = await post(
        ctx.base,
        row ? "schedules/" + pathId(row.id) : "schedules",
        row ? "PATCH" : "POST",
        body,
      )
      ensure(
        active() &&
          typeof result.id === "string" &&
          (row ? result.id === row.id : !ctx.page.rows.some((r) => r.id === result.id)),
        unconfirmed,
      )
      const page = await loadCatalog(ctx.base, ctx.tab)
      const saved = page.rows.find((r) => r.id === result.id)
      ensure(saved && saved.toggle?.enabled === body.enabled, unconfirmed)
      const stored = original(saved)
      ensure(
        stored.name === body.name &&
          confirmedTiming(stored, body) &&
          equal(stored.misfire_policy, body.misfire_policy) &&
          stored.overlap_policy === body.overlap_policy &&
          confirmedRun(stored.run_config, body.run_config ?? task) &&
          typeof result.updated_at === "string" &&
          stored.updated_at === result.updated_at,
        unconfirmed,
      )
      return { page }
    },
  }
}
export function runSchedule(ctx: Context, row: Entry): Action {
  return {
    id: "run",
    title: "立即运行",
    fields: [],
    action: "运行",
    danger: true,
    review: () => {
      const task = original(row).run_config
      return (
        "现在运行「" +
        row.title +
        "」一次，不改变原计划。自动执行可能调用工具并产生模型费用。" +
        (object(task) ? "\n" + runDescription(task) : "")
      )
    },
    async apply(_, active) {
      await fresh(ctx, active)
      const result = await post(ctx.base, "schedules/" + pathId(row.id) + "/run", "POST")
      ensure(
        active() &&
          result.success === true &&
          result.schedule_id === row.id &&
          typeof result.run_id === "string" &&
          result.run_id,
        unconfirmed,
      )
      const runs = await loadRuns(ctx.base, row.id)
      const run = runs.find((record) => record.id === result.run_id)
      ensure(active() && run, unconfirmed)
      return { page: await loadCatalog(ctx.base, ctx.tab), notice: "运行记录已核对 · " + run.state }
    },
  }
}

export function ordinarySchedule(row: Entry) {
  const task = original(row).run_config
  return object(task) && task.workflow_target == null
}
export function cancelRun(ctx: Context, row: Entry, run: ScheduleRun): Action {
  return {
    id: "cancel-run",
    title: "停止本次执行",
    action: "确认停止",
    fields: [],
    danger: true,
    review: () => "请求停止「" + row.title + "」的这次执行，不会暂停后续调度。已产生的变更无法撤销。\n" + run.summary,
    async apply(_, active) {
      await fresh(ctx, active)
      const current = (await loadRuns(ctx.base, row.id)).find((r) => r.id === run.id)
      ensure(
        active() &&
          ordinarySchedule(row) &&
          run.cancellable &&
          current?.cancellable &&
          current.session === run.session &&
          current.time === run.time,
        conflict,
      )
      const result = await post(ctx.base, "schedules/" + pathId(row.id) + "/runs/" + pathId(run.id) + "/cancel", "POST")
      ensure(active() && result.schedule_id === row.id && result.run_id === run.id, unconfirmed)
      const latest = (await loadRuns(ctx.base, row.id)).find((r) => r.id === run.id)
      ensure(
        active() &&
          latest &&
          latest.session === run.session &&
          latest.time === run.time &&
          (result.status === "cancel_requested" || (result.status === latest.code && !latest.cancellable)),
        unconfirmed,
      )
      const notice = latest.code === "running" ? "停止请求已提交，尚未确认结束。" : "运行记录已核对 · " + latest.state
      return { page: await loadCatalog(ctx.base, ctx.tab), notice }
    },
  }
}
