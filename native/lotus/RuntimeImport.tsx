import { cleanup, signal, Text, View } from "nsh"
import { pendingImports as pending } from "./PendingImports"
import { Input } from "nsh/base"
import { sendRequest } from "./BambooSession"
import { Button, Modal } from "./ui"
import { settingsField } from "./settingsStyle"
import { CatalogDialog } from "./CatalogDialog"
import type { Action, Values, Field } from "./CatalogActions"
import { SettingError, ensure } from "./ProviderAPI"
import {
  validateInput,
  validatePreview,
  validateOperation,
  validateOperationId,
  providerRefreshObserved,
} from "../../src/services/config/shareValidation"
import {
  emptyShareDecisions,
  type ShareChoice,
  type ShareDecisions,
  type ShareInput,
  type ShareOperation,
  type SharePreviewResponse,
  type ShareProviderPreview,
} from "../../src/shared/types/configShare"

type Row = {
  id: string
  label: string
  group: keyof ShareDecisions
  conflict: boolean
  provider?: ShareProviderPreview
}
type ImportForm = Omit<Action, "apply"> & { choices: (values: Values) => ShareDecisions }
function importForm(report: SharePreviewResponse): ImportForm {
  const data = report.preview
  const rows: Row[] = [
    ...data.providers.map((p) => ({
      id: p.id,
      group: "providers" as const,
      label: "提供方 · " + p.id + " · " + p.provider_type + (p.has_api_key ? " · 包含密钥" : ""),
      conflict: p.conflict,
      provider: p,
    })),
    ...data.env.map((e) => ({
      id: e.name,
      group: "env" as const,
      label: "变量 · " + e.name + (e.has_value ? " · 包含值" : ""),
      conflict: e.conflict,
    })),
    ...data.scenarios.map((s) => ({
      id: s.scenario,
      group: "scenarios" as const,
      label: "用途 · " + s.scenario + " · " + s.provider + " / " + s.model,
      conflict: s.conflict,
    })),
    ...data.subagent_models.map((s) => ({
      id: s.name,
      group: "subagent_models" as const,
      label: "子代理 · " + s.name + " · " + s.provider + " / " + s.model,
      conflict: s.conflict,
    })),
  ]
  ensure(
    rows.length > 0 && new Set(rows.map((r) => r.group + ":" + r.id)).size === rows.length,
    "分享码没有可导入的项目或存在重复标识。",
  )
  const fields: Field[] = []
  rows.forEach(({ provider: p, conflict, group, label }, i) => {
    const key = "choice-" + i
    const rename = group !== "scenarios" && p?.rename_allowed !== false
    fields.push({
      key,
      label: label + (conflict ? " · 已存在" : ""),
      value: conflict || p?.replace_allowed === false ? "skip" : "replace",
      options: [
        { value: "skip", label: "跳过" },
        ...(p?.replace_allowed === false ? [] : [{ value: "replace", label: conflict ? "覆盖" : "导入" }]),
        ...(rename ? [{ value: "rename", label: "以新名称导入" }] : []),
      ],
      hint: p
        ? "导入来源 " +
          (p.source_origin ?? "未指定") +
          " · 当前来源 " +
          (p.target_origin ?? "未知") +
          (p.credential_origin_risk ? "。覆盖后可能将保留的凭据或请求设置发送到新地址。" : "")
        : undefined,
    })
    if (rename) fields.push({ key: "name-" + i, label: "新名称", show: (v) => v[key] === "rename" })
  })
  function choices(v: Values) {
    const selection = emptyShareDecisions()
    let count = 0
    rows.forEach(({ id, group, provider: p }, i) => {
      const action = v["choice-" + i],
        target = v["name-" + i]?.trim()
      ensure(
        action === "skip" ||
          (action === "replace" && p?.replace_allowed !== false) ||
          (action === "rename" &&
            group !== "scenarios" &&
            p?.rename_allowed !== false &&
            target &&
            target.length <= 128 &&
            (group === "env" ? target.toLowerCase() !== id.toLowerCase() : target !== id)),
        "请检查导入选项和新名称。",
      )
      const entries: Record<string, ShareChoice> = selection[group] as Record<string, ShareChoice>
      entries[id] = action === "rename" ? { action, target } : { action }
      if (action !== "skip") count++
    })
    ensure(count, "请选择要导入的项目。")
    return selection
  }
  return {
    id: "import",
    title: "核对导入内容",
    action: "确认导入",
    danger: true,
    fields,
    choices,
    description: "共 " + rows.length + " 项，已默认跳过冲突项。" + (data.contains_secrets ? "分享码包含敏感值。" : ""),
    review(v) {
      choices(v)
      const selected = rows
        .map((row, i) => {
          const action = v["choice-" + i]
          if (action === "skip") return ""
          const p = row.provider
          return (
            row.label +
            (action === "rename" ? " → " + v["name-" + i].trim() : row.conflict ? "（覆盖）" : "（新增）") +
            (p?.source_origin ? " · " + p.source_origin : "") +
            (action === "replace" && p?.credential_origin_risk
              ? "\n警告：覆盖后，后续请求可能将现有凭据发送至 " + p.source_origin + "。"
              : "")
          )
        })
        .filter(Boolean)
      return "将写入当前 Bamboo，覆盖操作无法撤销。\n" + selected.join("\n")
    },
  }
}

