import { cleanup, signal, View, Text, Clipboard, openUrl } from "nsh"
import { CatalogDialog } from "./CatalogDialog"
import { bool, post, same, type Action, type Field, type Values } from "./CatalogActions"
import { get } from "./CatalogService"
import { conflict, ensure, SettingError, unconfirmed } from "./ProviderAPI"
import { isMaskedSecret } from "../../src/lib/maskedSettingsValue"
import { settingsCard } from "./settingsStyle"
import { Button } from "./ui"
import { text } from "./preferences"

const states = {
  not_installed: "tailscale_not_installed",
  unavailable: "tailscale_unavailable",
  disconnected: "tailscale_disconnected",
  login_required: "tailscale_login_required",
  device_approval_required: "tailscale_device_approval",
  password_required: "tailscale_password_required",
  https_required: "tailscale_https_required",
  ready: "tailscale_ready",
  starting: "tailscale_starting",
  active: "tailscale_active",
  port_in_use: "tailscale_port_in_use",
  tailnet_changed: "tailscale_network_changed",
  serve_failed: "tailscale_serve_failed",
} as const
type State = keyof typeof states
type Access = { enabled: boolean; local: boolean; revision: number }
type Tailscale = { state: State; enabled: boolean; tailnet?: string; access?: string; account?: string }
type Command = Omit<Action, "apply"> & { apply: (v: Values) => Promise<string> }
const accessPath = "bamboo/access/status"
const tailPath = "bamboo/tailscale"
export function trustedLink(value: unknown, account = false) {
  if (typeof value !== "string" || /[\s\\]/.test(value)) return
  try {
    const url = new URL(value)
    if (url.protocol !== "https:" || url.username || url.password) return
    if (account && url.hostname === "login.tailscale.com" && !url.port) return url.href
    if (
      !account &&
      url.hostname.endsWith(".ts.net") &&
      ["", "8443", "10000"].includes(url.port) &&
      url.pathname === "/" &&
      !url.search &&
      !url.hash
    )
      return url.href
  } catch {
    return
  }
}
function tail(data: Record<string, unknown>): Tailscale {
  ensure(typeof data.state === "string" && Object.hasOwn(states, data.state) && typeof data.enabled === "boolean")
  return {
    state: data.state as State,
    enabled: data.enabled,
    tailnet: typeof data.tailnet === "string" ? data.tailnet : undefined,
    access: data.state === "active" ? trustedLink(data.url) : undefined,
    account: ["login_required", "device_approval_required"].includes(data.state)
      ? trustedLink(data.action_url, true)
      : undefined,
  }
}
async function access(base: string): Promise<Access> {
  const result = await get(base, accessPath)
  ensure(
    typeof result.password_enabled === "boolean" &&
      typeof result.local_bypass === "boolean" &&
      typeof result.revision === "number" &&
      Number.isSafeInteger(result.revision) &&
      result.revision >= 0,
  )
  ensure(!result.status || result.status === "healthy" || result.status === "missing")
  return { enabled: result.password_enabled, local: result.local_bypass, revision: result.revision }
}
function passwordChange(base: string, before: Access, disable: boolean, active: () => boolean): Command {
  const needs = before.enabled && !before.local
  const fields: Field[] = needs ? [{ key: "current", label: "当前密码", masked: true }] : []
  if (!disable)
    fields.push(
      { key: "password", label: "新密码", masked: true, hint: "至少 4 个字符" },
      { key: "repeat", label: "确认密码", masked: true },
    )
  const title = disable ? "禁用访问密码" : before.enabled ? "修改访问密码" : "设置访问密码"
  return {
    id: disable ? "disable" : "password",
    title,
    action: disable ? "确认禁用" : "确认保存",
    fields,
    danger: true,
    review(v) {
      ensure(!needs || v.current.trim(), "请输入当前密码。")
      if (!disable) {
        ensure([...v.password.trim()].length >= 4 && !isMaskedSecret(v.password), "请填写至少 4 个字符的新密码。")
        ensure(v.password.trim() === v.repeat.trim(), "两次密码输入不一致。")
      }
      return (
        (disable ? "禁用访问密码后，将移除当前的密码验证保护。" : "保存新密码后，其他客户端可能需要重新登录。") +
        "\n目标 Bamboo  " +
        base
      )
    },
    async apply(v) {
      const latest = await access(base)
      ensure(active() && same(latest, before), conflict)
      const result = await post(base, "bamboo/access/password", "POST", {
        expected_revision: before.revision,
        ...(needs ? { current_password: v.current.trim() } : {}),
        ...(disable ? { action: "clear" } : { new_password: v.password.trim() }),
      })
      ensure(result.success === true && result.password_enabled === !disable && active(), unconfirmed)
      const saved = await access(base)
      ensure(
        saved.enabled === !disable && saved.revision >= before.revision && saved.revision === result.revision,
        unconfirmed,
      )
      return disable ? "访问密码已禁用。" : "访问密码已更新，如连接失效请重新验证。"
    },
  }
}
const cleanupModes = { empty: "空会话", children: "子会话", all: "全部会话" } as const
function maintenance(base: string, notify: (ids?: string[]) => Promise<void>, allowed: () => boolean): Command {
  return {
    id: "cleanup",
    title: "批量清理会话",
    action: "确认删除",
    danger: true,
    fields: [
      {
        key: "mode",
        label: "清理范围",
        value: "empty",
        options: Object.entries(cleanupModes).map(([value, label]) => ({ value, label })),
      },
      bool("pinned", "保留置顶会话", true),
      { key: "confirm", label: "输入 DELETE 确认永久删除", show: (v) => v.mode === "all" || v.pinned === "no" },
    ],
    review(v) {
      ensure(
        Object.hasOwn(cleanupModes, v.mode) && ((v.mode !== "all" && v.pinned === "yes") || v.confirm === "DELETE"),
        "请核对范围并输入 DELETE。",
      )
      return (
        "将从 " +
        base +
        " 永久删除" +
        cleanupModes[v.mode as keyof typeof cleanupModes] +
        (v.pinned === "yes" ? "，保留置顶会话。" : "，包括匹配的置顶会话。") +
        "此操作无法撤销。"
      )
    },
    async apply(v) {
      ensure(allowed())
      let count: number | undefined, deleted: string[] | undefined
      try {
        const response = await post(
          base,
          "sessions/cleanup",
          "POST",
          { mode: v.mode, keep_pinned: v.pinned === "yes" },
          120000,
        )
        ensure(
          typeof response.deleted_count === "number" &&
            Array.isArray(response.deleted_session_ids) &&
            response.deleted_session_ids.length === response.deleted_count &&
            response.deleted_session_ids.every((id) => typeof id === "string"),
          unconfirmed,
        )
        count = response.deleted_count
        deleted = response.deleted_session_ids as string[]
      } finally {
        if (allowed()) await notify(deleted)
      }
      return "已删除 " + count + " 个会话。"
    },
  }
}
export function RuntimeAccess(props: {
  base: string
  disabled: boolean
  advanced?: boolean
  onSessionsChanged?: (ids?: string[]) => Promise<void>
  onDirty?: (v: boolean) => void
  onWriting?: (v: boolean) => void
}) {
  const { base } = props
  let alive = true
  const active = () => alive && base === props.base
  const accessState = signal<Access | null>(null),
    network = signal<Tailscale | null>(null),
    loaded = signal(false)
  const busy = signal(false),
    message = signal(""),
    failed = signal(false),
    command = signal<Command | null>(null)
  const disabled = () => props.disabled || busy()
  let timer: ReturnType<typeof setTimeout> | undefined
  async function poll(before: Tailscale, remaining: number) {
    if (!active() || network() !== before || disabled() || command()) return
    const next = await get(base, tailPath)
      .then(tail)
      .catch(() => null)
    if (!active() || network() !== before || disabled() || command() || !next) return
    if (next.state === "login_required" && !next.account && before.state === "login_required")
      next.account = before.account
    network.set(next)
    follow(remaining - 1)
  }
  function follow(remaining = 30) {
    if (timer !== undefined) clearTimeout(timer)
    const state = network()
    if (state && remaining > 0 && (state.state === "starting" || state.account))
      timer = setTimeout(() => void poll(state, remaining), 2000)
  }
  cleanup(() => {
    alive = false
    if (timer !== undefined) clearTimeout(timer)
    if (command()) props.onDirty?.(false)
  })
  async function inspect() {
    const [password, tailscale] = await Promise.all([
      access(base).catch(() => null),
      get(base, tailPath)
        .then(tail)
        .catch(() => null),
    ])
    if (!active()) return
    accessState.set(password)
    const previous = network()
    network.set(
      tailscale?.state === "login_required" && !tailscale.account && previous?.state === "login_required"
        ? { ...tailscale, account: previous.account }
        : tailscale,
    )
    loaded.set(true)
    follow()
  }
  async function refresh() {
    if (disabled()) return
    busy.set(true)
    message.set("")
    try {
      await inspect()
    } finally {
      if (active()) busy.set(false)
    }
  }
  function close() {
    if (busy()) return
    command.set(null)
    props.onDirty?.(false)
  }
  async function confirm(v: Values) {
    const task = command()
    if (!task || disabled()) return
    busy.set(true)
    props.onWriting?.(true)
    message.set("")
    failed.set(false)
    try {
      const notice = await task.apply(v)
      if (active()) message.set(notice)
    } catch (error) {
      if (active()) {
        failed.set(true)
        message.set(error instanceof SettingError ? error.message : "未能确认操作结果，请先刷新核对。")
      }
    } finally {
      if (active()) {
        if (task.id !== "cleanup" && task.id !== "tail") await inspect()
        if (active()) {
          busy.set(false)
          close()
          props.onWriting?.(false)
        }
      }
    }
  }
  const tailActions = (state: Tailscale) => {
    const result: Array<["connect" | "enable" | "disable", string]> = []
    if (["disconnected", "login_required"].includes(state.state)) result.push(["connect", "连接"])
    if (["ready", "serve_failed"].includes(state.state)) result.push(["enable", "启用访问"])
    if (state.enabled) result.push(["disable", "禁用访问"])
    return result
  }
  function changeTail(action: "connect" | "enable" | "disable", label: string) {
    const before = network()
    if (!before) return
    command.set({
      id: "tail",
      fields: [],
      title: label + " Tailscale",
      danger: true,
      action: label,
      review: () =>
        (action === "enable"
          ? "将允许该 Tailscale 网络中的授权设备通过 HTTPS 访问 Bamboo。"
          : action === "disable"
            ? "将关闭此主机的 Tailscale 访问，可能中断当前连接。"
            : "将在 Bamboo 主机连接 Tailscale 网络，后续可能需要授权。") +
        "\n" +
        base +
        " · " +
        (before.tailnet ?? ""),
      async apply() {
        const fresh = tail(await get(base, tailPath))
        ensure(
          active() &&
            fresh.state === before.state &&
            fresh.enabled === before.enabled &&
            fresh.tailnet === before.tailnet,
          conflict,
        )
        const result = tail(await post(base, tailPath, "POST", { action }, 25000))
        ensure(active(), unconfirmed)
        network.set(result)
        follow()
        return text(states[result.state])
      },
    })
  }
  async function external(link: string, copy: boolean) {
    try {
      if (copy) {
        const receipt = await Clipboard.writeText(link)
        ensure(receipt !== "failed")
        if (active()) message.set(receipt === "written" ? "已复制访问地址" : "已请求复制访问地址")
      } else ensure((await openUrl(link)).opened)
      if (active()) failed.set(false)
    } catch {
      if (active()) {
        message.set("操作未完成，请重试。")
        failed.set(true)
      }
    }
  }
  return (
    <View class={settingsCard + " gap-3 p-4"}>
      <View class="flex-row items-center gap-2">
        <Text class="flex-1 text-sm font-semibold text-foreground">访问与维护</Text>
        <Button
          id="system-access"
          compact
          label={busy() ? "处理中…" : loaded() ? "刷新状态" : "检查访问设置"}
          disabled={disabled()}
          onPress={() => void refresh()}
        />
      </View>
      <If when={loaded()}>
        <Text class="text-sm text-muted-foreground">
          {"访问密码 · " + (!accessState() ? "当前不可修改" : accessState()?.enabled ? "已启用" : "未启用")}
        </Text>
        <If when={!!accessState()}>
          <View class="flex-row flex-wrap gap-2">
            <Button
              id="access-password"
              compact
              label={accessState()?.enabled ? "修改密码" : "设置密码"}
              disabled={disabled()}
              onPress={() => command.set(passwordChange(base, accessState()!, false, active))}
            />
            <If when={accessState()?.enabled}>
              <Button
                id="access-disable"
                compact
                label="禁用密码"
                disabled={disabled()}
                onPress={() => command.set(passwordChange(base, accessState()!, true, active))}
              />
            </If>
          </View>
        </If>
        <If when={!!network()}>
          <Text class="text-sm text-foreground">
            {"Tailscale · " + (network() ? text(states[network()!.state]) : "")}
          </Text>
          <If when={network()?.access}>
            <Text class="text-xs text-muted-foreground">{network()?.access}</Text>
          </If>
          <View class="flex-row flex-wrap gap-2">
            <Each of={network() ? tailActions(network()!) : []} key={(entry) => entry[0]}>
              {(entry) => (
                <Button
                  compact
                  id={"tailscale-" + entry()[0]}
                  label={entry()[1]}
                  disabled={disabled()}
                  onPress={() => changeTail(entry()[0], entry()[1])}
                />
              )}
            </Each>
            <If when={!!network()?.account}>
              <Button
                compact
                id="tailscale-login"
                label="打开授权页面"
                disabled={disabled()}
                onPress={() => void external(network()!.account!, false)}
              />
            </If>
            <If when={!!network()?.access}>
              <Button
                compact
                id="tailscale-copy"
                label="复制访问地址"
                disabled={disabled()}
                onPress={() => void external(network()!.access!, true)}
              />
            </If>
          </View>
        </If>
      </If>
      <If when={props.advanced && !!props.onSessionsChanged}>
        <View class="flex-row">
          <Button
            id="session-cleanup"
            label="批量清理会话"
            compact
            disabled={disabled()}
            onPress={() => command.set(maintenance(base, props.onSessionsChanged!, () => active() && !!props.advanced))}
          />
        </View>
      </If>
      <If when={!!message()}>
        <Text testID="access-result" class={failed() ? "text-sm text-destructive" : "text-sm text-muted-foreground"}>
          {message()}
        </Text>
      </If>
      <If when={!!command()}>
        <CatalogDialog
          action={command()!}
          busy={busy()}
          submit={confirm}
          dirty={(v) => props.onDirty?.(v)}
          cancel={close}
        />
      </If>
    </View>
  )
}
