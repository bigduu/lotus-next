import { MetricsDashboard, MetricRange, MetricSession } from "./MetricsDashboard"
import { SettingError } from "./ProviderAPI"
import { advancedCommands } from "./RuntimeAdvanced"
import type { Conversation } from "./conversation"
import { CurrentSession } from "./RuntimeMaintenance"
import { ProjectScan } from "./RuntimeScan"
import { RuntimeAccess } from "./RuntimeAccess"
import { channelCommands } from "./RuntimeChannels"
import { fabricCommands, type RuntimeCommand } from "./RuntimeFabric"
import { CatalogDialog } from "./CatalogDialog"
import type { Values } from "./CatalogActions"
import { RuntimeImport } from "./RuntimeImport"
import { settingsCard, settingsField } from "./settingsStyle"
import {
  appInfo,
  Clipboard,
  Notifications,
  cleanup,
  computed,
  lifecycle,
  platform,
  signal,
  untracked,
  windowSize,
  Text,
  View,
} from "nsh"
import { Input, Switch } from "nsh/base"
import { SelectField } from "./SelectField"
import { Button, Modal } from "./ui"
import { contextConfirmed, runtimeService, strategies, type Line, type Snapshot } from "./RuntimeService"
import { focusRing } from "./theme"

interface Props {
  chat?: Conversation
  advanced?: boolean
  onSessionsChanged?: (ids?: string[]) => Promise<void>
  tab: string
  base: string
  owner: boolean
  supportsStateFirst?: boolean
  onWriting?: (v: boolean) => void
  onInvalidate?: () => void
  onSaved?: () => Promise<void>
  onDirty?: (changed: boolean) => void
}

const descriptions: Record<string, string> = {
  notifications: "选择 Bamboo 需要提醒你的事件。",
  system: "管理当前 Bamboo 的运行参数。",
  env: "变量值始终隐藏。替换后，后续启动的进程将使用新值。",
  clusters: "管理节点与集群。",
  "config-share": "选择要分享的配置。仅导出提供商设置和变量名，不包含地址、密钥或变量值。",
  metrics: "查看聊天及转发用量。会话列表最多显示 100 条。",
}

function LocalNotifications() {
  const permission = signal(""),
    message = signal(""),
    checking = signal(false)
  const labels: Record<string, string> = {
    default: "尚未请求权限",
    granted: "已允许",
    denied: "已拒绝，请到系统设置中允许通知",
    unavailable: "当前构建不支持系统通知",
  }
  let alive = true
  cleanup(() => {
    alive = false
  })
  async function inspect(request = false) {
    if (checking()) return
    checking.set(true)
    message.set("")
    try {
      const value = await (request ? Notifications.requestPermission() : Notifications.permission())
      if (alive) permission.set(value)
    } catch {
      if (alive) permission.set("unavailable")
    } finally {
      if (alive) checking.set(false)
    }
  }
  async function test() {
    if (checking()) return
    checking.set(true)
    try {
      const ok = await Notifications.show({
        id: "lotus-settings-test",
        title: "Lotus 测试通知",
        body: "本机通知已启用。",
      })
      if (alive) message.set(ok ? "已提交测试通知" : "系统未接受测试通知")
    } catch {
      if (alive) message.set("测试通知发送失败")
    } finally {
      if (alive) checking.set(false)
    }
  }
  untracked(() => void inspect())
  return (
    <View class={settingsCard + " gap-2 p-4"}>
      <View class="flex-row items-center gap-2">
        <View class="min-w-0 flex-1 gap-1">
          <Text class="text-sm font-medium text-foreground">本机通知</Text>
          <Text class="text-xs text-muted-foreground">{labels[permission()] || "正在读取权限…"}</Text>
        </View>
        <If when={permission() === "granted"}>
          <Button id="runtime-notify-test" compact disabled={checking()} label="测试通知" onPress={() => void test()} />
        </If>
        <If when={permission() === "default"}>
          <Button
            id="runtime-notify-enable"
            compact
            disabled={checking()}
            label="允许通知"
            onPress={() => void inspect(true)}
          />
        </If>
        <Button
          id="runtime-notify-refresh"
          compact
          disabled={checking()}
          label="检查权限"
          onPress={() => void inspect()}
        />
      </View>
      <If when={message()}>
        <Text class="text-xs text-muted-foreground">{message()}</Text>
      </If>
    </View>
  )
}