// Keep only the operation id across tab changes. No share code, passphrase or credentials.
export function RuntimeImport(props: {
  base: string
  disabled: boolean
  onDirty?: (v: boolean) => void
  onWriting?: (v: boolean) => void
  onInvalidate?: () => void
  onSaved?: () => Promise<void>
  refresh: () => Promise<void>
}) {
  const base = props.base
  const busy = signal(false),
    open = signal(false),
    code = signal(""),
    pass = signal(""),
    message = signal(""),
    failure = signal(false)
  const form = signal<ImportForm | null>(null),
    waiting = signal(pending.has(base))
  let alive = true,
    report: SharePreviewResponse | undefined
  function reset() {
    code.set("")
    pass.set("")
    open.set(false)
    form.set(null)
    report = undefined
    props.onDirty?.(false)
  }
  cleanup(() => {
    alive = false
    report = undefined
    props.onDirty?.(false)
  })
  const blocked = () => busy() || props.disabled
  const input = (): ShareInput => ({ share_string: code().trim(), ...(pass() ? { passphrase: pass() } : {}) })
  async function call(path: string, body?: unknown, timeout = 30000) {
    ensure(alive)
    const response = await sendRequest(
      base + "/api/v1/bamboo/config/" + path,
      {
        method: body ? "POST" : "GET",
        headers: { "Cache-Control": "no-store", ...(body ? { "Content-Type": "application/json" } : {}) },
        ...(body ? { body: JSON.stringify(body) } : {}),
      },
      timeout,
    )
    if (response.status === 409) throw new SettingError("设置已更新，请重新预览。")
    if (!response.ok && [400, 401, 403, 413, 422, 429].includes(response.status))
      throw new SettingError("请检查分享码、口令和导入权限。")
    if (!response.ok) throw Error()
    return response.json()
  }
  async function preview() {
    if (blocked() || pending.has(base)) return
    busy.set(true)
    message.set("")
    try {
      validateInput(input())
      const result = validatePreview(await call("share/preview", input()))
      if (!alive) return
      ensure(!result.apply_blocked, "服务端已阻止导入，请检查自动身份验证及凭据存储配置。")
      const next = importForm(result)
      report = result
      open.set(false)
      form.set(next)
    } catch (e) {
      if (alive) message.set(e instanceof SettingError ? e.message : "无法预览，请检查分享码和加密口令。")
    } finally {
      if (alive) busy.set(false)
    }
  }
  async function observed(operation: ShareOperation) {
    const rev = operation.revisions
    if (!rev) return false
    for (let n = 0; n < 10 && alive; n++) {
      const value = await call("live-health", undefined, 2500)
      if (providerRefreshObserved(value, rev)) return true
      if (n < 9) await new Promise<void>((resolve) => setTimeout(resolve, 200))
    }
    return false
  }
  async function finish(values?: Values) {
    if (blocked()) return
    const choices = values ? form()?.choices(values) : undefined
    const id = choices ? crypto.randomUUID() : pending.get(base)
    if (!id || !!choices === pending.has(base)) return
    validateOperationId(id)
    busy.set(true)
    props.onWriting?.(true)
    failure.set(true)
    message.set("")
    try {
      let response: ShareOperation | undefined
      if (choices) {
        ensure(report && !report.apply_blocked)
        const body = {
          ...input(),
          operation_id: id,
          expected_revisions: report.expected_revisions,
          preview_token: report.preview_token,
          choices,
        }
        props.onInvalidate?.()
        pending.set(base, id)
        waiting.set(true)
        reset()
        try {
          response = validateOperation(await call("share/apply", body), id)
        } catch (error) {
          if (error instanceof SettingError && alive) {
            pending.delete(base)
            waiting.set(false)
            message.set(error.message)
            await props.onSaved?.()
            return
          }
        }
      }
      if (!response || response.state === "pending")
        response = validateOperation(await call("share/operations/" + id), id)
      if (!alive) return
      if (response.state === "not_found" || response.state === "pending") throw Error()
      if (response.state === "rejected") {
        pending.delete(base)
        waiting.set(false)
        await props.onSaved?.()
        message.set("导入已被拒绝，请核对后重新预览。")
        return
      }
      const ready = await observed(response).catch(() => false)
      if (!alive) return
      await props.refresh()
      if (!alive) return
      if (ready) {
        await props.onSaved?.()
        pending.delete(base)
        waiting.set(false)
      }
      if (!alive) return
      failure.set(!ready)
      message.set(ready ? "已导入并核对设置" : "已导入，但运行时状态尚未同步，请查询进度。")
    } catch {
      if (alive) message.set(pending.has(base) ? "导入结果未确认，请查询进度。" : "已提交导入，请刷新核对结果。")
    } finally {
      if (alive) {
        busy.set(false)
        props.onWriting?.(false)
      }
    }
  }
  return (
    <View class="gap-2">
      <View class="flex-row items-center gap-2">
        <Button
          compact
          id="runtime-preview"
          label={waiting() ? "查询进度" : "预览并导入"}
          disabled={blocked()}
          onPress={() => {
            if (waiting()) {
              void finish()
              return
            }
            message.set("")
            open.set(true)
          }}
        />
        <If when={!!message() && !open()}>
          <Text
            testID="runtime-import-status"
            class={"flex-1 text-sm " + (failure() ? "text-destructive" : "text-muted-foreground")}
          >
            {message()}
          </Text>
        </If>
      </View>
      <If when={open()}>
        <Modal
          title="预览配置"
          action="预览"
          cancel={() => {
            if (!busy()) {
              reset()
              message.set("")
            }
          }}
          confirm={() => void preview()}
          disabled={blocked() || !code().trim()}
        >
          <Text class="text-sm text-muted-foreground">
            将分享码和口令发往当前 Bamboo 以查看冲突。确认导入前不会写入配置。
          </Text>
          <Input
            testID="runtime-share"
            accessibilityLabel="分享码"
            masked
            readonly={busy()}
            class={settingsField}
            placeholder="BAMBOO-SHARE:1:…"
            value={code()}
            onChange={(e) => {
              code.set(e.value)
              props.onDirty?.(!!(code() || pass()))
            }}
          />
          <Input
            testID="runtime-pass"
            accessibilityLabel="分享口令"
            masked
            readonly={busy()}
            class={settingsField}
            placeholder="加密口令（如有）"
            value={pass()}
            onChange={(e) => {
              pass.set(e.value)
              props.onDirty?.(!!(code() || pass()))
            }}
          />
          <If when={!!message()}>
            <Text testID="runtime-preview-error" class="text-sm text-destructive">
              {message()}
            </Text>
          </If>
        </Modal>
      </If>
      <If when={!!form()}>
        <CatalogDialog
          action={form()!}
          busy={busy()}
          dirty={() => props.onDirty?.(true)}
          cancel={reset}
          submit={finish}
        />
      </If>
    </View>
  )
}
