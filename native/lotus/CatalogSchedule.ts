import { object, ensure, unconfirmed } from "./ProviderAPI"
import { original, pathId, loadCatalog, type Entry } from "./CatalogService"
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
function instant(value: string) {
  ensure(
    /T.+(?:Z|[+-]\d\d:\d\d)$/i.test(value.trim()) && Number.isFinite(Date.parse(value.trim())),
    "请填写带时区的时间，例如 2027-01-01T12:00:00+08:00。",
  )
  return new Date(value.trim()).toISOString()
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
        every_seconds: numberIn(v.seconds, 1, 2147483647, "间隔"),
        anchor_at: v.anchor.trim() ? instant(v.anchor) : undefined,
      },
    }
  if (type === "once") return { ...options, trigger: { type, at: instant(v.once) } }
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

export function scheduleEditor(ctx: Context): Action {
  const row = ctx.row
  const source = row ? original(row) : {}
  const task = object(source.run_config) ? source.run_config : {}
  const trigger = object(source.trigger) ? source.trigger : {}
  const missed = object(source.misfire_policy) ? source.misfire_policy : {}
  const isWorkflow = !!task.workflow_target
  const days = Array.isArray(trigger.weekdays)
    ? trigger.weekdays.map((d) => weekday.indexOf(d) + 1)
    : Array.isArray(trigger.days)
      ? trigger.days
      : []
  const fields: Field[] = [
    { key: "name", label: "任务名称", value: str(source.name) },
    bool("enabled", "按计划触发", !!source.enabled),
    { key: "type", label: "触发方式", options: frequencies, value: str(trigger.type) || "daily" },
    {
      key: "time",
      label: "触发时间",
      value: trigger.hour === undefined ? "09:00" : [trigger.hour, trigger.minute, trigger.second].map(pad).join(":"),
      show: (v) => ["weekly", "monthly", "daily"].includes(v.type),
    },
    {
      key: "days",
      label: "执行日期",
      value: days.join(", "),
      hint: "每周填 1–7（周一至周日），每月填 1–31。多个日期用逗号分隔。",
      show: (v) => ["weekly", "monthly"].includes(v.type),
    },
    {
      key: "seconds",
      label: "间隔（秒）",
      value: String(trigger.every_seconds ?? 3600),
      show: (v) => v.type === "interval",
    },
    { key: "anchor", label: "起算时间（可选）", value: str(trigger.anchor_at), show: (v) => v.type === "interval" },
    { key: "expr", label: "Cron 表达式", value: str(trigger.expr), show: (v) => v.type === "cron" },
    { key: "once", label: "执行时间", value: str(trigger.at), show: (v) => v.type === "once" },
    { key: "zone", label: "时区", value: str(source.timezone), placeholder: "例如 Asia/Shanghai，留空使用服务器时区" },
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
      value: String(missed.max_lateness_seconds ?? 3600),
      show: (v) => v.missed === "catch_up_window",
    },
    {
      key: "overlap",
      label: "上次任务仍在运行时",
      value: str(source.overlap_policy) || "skip",
      options: choices({ allow: "允许并行", skip: "跳过", queue_one: "排队一次" }),
    },
  ]
  if (!isWorkflow)
    fields.push(
      { key: "message", label: "任务内容", multiline: true, value: str(task.task_message) },
      bool("auto", "自动执行", !!task.auto_execute),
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
    return timing(v)
  }
  const build = (v: Values) => {
    const name = required(v.name, "任务名称")
    ensure(isWorkflow || v.auto !== "yes" || !!v.message.trim(), "自动执行需要填写任务内容。")
    const run_config = isWorkflow
      ? undefined
      : {
          ...task,
          task_message: v.message.trim() || undefined,
          auto_execute: v.auto === "yes",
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
    title: row ? "编辑定时任务" : "创建定时任务",
    danger: true,
    description: isWorkflow ? "此任务由工作流管理，保留现有工作流内容。" : undefined,
    review(v) {
      const data = build(v)
      return data.enabled ? "保存后按计划执行，自动运行可能产生模型费用。" : "保存为已暂停任务，不会自动触发。"
    },
    async preview(v) {
      const data = await post(ctx.base, "schedules/preview", "POST", scheduleTiming(v))
      ensure(typeof data.timezone === "string" && (data.next_fire_at === null || typeof data.next_fire_at === "string"))
      return data.next_fire_at
        ? "下次触发 " + new Date(data.next_fire_at).toLocaleString() + "（本机时间）"
        : "当前计划没有下次触发时间。"
    },
    async apply(v, active) {
      const body = build(v)
      if (row) await fresh(ctx, active)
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
          object(stored.trigger) &&
          stored.trigger.type === body.trigger.type &&
          stored.updated_at === result.updated_at,
        unconfirmed,
      )
      if (body.run_config) {
        const config = stored.run_config
        ensure(
          object(config) &&
            str(config.task_message) === str(body.run_config.task_message) &&
            !!config.auto_execute === body.run_config.auto_execute,
          unconfirmed,
        )
      }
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
    review: () => "现在运行「" + row.title + "」一次，可能产生模型费用。",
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
      return { page: await loadCatalog(ctx.base, ctx.tab), notice: "任务已提交，可在运行记录中查看进度。" }
    },
  }
}