function Toggle(props: {
  id: string
  label: string
  value: boolean
  disabled: boolean
  change: (value: boolean) => void
}) {
  return (
    <Switch
      testID={props.id}
      accessibilityLabel={props.label}
      checked={props.value}
      disabled={props.disabled}
      trackClass="h-5 w-9 justify-center rounded-full bg-input p-0.5 checked:bg-primary disabled:opacity-50"
      thumbClass="size-4 rounded-full bg-background checked:translate-x-4"
      focusStyle={focusRing()}
      onChange={(e) => props.change(e.checked)}
    />
  )
}

type DialogAction = "add" | "replace" | "remove" | "export" | "setting" | "number"
const dialogTitle = {
  setting: "确认修改",
  number: "修改运行参数",
  add: "添加环境变量",
  replace: "替换变量值",
  remove: "删除环境变量",
  export: "复制分享码",
}

function Remote(props: Props) {
  const { tab, base } = props
  let alive = true
  const service = runtimeService(
    base,
    () => alive && props.owner && props.base === base && props.tab === tab,
    props.supportsStateFirst,
  )
  const choices = strategies.filter((option) => option.value !== "state_first" || props.supportsStateFirst)
  const busy = signal(false),
    message = signal(""),
    failed = signal(false),
    days = signal("7"),
    custom = signal<{ days: number; end: string } | null>(null),
    inspected = signal("")
  const snapshot = signal<Snapshot>({ rows: [] })
  function maintenanceWriting(value: boolean) {
    busy.set(value)
    props.onWriting?.(value)
  }
  const currentStrategy = () => snapshot().effectiveStrategy ?? snapshot().context?.strategy ?? "retrieval_window"
  const filter = signal(""),
    query = signal(""),
    picked = signal<string[]>([]),
    page = signal(1)
  const active = signal<Line | null>(null),
    pending = signal<string | boolean>(false)
  const dialog = signal<DialogAction | null>(null),
    name = signal(""),
    value = signal(""),
    secret = signal(true),
    command = signal<RuntimeCommand | null>(null),
    issue = signal("")
  const compact = () => windowSize().width < 850
  const options = computed(() => [
    { value: "", label: "全部分类" },
    ...Array.from(new Set(snapshot().rows.map((r) => r.kind))).map((kind) => ({ value: kind, label: kind })),
  ])
  const matching = computed(() =>
    snapshot().rows.filter(
      (r) =>
        (!filter() || filter() === r.kind) &&
        [r.name, r.kind, r.detail].join(" ").toLowerCase().includes(query().trim().toLowerCase()),
    ),
  )
  const showDashboard = () => tab === "metrics" && !filter() && !query().trim()
  const visible = computed(() => (showDashboard() ? [] : matching().slice(0, page() * 32)))
  const canEdit = () => snapshot().revision !== undefined && !busy()
  cleanup(() => {
    alive = false
    if (dialog() || command()) props.onDirty?.(false)
    value.set("")
  })
  function close() {
    if (busy()) return
    dialog.set(null)
    value.set("")
    props.onDirty?.(false)
  }
  function edit(mode: DialogAction, row?: Line) {
    if (busy() || dialog()) return
    issue.set("")
    active.set(row || null)
    name.set(row?.name || "")
    secret.set(row?.kind !== "普通变量")
    value.set(mode === "number" && row?.numeric != null ? String(row.numeric) : "")
    dialog.set(mode)
    if (["number", "setting", "add", "replace"].includes(mode)) props.onDirty?.(true)
  }
  async function run(write?: () => Promise<unknown>, verified?: (next: Snapshot) => boolean) {
    if (!alive || busy()) return
    busy.set(true)
    failed.set(false)
    message.set("")
    issue.set("")
    let submitted = false
    try {
      if (write) {
        props.onWriting?.(true)
        await write()
        if (!alive) return
        submitted = true
        value.set("")
        dialog.set(null)
        props.onDirty?.(false)
      }
      const next = await service.load(tab, custom()?.days ?? Number(days()), custom()?.end)
      if (!alive) return
      snapshot.set(next)
      if (!next.rows.some((r) => r.kind === filter())) filter.set("")
      picked.set(picked().filter((id) => next.rows.some((r) => r.id === id)))
      if (verified && !verified(next)) throw Error()
      if (write) message.set("更改已保存")
    } catch (e) {
      if (!alive) return
      const error =
        e instanceof SettingError
          ? e.message
          : e instanceof Error && e.message === "conflict"
            ? "设置已被修改，请刷新后重试"
            : write
              ? "未能确认更改，请刷新后核对"
              : "读取失败，请检查 Bamboo 连接后重试"
      if (dialog() && !submitted) issue.set(error)
      else {
        failed.set(true)
        message.set(error)
      }
    } finally {
      if (alive) {
        busy.set(false)
        if (write) props.onWriting?.(false)
      }
    }
  }
  async function submitCommand(values: Values) {
    const task = command()
    if (!task || busy() || !alive) return
    let verify: (next: Snapshot) => boolean = () => false
    await run(
      async () => {
        try {
          verify = await task.apply(values)
        } finally {
          if (alive) {
            command.set(null)
            props.onDirty?.(false)
          }
        }
      },
      (next) => verify(next),
    )
    if (alive && failed()) snapshot.set({ rows: [] })
    else if (alive && task.notice) message.set(task.notice)
  }
  function range(next: string, date?: { days: number; end: string }) {
    if (busy() || (next === days() && !date)) return
    custom.set(date ?? null)
    inspected.set("")
    days.set(next)
    page.set(1)
    snapshot.set({ rows: [] })
    void run()
  }
  if (tab === "metrics") {
    const timer = setInterval(() => {
      if (alive && !busy() && !inspected() && lifecycle() === "active") void run()
    }, 30000)
    cleanup(() => clearInterval(timer))
  }
  untracked(() => void run())
  function set(id: string, next: string | boolean) {
    if (busy()) return
    const row = snapshot().rows.find((r) => r.id === id)
    if (!row) return
    pending.set(next)
    edit("setting", row)
  }
  function saveSetting(id: string, next: string | boolean) {
    const source = snapshot()
    void run(
      () => service.setting(source, id, next),
      (s) =>
        id === "context"
          ? contextConfirmed(source, s, String(next))
          : s.rows.find((r) => r.id === id)?.checked === next,
    )
  }
  function select(id: string, wanted: boolean) {
    picked.set(wanted ? [...picked(), id] : picked().filter((k) => k !== id))
  }
  async function shareAction() {
    busy.set(true)
    issue.set("")
    try {
      const code = await service.exportShare(picked())
      if (!alive) return
      const receipt = await Clipboard.writeText(code)
      if (!alive) return
      if (receipt === "failed") throw Error()
      dialog.set(null)
      failed.set(false)
      message.set(receipt === "written" ? "分享码已复制" : "已请求复制分享码")
    } catch {
      if (alive) issue.set("无法安全导出或复制分享码，请刷新后重试。")
    } finally {
      if (alive) busy.set(false)
    }
  }
  function validation() {
    const key = name().trim()
    if (dialog() === "number") {
      const minimum = active()?.id === "auto_dream_interval_secs" ? 60 : 1
      const draft = value().trim()
      if (!draft && active()?.kind !== "子代理") return "请输入数值"
      if (draft && (!/^\d+$/.test(draft) || !Number.isSafeInteger(Number(draft)) || Number(draft) < minimum))
        return "请填写不小于 " + minimum + " 的整数"
      if ((draft ? Number(draft) : null) === active()?.numeric) return "请修改当前值"
    }
    if (dialog() === "remove" && !/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) return "此变量名无法安全删除"
    if (dialog() === "add" && snapshot().rows.some((r) => r.name === key)) return "变量名已存在，请选择替换"
    if (dialog() === "add" || dialog() === "replace") {
      if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) return "请输入有效的环境变量名称"
      if (!value().trim() || /^[*.]+$/.test(value().trim()) || value().includes("\0")) return "请输入新的变量值"
    }
    return ""
  }
  function submit() {
    if (busy() || validation() || !dialog()) return
    if (dialog() === "export") {
      void shareAction()
      return
    }
    if (dialog() === "setting") {
      saveSetting(active()!.id, pending())
      return
    }
    if (dialog() === "number") {
      const id = active()!.id,
        next = value().trim() ? Number(value()) : null
      const source = snapshot()
      void run(
        () => service.limit(source, id, next),
        (s) => s.rows.find((r) => r.id === id)?.numeric === next,
      )
      return
    }
    const isSecret = secret()
    const rev = snapshot().revision,
      key = name().trim()
    if (rev === undefined) return
    if (dialog() === "remove")
      void run(
        () => service.remove(rev, key),
        (s) => s.revision !== rev && !s.rows.some((r) => r.id === key),
      )
    else
      void run(
        () => service.variable(rev, key, value(), isSecret),
        (s) =>
          s.revision !== rev &&
          s.rows.some((r) => r.id === key && r.detail === "已设置" && r.kind === (isSecret ? "密钥" : "普通变量")),
      )
  }
  return (
    <View class="gap-3">
      <View class="flex-row items-center gap-2">
        <Text class="min-w-0 flex-1 text-sm text-muted-foreground">{descriptions[tab]}</Text>
        <Button
          id="runtime-refresh"
          compact
          label={busy() ? "请稍候…" : "刷新"}
          disabled={busy()}
          onPress={() => void run()}
        />
        <If when={tab === "env"}>
          <Button
            id="runtime-add"
            compact
            variant="primary"
            label="添加变量"
            disabled={!canEdit()}
            onPress={() => edit("add")}
          />
        </If>
        <If when={tab === "config-share"}>
          <Button
            id="runtime-copy"
            variant="primary"
            compact
            label={"导出 (" + picked().length + ")"}
            disabled={busy() || !picked().length}
            onPress={() => edit("export")}
          />
        </If>
      </View>
      <If when={tab === "system"}>
        <View class="flex-row flex-wrap gap-2">
          <Each of={advancedCommands(base, snapshot(), () => alive)} key={(a) => a.id}>
            {(a) => (
              <Button
                compact
                id={"system-" + a().id}
                label={a().title}
                disabled={busy()}
                onPress={() => command.set(a())}
              />
            )}
          </Each>
        </View>
        <If
          when={
            typeof snapshot().advanced?.features.ticket_mutation === "boolean" &&
            typeof snapshot().advanced?.features.ticket_dispatch === "boolean"
          }
        >
          <ProjectScan base={base} disabled={busy()} writing={maintenanceWriting} />
        </If>
        <If when={!!props.chat}>
          <CurrentSession chat={props.chat!} base={base} disabled={busy()} writing={maintenanceWriting} />
        </If>
        <RuntimeAccess
          base={base}
          disabled={busy()}
          advanced={props.advanced}
          onSessionsChanged={props.onSessionsChanged}
          onDirty={props.onDirty}
          onWriting={props.onWriting}
        />
      </If>
      <If when={tab === "notifications" && !!snapshot().channels}>
        <View class="flex-row flex-wrap gap-2">
          <Each of={channelCommands(base, snapshot().channels, () => alive)} key={(a) => a.id}>
            {(a) => (
              <Button
                id={"runtime-channel-" + a().id}
                label={a().title}
                compact
                disabled={busy()}
                onPress={() => command.set(a())}
              />
            )}
          </Each>
        </View>
      </If>
      <If when={tab === "clusters"}>
        <View class="flex-row flex-wrap gap-2">
          <Each of={fabricCommands(base, snapshot())} key={(a) => a.id}>
            {(a) => (
              <Button
                id={a().id === "new-cluster" ? "runtime-create" : "runtime-node-add"}
                variant="primary"
                label={a().title}
                compact
                disabled={!canEdit()}
                onPress={() => command.set(a())}
              />
            )}
          </Each>
        </View>
      </If>
      <If when={tab === "config-share"}>
        <RuntimeImport
          base={base}
          disabled={busy()}
          refresh={() => run()}
          onWriting={props.onWriting}
          onDirty={props.onDirty}
          onInvalidate={props.onInvalidate}
          onSaved={props.onSaved}
        />
      </If>
      <View class={compact() ? "gap-2" : "flex-row items-center gap-2"}>
        <Input
          testID="runtime-query"
          accessibilityLabel="搜索当前设置"
          placeholder={tab === "metrics" ? "搜索模型、会话或日期" : "搜索当前设置"}
          value={query()}
          onChange={(e) => {
            query.set(e.value)
            page.set(1)
          }}
          class={
            compact()
              ? "h-9 rounded-lg border border-input bg-background px-3 text-sm text-foreground"
              : "h-9 min-w-0 flex-1 rounded-lg border border-input bg-background px-3 text-sm text-foreground"
          }
        />
        <SelectField
          id="runtime-filter"
          label="分类"
          width={compact() ? undefined : 142}
          options={options()}
          value={filter()}
          onChange={(v) => {
            filter.set(v)
            page.set(1)
          }}
        />
        <If when={tab === "metrics"}>
          <SelectField
            id="runtime-period"
            label="时间范围"
            width={compact() ? undefined : 128}
            options={[
              { value: "1", label: "今天 (UTC)" },
              ...["7", "30", "90"].map((value) => ({ value, label: "最近 " + value + " 天" })),
              ...(custom() ? [{ value: "custom", label: "自定义日期" }] : []),
            ]}
            value={days()}
            disabled={busy()}
            onChange={(v) => range(v)}
          />
        </If>
      </View>
      <If when={tab === "metrics"}>
        <MetricRange
          days={custom()?.days ?? Number(days())}
          end={custom()?.end}
          busy={busy()}
          apply={(v) => range("custom", v)}
        />
        <If when={!!inspected()}>
          <MetricSession id={inspected()} read={service.sessionDetail} close={() => inspected.set("")} />
        </If>
      </If>
      <If when={message()}>
        <Text testID="runtime-message" class={failed() ? "text-sm text-destructive" : "text-sm text-muted-foreground"}>
          {message()}
        </Text>
      </If>
      <If when={snapshot().warning}>
        <Text class="text-xs text-muted-foreground">{snapshot().warning}</Text>
      </If>
      <If when={snapshot().stats}>
        <Text class="text-base font-medium text-foreground">{snapshot().stats}</Text>
      </If>
      <If when={!!snapshot().metrics && showDashboard()}>
        <MetricsDashboard
          data={snapshot().metrics!}
          rows={snapshot().rows}
          sweep={service.sweep}
          inspect={inspected.set}
        />
      </If>
      <If when={!matching().length && !failed() && !(showDashboard() && snapshot().metrics)}>
        <View class="items-center rounded-xl border border-border p-6">
          <Text class="text-sm text-muted-foreground">
            {busy()
              ? "正在读取…"
              : query() || filter()
                ? "没有匹配的结果"
                : tab === "clusters"
                  ? "尚未配置节点或集群"
                  : tab === "env"
                    ? "尚未添加环境变量"
                    : "暂无数据"}
          </Text>
        </View>
      </If>
      <Each of={Array.from(new Set(visible().map((r) => r.kind)))} key={(kind) => kind}>
        {(kind) => (
          <View class={settingsCard + " gap-2 p-4"}>
            <Text class="text-xs font-medium text-muted-foreground">{kind()}</Text>
            <Each of={visible().filter((r) => r.kind === kind())} key={(r) => r.id}>
              {(row) => (
                <View class={tab === "clusters" ? "gap-2 py-1.5" : "flex-row items-center gap-2 py-1.5"}>
                  <View class="min-w-0 flex-1 gap-1">
                    <Text class="text-sm font-medium text-foreground">{row().name}</Text>
                    <If when={row().detail}>
                      <Text class="text-xs text-muted-foreground">{row().detail}</Text>
                    </If>
                  </View>
                  <If when={tab === "clusters"}>
                    <View class="flex-row flex-wrap gap-2">
                      <Each of={fabricCommands(base, snapshot(), row())} key={(a) => a.id}>
                        {(a) => (
                          <Button
                            compact
                            id={"runtime-" + a().id + "-" + row().id}
                            label={a().title}
                            disabled={!canEdit()}
                            onPress={() => command.set(a())}
                          />
                        )}
                      </Each>
                    </View>
                  </If>
                  <If when={tab === "metrics" && row().kind === "会话"}>
                    <Button
                      compact
                      id={"session-detail-" + row().id}
                      label="详情"
                      onPress={() => inspected.set(row().id.slice(2))}
                    />
                  </If>
                  <If when={row().id === "context" && tab === "system"}>
                    <SelectField
                      id="runtime-strategy"
                      label="上下文管理策略"
                      value={choices.find((choice) => choice.value === currentStrategy())?.value ?? ""}
                      placeholder="当前策略不受支持"
                      disabled={busy()}
                      width={154}
                      options={choices}
                      onChange={(v) => set("context", v)}
                    />
                  </If>
                  <If when={row().checked !== undefined || row().pick}>
                    <Toggle
                      id={"runtime-" + row().id}
                      label={row().name}
                      value={row().pick ? picked().includes(row().id) : !!row().checked}
                      disabled={
                        busy() || (tab === "notifications" && row().id !== "enabled" && !snapshot().prefs?.enabled)
                      }
                      change={(v) => (row().pick ? select(row().id, v) : set(row().id, v))}
                    />
                  </If>
                  <If when={row().numeric !== undefined}>
                    <Button
                      id={"runtime-number-" + row().id}
                      compact
                      label="修改"
                      disabled={busy()}
                      onPress={() => edit("number", row())}
                    />
                  </If>
                  <If when={tab === "env"}>
                    <Button
                      id={"runtime-edit-" + row().id}
                      label="替换"
                      compact
                      disabled={!canEdit()}
                      onPress={() => edit("replace", row())}
                    />
                    <Button
                      id={"runtime-delete-" + row().id}
                      label="删除"
                      compact
                      disabled={!canEdit()}
                      onPress={() => edit("remove", row())}
                    />
                  </If>
                </View>
              )}
            </Each>
          </View>
        )}
      </Each>
      <If when={!showDashboard() && matching().length > visible().length}>
        <Button
          id="runtime-more"
          label={"显示更多 (" + visible().length + "/" + matching().length + ")"}
          onPress={() => page.set(page() + 1)}
        />
      </If>
      <If when={!!command()}>
        <CatalogDialog
          action={command()!}
          busy={busy()}
          dirty={(v) => props.onDirty?.(v)}
          cancel={() => {
            command.set(null)
            props.onDirty?.(false)
          }}
          submit={submitCommand}
        />
      </If>
      <If when={dialog()}>
        <Modal
          title={dialogTitle[dialog()!]}
          action={dialog() === "remove" ? "删除" : dialog() === "export" ? "复制" : "保存"}
          danger={dialog() === "remove"}
          disabled={busy() || !!validation()}
          cancel={close}
          confirm={submit}
        >
          <View class="gap-3">
            <If when={dialog() === "export"}>
              <Text class="text-sm text-foreground">
                {"将选中的 " + picked().length + " 项配置导出至系统剪贴板。分享码不包含密钥或变量值。"}
              </Text>
            </If>
            <If
              when={dialog() === "add"}
              else={
                <If when={dialog() !== "export"}>
                  <Text class="text-sm text-foreground">
                    {dialog() === "remove" ? "确定删除 " + name() + "？此操作无法撤销。" : name()}
                  </Text>
                </If>
              }
            >
              <Input
                testID="runtime-name"
                readonly={busy()}
                accessibilityLabel="名称"
                placeholder="变量名，例如 APP_MODE"
                value={name()}
                onChange={(e) => name.set(e.value)}
                class={settingsField}
              />
            </If>
            <If when={dialog() === "setting"}>
              <Text class="text-sm text-muted-foreground">
                {active()?.id === "context"
                  ? "改为「" + strategies.find((s) => s.value === pending())?.label + "」，下次运行生效。"
                  : pending()
                    ? "保存后启用此设置。"
                    : "保存后关闭此设置。"}
              </Text>
            </If>
            <If when={dialog() === "number"}>
              <Input
                testID="runtime-number"
                readonly={busy()}
                accessibilityLabel={name()}
                placeholder={active()?.kind === "子代理" ? "留空恢复默认值" : "输入整数"}
                value={value()}
                onChange={(e) => value.set(e.value)}
                class={settingsField}
              />
            </If>
            <If when={dialog() === "add"}>
              <SelectField
                id="runtime-kind"
                disabled={busy()}
                label="变量类型"
                options={[
                  { value: "secret", label: "密钥" },
                  { value: "plain", label: "普通变量" },
                ]}
                value={secret() ? "secret" : "plain"}
                onChange={(v) => secret.set(v === "secret")}
              />
            </If>
            <If when={dialog() === "add" || dialog() === "replace"}>
              <Input
                testID="runtime-value"
                readonly={busy()}
                accessibilityLabel="新的变量值"
                placeholder="新的变量值"
                masked
                value={value()}
                onChange={(e) => value.set(e.value)}
                class={settingsField}
              />
              <Text class="text-xs text-muted-foreground">
                {secret() ? "密钥只写入当前 Bamboo。" : "普通变量按明文保存，请勿输入凭据。"}
              </Text>
            </If>
            <If when={issue() || validation()}>
              <Text class="text-xs text-muted-foreground">{issue() || validation()}</Text>
            </If>
          </View>
        </Modal>
      </If>
    </View>
  )
}

