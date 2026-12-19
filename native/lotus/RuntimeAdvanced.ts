import { bool, numberIn, post, same, type Field, type Values } from "./CatalogActions"
import { get } from "./CatalogService"
import { ensure, object, safeEndpoint, conflict } from "./ProviderAPI"
import { parseState } from "../../src/services/plugin/localModelValidation"
import { text } from "./preferences"
import { ORDINARY_EFFORTS, effortLabels } from "./modelEffort"
import type { RuntimeCommand } from "./RuntimeFabric"
import type { Snapshot } from "./RuntimeService"

type Features = {
  ticket_mutation?: boolean
  ticket_dispatch?: boolean
  work_ultra_by_default?: boolean
  async_message_summary?: boolean
  work_execution?: { reasoning_effort?: string | null; max_parallel?: number | null }
}
type ToolConfig = { disabled?: string[] }
export interface AdvancedSource {
  features?: Features
  tools?: ToolConfig
  hooks?: { image_fallback?: { enabled?: boolean; mode?: string } }
  http_proxy?: string
  https_proxy?: string
}
export function advancedSource(source: AdvancedSource, available: { tools?: unknown } | null) {
  const flags = source.features
  const work = flags?.work_execution
  const features: Features = {
    ticket_mutation: flags?.ticket_mutation,
    ticket_dispatch: flags?.ticket_dispatch,
    work_ultra_by_default: flags?.work_ultra_by_default,
    async_message_summary: flags?.async_message_summary,
    work_execution: work ? { reasoning_effort: work.reasoning_effort, max_parallel: work.max_parallel } : undefined,
  }
  const names = (v: unknown): v is string[] =>
    Array.isArray(v) && v.every((name) => typeof name === "string" && name.trim())
  const disabled = source.tools?.disabled
  const tools =
    (disabled === undefined || names(disabled)) && names(available?.tools)
      ? [...new Set([...available.tools, ...(disabled ?? [])])].sort()
      : []
  const proxy = (v: unknown) =>
    typeof v === "string" ? (v === "" || safeEndpoint(v) ? v : undefined) : v == null ? null : undefined
  return {
    features,
    tools,
    original: disabled ?? null,
    toolConfig: !!source.tools,
    image: source.hooks?.image_fallback?.mode,
    http_proxy: proxy(source.http_proxy),
    https_proxy: proxy(source.https_proxy),
  }
}
export type Advanced = ReturnType<typeof advancedSource>
const config = "bamboo/config"
const section = config + "/sections/"
function options(names: Record<string, string>) {
  return Object.entries(names).map(([value, label]) => ({ value, label }))
}
export function advancedCommands(base: string, view: Snapshot, active: () => boolean) {
  const list: RuntimeCommand[] = []
  const source = view.advanced
  if (!source) return list
  const flags = source.features
  const strategy = view.effectiveStrategy ?? view.context?.strategy ?? "retrieval_window"
  const fields: Field[] = []
  const work = flags.work_execution
  const supportsWork = typeof flags.ticket_mutation === "boolean" && typeof flags.ticket_dispatch === "boolean"
  const supportsExec =
    supportsWork && work && (work.reasoning_effort == null || ORDINARY_EFFORTS.some((e) => e === work.reasoning_effort))
  if (supportsWork) {
    fields.push(
      {
        ...bool("ticket_mutation", text("work_settings_mutation"), flags.ticket_mutation),
        hint: text("work_settings_mutation_description"),
      },
      {
        ...bool("ticket_dispatch", text("work_settings_dispatch"), flags.ticket_dispatch),
        hint: text("work_settings_dispatch_description"),
      },
    )
    if (supportsExec)
      fields.push(
        {
          key: "effort",
          label: "工作推理强度",
          value: flags.work_ultra_by_default ? "ultra" : (work!.reasoning_effort ?? "auto"),
          options: [
            ...ORDINARY_EFFORTS.map((value) => ({ value, label: text(effortLabels[value]) })),
            ...(typeof flags.work_ultra_by_default === "boolean"
              ? [{ value: "ultra", label: text("ultra_orchestration_5857fcd7") }]
              : []),
          ],
        },
        {
          key: "parallel",
          label: "最大并行数",
          value: String(work!.max_parallel ?? ""),
          placeholder: "留空使用默认值",
        },
      )
  }
  if (strategy === "message_summary" && typeof flags.async_message_summary === "boolean")
    fields.push(bool("async_message_summary", "异步消息摘要", flags.async_message_summary))
  if (fields.length) {
    function changes(v: Values) {
      const patch: Features = {}
      for (const key of ["ticket_mutation", "ticket_dispatch", "async_message_summary"] as const)
        if (v[key] !== undefined && flags[key] !== (v[key] === "yes")) patch[key] = v[key] === "yes"
      if (supportsExec && work) {
        const limit = v.parallel.trim() ? numberIn(v.parallel.trim(), 1, 4294967295, "最大并行数") : null
        const effort = v.effort === "ultra" ? work.reasoning_effort : v.effort === "auto" ? null : v.effort
        if (typeof flags.work_ultra_by_default === "boolean" && flags.work_ultra_by_default !== (v.effort === "ultra"))
          patch.work_ultra_by_default = v.effort === "ultra"
        const next: NonNullable<Features["work_execution"]> = {}
        if (limit !== (work.max_parallel ?? null)) next.max_parallel = limit
        if (effort !== (work.reasoning_effort ?? null)) next.reasoning_effort = effort
        if (Object.keys(next).length) patch.work_execution = next
      }
      ensure(Object.keys(patch).length, "请先修改设置。")
      return patch
    }
    list.push({
      id: "work",
      title: supportsWork ? "工作与执行" : "消息摘要",
      fields,
      danger: true,
      review(v) {
        changes(v)
        return "修改当前 Bamboo 的执行选项，后续任务将使用新的设置。"
      },
      async apply(v) {
        const patch = { features: changes(v) }
        const validation = await post(base, config + "/validate", "POST", patch)
        ensure(active() && validation.valid === true, "Bamboo 未通过设置校验。")
        const fresh = await get(base, config)
        ensure(active() && same(advancedSource(fresh, null).features, flags), conflict)
        await post(base, config, "POST", patch)
        return (next) => {
          const actual = next.advanced?.features
          return (
            !!actual &&
            Object.entries(patch.features).every(([key, value]) =>
              key === "work_execution" && object(value)
                ? Object.entries(value).every(
                    ([k, v]) => actual.work_execution?.[k as "max_parallel" | "reasoning_effort"] === v,
                  )
                : actual[key as keyof Features] === value,
            )
          )
        }
      },
    })
  }
  if (strategy === "retrieval_window") {
    const context = view.context
    const old = context?.retrieval_window
    const enabled = old?.adaptive_remaining_rounds != null
    const policy = (v: Values) => {
      const adaptive = v.adaptive === "yes"
      const rounds = adaptive ? numberIn(v.rounds, 1, 65535, "剩余轮次") : null
      const semantic = adaptive && v.semantic === "yes"
      const changes = {
        ...(!old || old.history_tool_required === false ? { history_tool_required: true } : {}),
        ...(!old ? { fallback_strategy: "none" } : {}),
        adaptive_remaining_rounds: rounds,
        semantic_recovery: semantic,
      }
      const observed = old
        ? Object.fromEntries(Object.keys(changes).map((k) => [k, old[k as keyof typeof old] ?? null]))
        : null
      return {
        rounds,
        semantic,
        body: {
          base: {
            context_management: context ? { strategy: context.strategy ?? null, retrieval_window: observed } : null,
          },
          changes: { context_management: { strategy: "retrieval_window", retrieval_window: changes } },
        },
      }
    }
    list.push({
      id: "retrieval",
      title: "检索窗口选项",
      fields: [
        bool("adaptive", text("context_adaptive_label"), enabled),
        {
          key: "rounds",
          label: text("context_adaptive_rounds"),
          value: String(old?.adaptive_remaining_rounds ?? 3),
          show: (v) => v.adaptive === "yes",
        },
        {
          ...bool("semantic", "语义恢复", !!old?.semantic_recovery),
          hint: "启用前请在插件的本地模型中安装 MiniLM。",
          show: (v) => v.adaptive === "yes",
        },
      ],
      review(v) {
        const data = policy(v)
        return data.rounds
          ? "检索窗口剩余 " + data.rounds + " 轮时将自适应处理历史。" + (data.semantic ? "启用语义恢复。" : "")
          : "关闭自适应检索与语义恢复。"
      },
      async apply(v) {
        const data = policy(v)
        if (data.semantic && !old?.semantic_recovery)
          ensure(parseState(await get(base, "plugins/models/minilm")).status === "ready", "请先安装 MiniLM。")
        ensure(active(), conflict)
        await post(base, section + "core", "PATCH", data.body)
        return (next) => {
          const result = next.context?.retrieval_window
          return (
            (next.effectiveStrategy ?? next.context?.strategy) === "retrieval_window" &&
            !!result &&
            result.history_tool_required !== false &&
            (result.adaptive_remaining_rounds ?? null) === data.rounds &&
            (result.semantic_recovery ?? false) === data.semantic
          )
        }
      },
    })
  }
  if (source.tools.length) {
    const names = source.tools,
      disabled = new Set(source.original)
    const edit = (v: Values) => names.filter((_, i) => v["tool-" + i] !== "yes")
    list.push({
      id: "tools",
      title: "工具可用性",
      danger: true,
      description: "停用后，工具不会出现在模型可用列表中。",
      fields: names.map((n, i) => bool("tool-" + i, n, !disabled.has(n))),
      review(v) {
        const next = edit(v),
          removed = next.filter((n) => !disabled.has(n)),
          added = names.filter((n) => disabled.has(n) && !next.includes(n))
        ensure(removed.length || added.length, "请先修改工具设置。")
        return [added.length ? "启用 " + added.join("、") : "", removed.length ? "停用 " + removed.join("、") : ""]
          .filter(Boolean)
          .join("\n")
      },
      async apply(v) {
        const next = edit(v)
        await post(base, section + "tools-skills", "PATCH", {
          base: { tools: source.toolConfig ? { disabled: source.original } : null },
          changes: { tools: { disabled: next } },
        })
        return (saved) => !!saved.advanced && same([...(saved.advanced.original ?? [])].sort(), next)
      },
    })
  }
  const modes = { placeholder: "使用占位符", error: "返回错误", ocr: "OCR 提取文字" }
  if (view.rows.find((row) => row.id === "image")?.checked)
    list.push({
      id: "fallback",
      title: "图片回退方式",
      fields: [
        { key: "mode", label: "当模型不支持视觉输入时", options: options(modes), value: source.image ?? "placeholder" },
      ],
      review(v) {
        return "保存图片回退方式为「" + modes[v.mode as keyof typeof modes] + "」。"
      },
      async apply(v) {
        await post(base, section + "hooks", "PATCH", {
          base: { image_fallback: { mode: source.image ?? null } },
          changes: { image_fallback: { mode: v.mode } },
        })
        return (next) => next.advanced?.image === v.mode
      },
    })
  const schemes = ["http_proxy", "https_proxy"] as const
  const available = schemes.filter((key) => source[key] !== undefined)
  if (available.length) {
    const proxy = (v: Values) => {
      const changes = Object.fromEntries(
        available.filter((key) => v[key].trim() !== (source[key] ?? "")).map((key) => [key, v[key].trim()]),
      )
      ensure(Object.keys(changes).length, "请先修改代理地址。")
      ensure(
        Object.values(changes).every((url) => !url || safeEndpoint(url)),
        "请填写不含账号、密码或查询参数的 HTTP 或 HTTPS 代理地址。",
      )
      return {
        changes,
        base: Object.fromEntries(available.filter((k) => Object.hasOwn(changes, k)).map((k) => [k, source[k]])),
      }
    }
    list.push({
      id: "proxy",
      title: "网络代理",
      danger: true,
      fields: available.map((key) => ({
        key,
        label: key === "http_proxy" ? "HTTP 代理" : "HTTPS 代理",
        value: source[key] ?? "",
        placeholder: "留空不使用代理",
      })),
      review(v) {
        const { changes } = proxy(v)
        return (
          "更改 Bamboo 的网络代理，可能影响上游请求。\n" +
          Object.values(changes)
            .map((url) => url || "清空代理地址")
            .join("\n")
        )
      },
      async apply(v) {
        const body = proxy(v)
        await post(base, section + "core", "PATCH", body)
        return (next) =>
          !!next.advanced &&
          Object.entries(body.changes).every(
            ([key, value]) => (next.advanced?.[key as (typeof schemes)[number]] ?? "") === value,
          )
      },
    })
  }
  return list
}
