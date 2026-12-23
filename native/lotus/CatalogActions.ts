import { request } from "./BambooSession"
import { loadCatalog, original, pathId, type Page, type Entry, type Data } from "./CatalogService"
import { ensure, object, conflict, unconfirmed } from "./ProviderAPI"

export type Values = Record<string, string>
export type Field = {
  key: string
  label: string
  value?: string
  hint?: string
  placeholder?: string
  masked?: boolean
  verbatim?: boolean
  multiline?: boolean
  options?: Array<{ label: string; value: string }>
  show?: (v: Values) => boolean
}
export type Context = { base: string; tab: string; page: Page; row?: Entry }
export type Action = {
  id: string
  title: string
  action?: string
  danger?: boolean
  description?: string
  fields: Field[]
  review: (v: Values) => string
  preview?: (v: Values) => Promise<string>
  apply: (v: Values, active: () => boolean) => Promise<{ page: Page; notice?: string }>
}
export const bool = (key: string, label: string, value = false): Field => ({
  key,
  label,
  value: value ? "yes" : "no",
  options: [
    { value: "no", label: "关闭" },
    { value: "yes", label: "开启" },
  ],
})
export const same = (left: unknown, right: unknown) => JSON.stringify(left) === JSON.stringify(right)
export function required(value: string | undefined, label: string) {
  ensure(value?.trim(), "请填写" + label)
  return value!.trim()
}
export function numberIn(raw: string, min: number, max: number, label: string) {
  const n = Number(raw)
  ensure(/^\d+$/.test(raw) && Number.isSafeInteger(n) && n >= min && n <= max, label + "范围为 " + min + "–" + max)
  return n
}
export const str = (v: unknown) => (typeof v === "string" ? v : "")
export async function post(base: string, path: string, method: string, body?: unknown, timeout = 30000): Promise<Data> {
  const reply = await request(
    base + "/api/v1/" + path,
    {
      method,
      ...(body === undefined ? {} : { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }),
    },
    timeout,
  )
  if (reply.status === 204) return {}
  const result = await reply.json()
  ensure(object(result), unconfirmed)
  return result
}
export async function fresh(ctx: Context, active: () => boolean) {
  const page = await loadCatalog(ctx.base, ctx.tab)
  ensure(active(), conflict)
  if (ctx.row) {
    const current = page.rows.find((r) => r.id === ctx.row!.id)
    ensure(current && same(original(current), original(ctx.row)), conflict)
  }
  return page
}
const paths: Record<string, string> = {
  prompts: "prompt-presets",
  mcp: "mcp/servers",
  schedules: "schedules",
  plugins: "plugins",
}
export function removeItem(context: Context, row: Entry): Action {
  const { tab, base } = context
  const labels: Record<string, string> = { prompts: "提示词", mcp: "MCP 服务", plugins: "插件", schedules: "定时任务" }
  const label = labels[tab]
  return {
    id: "remove",
    title: (tab === "plugins" ? "卸载" : "删除") + label,
    action: tab === "plugins" ? "卸载" : "删除",
    danger: true,
    fields: [],
    review: () =>
      "确定移除「" +
      row.title +
      "」？" +
      (tab === "plugins" ? "其注册的服务、技能和工作流将不可用。" : "此操作无法撤销。"),
    async apply(_, active) {
      ensure(paths[tab] && (tab !== "prompts" || row.rename))
      await fresh(context, active)
      const reply = await post(base, paths[tab] + "/" + pathId(row.id), "DELETE")
      const valid =
        tab === "mcp"
          ? reply.server_id === row.id
          : tab === "plugins"
            ? reply.id === row.id && reply.removed === true
            : reply.success === true && (tab !== "prompts" || reply.preset_id === row.id)
      ensure(valid && active(), unconfirmed)
      const page = await loadCatalog(base, tab)
      ensure(!page.rows.some((r) => r.id === row.id), unconfirmed)
      return { page }
    },
  }
}
export function promptAction(ctx: Context, row: Entry): Action {
  const initial = original(row)
  const payload = (v: Values) => ({
    name: required(v.name, "名称"),
    content: required(v.content, "提示词内容"),
    description: v.description.trim(),
  })
  return {
    id: "edit",
    title: "编辑提示词",
    fields: [
      { key: "name", label: "名称", value: str(initial.name) },
      { key: "description", label: "说明", value: str(initial.description) },
      { key: "content", label: "提示词内容", value: str(initial.content), multiline: true },
    ],
    review(v) {
      payload(v)
      return "将更新已保存的提示词，已开始的会话不受影响。"
    },
    async apply(v, active) {
      ensure(row.rename && ctx.tab === "prompts")
      const body = payload(v)
      await fresh(ctx, active)
      const result = await post(ctx.base, "prompt-presets/" + pathId(row.id), "PATCH", body)
      ensure(active() && object(result.prompt) && result.prompt.id === row.id, unconfirmed)
      const page = await loadCatalog(ctx.base, ctx.tab)
      const stored = page.rows.find((r) => r.id === row.id)
      ensure(
        stored &&
          original(stored).name === body.name &&
          original(stored).content === body.content &&
          str(original(stored).description) === body.description,
        unconfirmed,
      )
      return { page }
    },
  }
}
export function ruleAction(ctx: Context, row: Entry, remove: boolean): Action {
  const index = Number(row.id),
    mask = ctx.tab === "masking"
  const rules = ctx.page.rules ?? [],
    ask = ctx.page.ask ?? []
  const saved = rules[index]
  const old = mask ? saved?.pattern : ask[index]
  const fields: Field[] = remove
    ? []
    : [
        {
          key: "pattern",
          label: mask ? "替换匹配内容" : "替换审批规则",
          masked: true,
          placeholder: mask ? "留空保留当前内容" : "输入完整新规则",
        },
        ...(mask
          ? [
              {
                key: "match",
                label: "匹配方式",
                value: saved.match_type,
                options: [
                  { value: "exact", label: "精确匹配" },
                  { value: "regex", label: "正则表达式" },
                ],
              },
              bool("enabled", "启用", saved.enabled),
            ]
          : []),
      ]
  return {
    id: remove ? "remove" : "edit",
    title: remove ? "删除规则" : "编辑规则",
    danger: true,
    fields,
    action: remove ? "删除" : "保存",
    review(v) {
      ensure(old && Number.isInteger(index))
      if (!remove && !mask) required(v.pattern, "新规则")
      return (
        (remove ? "删除" : "更新") +
        "第 " +
        (index + 1) +
        " 条" +
        (mask ? "脱敏规则，可能影响发给模型的文本，无法保证日志脱敏。" : "强制审批规则，可能改变后续工具调用的确认要求。")
      )
    },
    async apply(v, active) {
      if (mask) {
        const pattern = v.pattern || old
        const next = remove
          ? rules.filter((_, i) => i !== index)
          : rules.map((r, i) => (i === index ? { pattern, match_type: v.match, enabled: v.enabled === "yes" } : r))
        ensure(
          remove || !rules.some((r, i) => i !== index && r.pattern === pattern && r.match_type === v.match),
          "此规则已存在。",
        )
        const path = "bamboo/keyword-masking"
        const check = await post(ctx.base, path + "/validate", "POST", next)
        ensure(active() && check.valid === true, "请检查规则格式。")
        const current = await loadCatalog(ctx.base, ctx.tab)
        ensure(active() && same(current.rules, rules), conflict)
        await post(ctx.base, path, "POST", next)
        ensure(active(), unconfirmed)
        const page = await loadCatalog(ctx.base, ctx.tab)
        ensure(same(page.rules, next), unconfirmed)
        return { page }
      }
      ensure(ctx.page.ask && ctx.page.policy)
      const next = remove ? ask.filter((_, i) => i !== index) : ask.map((r, i) => (i === index ? v.pattern.trim() : r))
      ensure(new Set(next).size === next.length, "此规则已存在。")
      const revision = ctx.page.policy.revision
      const reply = await post(ctx.base, "bamboo/permission/ask-rules", "PUT", {
        rules: next,
        expected_revision: revision,
      })
      ensure(
        active() &&
          Number.isSafeInteger(reply.revision) &&
          Number(reply.revision) >= revision &&
          same(reply.rules, next),
        unconfirmed,
      )
      const page = await loadCatalog(ctx.base, ctx.tab)
      ensure(page.policy && page.policy.revision >= Number(reply.revision) && same(page.ask, next), unconfirmed)
      return { page }
    },
  }
}