export function RuntimeSettings(props: Props) {
  const app = appInfo()
  return (
    <View class="gap-4">
      <If when={props.tab === "notifications"}>
        <LocalNotifications />
      </If>
      <If when={props.tab === "system"}>
        <View class={settingsCard + " gap-2 p-4"}>
          <Text class="text-sm font-medium text-foreground">本机</Text>
          <Text class="text-sm text-muted-foreground">
            {(platform.os === "macos" ? "macOS" : platform.os) +
              " " +
              platform.version +
              "   ·   " +
              (app.name ?? "Lotus Native") +
              (app.version ? " v" + app.version : "") +
              (app.build == null ? "" : " (" + app.build + ")") +
              (app.development ? " · 开发版" : "") +
              "   ·   " +
              windowSize().width +
              " × " +
              windowSize().height}
          </Text>
        </View>
      </If>
      <If
        when={!!props.base && props.owner}
        else={
          <Text class="text-sm text-muted-foreground">
            {props.base ? "Bamboo 运行设置仅限所有者访问。" : "连接 Bamboo 后可查看服务器设置。"}
          </Text>
        }
      >
        <Each
          of={[props.base + "|" + props.tab + "|" + Boolean(props.tab === "system" && props.supportsStateFirst)]}
          key={(key) => key}
        >
          {() => (
            <Remote
              chat={props.chat}
              base={props.base}
              tab={props.tab}
              advanced={props.advanced}
              onSessionsChanged={props.onSessionsChanged}
              owner={props.owner}
              supportsStateFirst={props.supportsStateFirst}
              onDirty={props.onDirty}
              onWriting={props.onWriting}
              onInvalidate={props.onInvalidate}
              onSaved={props.onSaved}
            />
          )}
        </Each>
      </If>
    </View>
  )
}
