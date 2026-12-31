import { runtimeKind, variableStatus } from "./locales/runtime"
import { catalog } from "./locales/catalog"
import { product } from "./Product"
import { nativeText } from "./locales/native"
import { text, localize as l } from "./preferences"
import { Button, Card, hasOpenDialog, Modal, SelectField, TextField, Toggle } from "../lotus-kit"
import { MetricsDashboard, MetricRange, MetricSession } from "./MetricsDashboard"
import { daysLabel, limits } from "./MetricRows"
import type { SessionMetrics } from "../../src/services/metrics/types"
import { pendingImports } from "./PendingImports"
import { RuntimeExport } from "./RuntimeExport"
import { BambooResponseError } from "./BambooSession"
import { ownerGuard } from "./settingsCatalog"
import { sameAuthorization } from "./Transport"
import { selectedInventory, toggleItem, type Inventory } from "./RuntimeExportService"
import { SettingError } from "./ProviderAPI"
import { advancedCommands } from "./RuntimeAdvanced"
import type { Conversation } from "./conversation"
import { CurrentSession } from "./RuntimeMaintenance"
import { ProjectScan } from "./RuntimeScan"
import { RuntimeAccess } from "./RuntimeAccess"
import { channelCommands } from "./RuntimeChannels"
import { PoolScheduling, poolRefreshInterval } from "./PoolScheduling"
import { RuntimeNodeActions } from "./RuntimeNodeActions"
import { WorkerPairing } from "./WorkerPairing"
import { RuntimeNodeLogs } from "./RuntimeNodeLogs"
import { fabricCommands, type RuntimeCommand } from "./RuntimeFabric"
import { CatalogDialog } from "./CatalogDialog"
import type { Values } from "./CatalogActions"
import { RuntimeImport } from "./RuntimeImport"
import {
  appInfo,
  Notifications,
  cleanup,
  computed,
  effect,
  lifecycle,
  platform,
  signal,
  untracked,
  windowSize,
  Text,
  View,
} from "nsh"
import { contextConfirmed, runtimeService, strategies, type Line, type Snapshot } from "./RuntimeService"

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

const lineDetail = (row: Line) => (row.hasValue == null ? row.detail : variableStatus(row.hasValue))

const descriptions: Record<string, string> = {
  notifications: "选择 Bamboo 需要提醒你的事件。",
  system: "管理当前 Bamboo 的运行参数。",
  env: "变量值始终隐藏。替换后，后续启动的进程将使用新值。",
  clusters: "管理节点与集群。",
  "config-share": "选择任务场景或子代理模型时会同时选择其提供商。地址、密钥和变量值默认不导出。",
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
        title: product() + " 测试通知",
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
    <Card gap={2}>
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
    </Card>
  )
}

type DialogAction = "add" | "replace" | "remove" | "setting" | "number"
const newValue = () =>
  l("新的变量值", "New variable value", "新的變數值", "新しい変数値", "Nouvelle valeur", "वेरिएबल का नया मान")
const dialogTitle = () => ({
  setting: l(
    "确认修改",
    "Confirm changes",
    "確認修改",
    "変更を確認",
    "Confirmer les modifications",
    "बदलाव की पुष्टि करें",
  ),
  number: l(
    "修改运行参数",
    "Edit runtime value",
    "修改執行參數",
    "実行パラメーターを編集",
    "Modifier le paramètre",
    "रनटाइम मान बदलें",
  ),
  add: l(
    "添加环境变量",
    "Add environment variable",
    "新增環境變數",
    "環境変数を追加",
    "Ajouter une variable d’environnement",
    "एनवायरनमेंट वेरिएबल जोड़ें",
  ),
  replace: l(
    "替换变量值",
    "Replace variable value",
    "取代變數值",
    "変数の値を置き換え",
    "Remplacer la valeur",
    "वेरिएबल का मान बदलें",
  ),
  remove: l(
    "删除环境变量",
    "Delete environment variable",
    "刪除環境變數",
    "環境変数を削除",
    "Supprimer la variable d’environnement",
    "एनवायरनमेंट वेरिएबल हटाएँ",
  ),
})

function Remote(props: Props) {
  const { tab, base } = props
  let alive = true
  let metricsDenied = false
  const service = runtimeService(
    base,
    () => alive && props.owner && props.base === base && props.tab === tab,
    props.supportsStateFirst,
    () => {
      metricsDenied = true
      inspected.set(undefined)
      snapshot.set({ rows: [] })
      failed.set(true)
      message.set(text("metrics_data_unavailable"))
    },
  )
  const choices = strategies.filter((option) => option.value !== "state_first" || props.supportsStateFirst)
  const busy = signal(false),
    message = signal(""),
    failed = signal(false),
    days = signal("7"),
    custom = signal<{ days: number; end: string } | null>(null),
    inspected = signal<{ id: string; row?: SessionMetrics } | undefined>(undefined)
  const snapshot = signal<Snapshot>({ rows: [] }), poolReload = signal(0)
  function maintenanceWriting(value: boolean) {
    busy.set(value)
    props.onWriting?.(value)
  }
  const currentStrategy = () => snapshot().effectiveStrategy ?? snapshot().context?.strategy ?? "retrieval_window"
  const filter = signal(""),
    query = signal(""),
    picked = signal<string[]>([]),
    exporting = signal<Inventory | null>(null),
    page = signal(1)
  const active = signal<Line | null>(null),
    pending = signal<string | boolean>(false)
  const dialog = signal<DialogAction | null>(null),
    name = signal(""),
    value = signal(""),
    secret = signal(true),
    command = signal<(RuntimeCommand & { verifyInventory?: () => Promise<string> }) | null>(null),
    issue = signal("")
  const compact = () => windowSize().width < 850
  const options = computed(() => [
    { value: "", label: nativeText("allCategories") },
    ...Array.from(new Set(snapshot().rows.map((r) => r.kind))).map((kind) => ({
      value: kind,
      label: runtimeKind(kind),
    })),
  ])
  const matching = computed(() =>
    snapshot().rows.filter(
      (r) =>
        (!filter() || filter() === r.kind) &&
        [r.name, runtimeKind(r.kind), lineDetail(r)].join(" ").toLowerCase().includes(query().trim().toLowerCase()),
    ),
  )
  const showDashboard = () => tab === "metrics" && !filter() && !query().trim()
  const visible = computed(() => (showDashboard() ? [] : matching().slice(0, page() * 32)))
  // Only a fresh inventory can re-enable changes after a failed read.
  // A placement or pairing response has its own, narrower authority.
  const inventoryState = signal<"current" | "stale" | "blocked">("current")
  let savingInventory = false
  const canEdit = () => snapshot().revision !== undefined && inventoryState() === "current" && !busy()
  function retireInventory() {
    inventoryState.set("blocked")
    snapshot.set({ rows: [] })
    if (command()) {
      command.set(null)
      props.onDirty?.(false)
    }
  }
  cleanup(() => {
    alive = false
    if (savingInventory) props.onWriting?.(false)
    if (dialog() || command() || exporting()) props.onDirty?.(false)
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
    secret.set(row?.kind !== "plain")
    value.set(mode === "number" && row?.numeric != null ? String(row.numeric) : "")
    dialog.set(mode)
    if (["number", "setting", "add", "replace"].includes(mode)) props.onDirty?.(true)
  }
  async function run(write?: () => Promise<unknown>, verified?: (next: Snapshot) => boolean) {
    if (!alive || busy()) return
    busy.set(true)
    metricsDenied = false
    failed.set(false)
    message.set("")
    issue.set("")
    let submitted = false
    try {
      if (write) {
        savingInventory = tab === "clusters"
        props.onWriting?.(true)
        await write()
        if (!alive) return
        submitted = true
        value.set("")
        dialog.set(null)
        props.onDirty?.(false)
      }
      if (tab === "clusters") poolReload.update(v => v + 1)
      // A rolling period changes even without a menu selection. Retire its
      // filters, details and in-flight reads before publishing another day.
      const end = custom()?.end ?? (tab === "metrics" ? new Date().toISOString().slice(0, 10) : undefined)
      if (snapshot().metrics && snapshot().metrics?.end !== end) {
        inspected.set(undefined)
        snapshot.set({ rows: [] })
      }
      const next = await service.load(tab, custom()?.days ?? Number(days()), end)
      if (!alive) return
      snapshot.set(next)
      if (tab === "clusters") inventoryState.set("current")
      if (!next.rows.some((r) => r.kind === filter())) filter.set("")
      if (tab === "config-share") picked.set([])
      if (verified && !verified(next)) throw Error()
      if (write)
        message.set(
          l(
            "更改已保存",
            "Changes saved",
            "已儲存變更",
            "変更を保存しました",
            "Modifications enregistrées",
            "बदलाव सहेजे गए",
          ),
        )
    } catch (e) {
      if (!alive || metricsDenied) return
      if (tab === "clusters") {
        if (e instanceof BambooResponseError && (e.status === 401 || e.status === 403)) {
          retireInventory()
          failed.set(true)
          message.set(submitted ? text("node_unconfirmed") : nativeText("accessUnavailable"))
          return
        }
        if (!write && snapshot().fabric) inventoryState.set("stale")
      }
      const error =
        e instanceof SettingError
          ? e.message
          : e instanceof Error && e.message === "conflict"
            ? l(
                "设置已被修改，请刷新后重试",
                "Settings changed. Refresh and retry.",
                "設定已變更，請重新整理後再試。",
                "設定が変更されました。更新して再試行してください。",
                "Les paramètres ont changé. Actualisez puis réessayez.",
                "सेटिंग बदल गई है। रीफ़्रेश करके पुनः प्रयास करें।",
              )
            : write
              ? l(
                  "未能确认更改，请刷新后核对",
                  "Could not confirm changes. Refresh to check.",
                  "無法確認變更，請重新整理後核對。",
                  "変更を確認できません。更新して確認してください。",
                  "Modification non confirmée. Actualisez pour vérifier.",
                  "बदलाव की पुष्टि नहीं हुई। रीफ़्रेश करके जाँचें।",
                )
              : l(
                  "读取失败，请检查 Bamboo 连接后重试",
                  "Could not load settings. Check the Bamboo connection and retry.",
                  "無法讀取，請檢查 Bamboo 連線後重試。",
                  "設定を読み込めません。Bamboo の接続を確認してください。",
                  "Lecture impossible. Vérifiez la connexion à Bamboo et réessayez.",
                  "सेटिंग लोड नहीं हुई। Bamboo कनेक्शन जाँचें।",
                )
      if (dialog() && !submitted) issue.set(error)
      else {
        failed.set(true)
        message.set(error)
      }
    } finally {
      if (alive) {
        savingInventory = false
        busy.set(false)
        if (write) props.onWriting?.(false)
      }
    }
  }
  function chooseFabric(task: RuntimeCommand) {
    if (!canEdit() || command()) return
    const reviewed = snapshot(), sameAccount = sameAuthorization(base)
    const current = () => alive && command() === selected && snapshot() === reviewed && sameAccount() &&
      props.owner && props.base === base && props.tab === tab
    const admitted = ownerGuard(base, current)
    const expired = new SettingError(nativeText("accessUnavailable"))
    const denied = (error: unknown) => error === expired || (error instanceof BambooResponseError &&
      (error.status === 401 || error.status === 403))
    const selected = { ...task, verifyInventory }
    command.set(selected)

    async function verifyInventory(): Promise<string> {
      let reading = false
      try {
        if (!await admitted()) throw expired
        reading = true
        const latest = await service.clusters()
        reading = false
        if (!await admitted()) throw expired
        if (!reviewed.fabric || latest.revision !== reviewed.revision ||
            JSON.stringify(latest.fabric) !== JSON.stringify(reviewed.fabric)) throw Error("conflict")
        inventoryState.set("current")
        message.set("")
        return ""
      } catch (error) {
        const changed = error instanceof Error && error.message === "conflict"
        let revoked = denied(error) || !current()
        // Only a failed read can retain an unsent edit. A lost receipt, a
        // changed target or an explicit denial must never retain an approval.
        if (task.fields.length && !changed && !revoked) {
          if (reading) revoked = !await admitted().catch(reason => !denied(reason))
          if (!revoked && current()) {
            inventoryState.set("stale")
            throw new SettingError(l(
              "未能核对节点清单，尚未提交。点下一步重新核对。", "Could not verify the node list. Nothing was sent. Choose Next to check again.",
              "無法核對節點清單，尚未提交。點下一步重新核對。", "ノード一覧を確認できず、未送信です。「次へ」で再確認してください。",
              "Liste des nœuds non vérifiée. Aucun envoi. Sélectionnez Suivant pour réessayer.",
              "नोड सूची की पुष्टि नहीं हुई। कुछ नहीं भेजा गया। फिर जाँचने के लिए अगला चुनें।",
            ))
          }
        }
        if (!alive || command() !== selected) throw error
        retireInventory()
        failed.set(true)
        message.set(changed ? text("node_changed") : revoked ? nativeText("accessUnavailable") : catalog("loadError"))
        throw new SettingError(message())
      }
    }
  }
  async function submitCommand(values: Values) {
    const task = command()
    if (!task || busy() || !alive || (tab === "clusters" && !canEdit())) return
    let verify: (next: Snapshot) => boolean = () => false
    await run(
      async () => {
        if (task.verifyInventory) {
          await task.verifyInventory()
          if (!alive || command() !== task) throw Error("conflict")
        }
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
    if (alive && command() === task && inventoryState() === "stale") return { recheck: message() }
    if (alive && failed()) snapshot.set({ rows: [] })
    else if (alive && task.notice) message.set(task.notice)
  }
  function range(next: string, date?: { days: number; end: string }) {
    if (busy() || (next === days() && !date)) return
    custom.set(date ?? null)
    inspected.set(undefined)
    days.set(next)
    page.set(1)
    snapshot.set({ rows: [] })
    void run()
  }
  if (tab === "clusters") {
    // The list, last dispatch and pairing entry refresh on one cadence. Never
    // replace a reviewed snapshot or automatically retry denied access.
    const refresh = () => {
      if (!alive || busy() || command() || hasOpenDialog() || inventoryState() === "blocked") return
      void run()
    }
    let paused = false
    effect(() => {
      if (lifecycle() === "background") {
        paused = true
        return
      }
      if (paused) untracked(refresh)
      paused = false
      const timer = setInterval(refresh, poolRefreshInterval)
      cleanup(() => clearInterval(timer))
    })
  }
  if (tab === "metrics") {
    const timer = setInterval(() => {
      if (alive && !metricsDenied && !busy() && !inspected() && lifecycle() === "active") void run()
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
    const items = snapshot().inventory
    if (items && !busy()) picked.set(toggleItem(items, picked(), id, wanted))
  }
  function startExport() {
    const items = snapshot().inventory
    if (!items || busy() || !picked().length || pendingImports.has(base)) return
    exporting.set(selectedInventory(items, picked()))
    props.onDirty?.(true)
  }
  function finishExport(notice?: string) {
    exporting.set(null)
    props.onWriting?.(false)
    props.onDirty?.(false)
    if (notice) {
      failed.set(false)
      message.set(notice)
    }
  }
  function validation() {
    const key = name().trim()
    if (dialog() === "number") {
      const minimum = active()?.id === "auto_dream_interval_secs" ? 60 : 1
      const draft = value().trim()
      if (!draft && active()?.kind !== "subagent") return "请输入数值"
      if (draft && (!/^\d+$/.test(draft) || !Number.isSafeInteger(Number(draft)) || Number(draft) < minimum))
        return "请填写不小于 " + minimum + " 的整数"
      if ((draft ? Number(draft) : null) === active()?.numeric) return "请修改当前值"
    }
    if (dialog() === "remove" && !/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) return "此变量名无法安全删除"
    if (dialog() === "add" && snapshot().rows.some((r) => r.name === key)) return "变量名已存在，请选择替换"
    if (dialog() === "add" || dialog() === "replace") {
      if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) return "请输入有效的环境变量名称"
      if (!value().trim() || /^[*.]+$/.test(value().trim()) || value().includes("\0"))
        return l(
          "请输入新的变量值",
          "Enter a new value.",
          "請輸入新的變數值。",
          "新しい変数値を入力してください。",
          "Saisissez une nouvelle valeur.",
          "नया मान डालें।",
        )
    }
    return ""
  }
  function submit() {
    if (busy() || validation() || !dialog()) return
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
          s.rows.some((r) => r.id === key && r.hasValue === true && r.kind === (isSecret ? "secret" : "plain")),
      )
  }
  return (
    <View class="gap-3">
      <View class="flex-row items-center gap-2">
        <Text class="min-w-0 flex-1 text-sm text-muted-foreground">
          {tab === "clusters" ? nativeText("manageNodes") : tab === "metrics" ? limits() : descriptions[tab]}
        </Text>
        <Button
          id="runtime-refresh"
          compact
          label={busy() ? text("loading_4927a53b") : text("refresh_aee88743")}
          disabled={busy() || (tab === "clusters" && !!command())}
          onPress={() => void run()}
        />
        <If when={tab === "env"}>
          <Button
            id="runtime-add"
            compact
            variant="primary"
            label={l("添加变量", "Add variable", "新增變數", "変数を追加", "Ajouter une variable", "वेरिएबल जोड़ें")}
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
            disabled={busy() || !picked().length || pendingImports.has(base)}
            onPress={startExport}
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
      <If when={tab === "clusters" && inventoryState() !== "blocked"}>
        <PoolScheduling base={base} reload={poolReload()} />
        <View class="flex-row flex-wrap gap-2">
          <WorkerPairing base={base} reload={poolReload()} disabled={busy()} service={props.chat?.capabilities()}
            owner={props.owner && (!props.chat || (props.chat.owner() && !props.chat.connecting() && props.chat.base() === base))}
            writing={props.onWriting} />
          <Each of={fabricCommands(base, snapshot())} key={(a) => a.id}>
            {(a) => (
              <Button
                id={a().id === "new-cluster" ? "runtime-create" : "runtime-node-add"}
                variant="primary"
                label={a().title}
                compact
                disabled={!canEdit()}
                onPress={() => chooseFabric(a())}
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
        <TextField
          testID="runtime-query"
          accessibilityLabel={text("settings_search")}
          placeholder={tab === "metrics" ? l("搜索模型、会话或日期", "Search models, sessions or dates", "搜尋模型、會話或日期",
            "モデル、セッションまたは日付を検索", "Rechercher un modèle, une session ou une date", "मॉडल, सत्र या तारीख खोजें") : text("settings_search")}
          value={query()}
          onChange={(e) => {
            query.set(e.value)
            page.set(1)
          }}
          variant={compact() ? "compact" : "inline"}
        />
        <SelectField
          id="runtime-filter"
          label={nativeText("category")}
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
            label={text("metrics_date_range")}
            width={compact() ? undefined : 128}
            options={[
              { value: "1", label: text("today_d5f5a7a0") + " (UTC)" },
              ...["7", "30", "90"].map((value) => ({ value, label: daysLabel(value) })),
              ...(custom() ? [{ value: "custom", label: text("metrics_date_range") }] : []),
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
          loadedEnd={snapshot().metrics?.end}
          busy={busy()}
          apply={(v) => range("custom", v)}
        />
        <If when={!!inspected()}>
          <MetricSession id={inspected()!.id} row={inspected()?.row} read={service.sessionDetail} close={() => inspected.set(undefined)} />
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
          scope={service.scope}
          sweep={service.sweep}
          inspect={(row) => inspected.set({ id: row.session_id, row })}
        />
      </If>
      <If when={!matching().length && !failed() && !(showDashboard() && snapshot().metrics)}>
        <View class="items-center rounded-xl border border-border p-6">
          <Text class="text-sm text-muted-foreground">
            {busy()
              ? text("loading_4927a53b")
              : query() || filter()
                ? l("没有匹配的结果", "No matches", "沒有符合的結果", "該当なし", "Aucun résultat", "कोई परिणाम नहीं")
                : tab === "clusters"
                  ? text("no_nodes_yet_281309d3")
                  : tab === "env"
                    ? "尚未添加环境变量"
                    : "暂无数据"}
          </Text>
        </View>
      </If>
      <Each of={Array.from(new Set(visible().map((r) => r.kind)))} key={(kind) => kind}>
        {(kind) => (
          <Card gap={2}>
            <Text class="text-xs font-medium text-muted-foreground">{runtimeKind(kind())}</Text>
            <Each of={visible().filter((r) => r.kind === kind())} key={(r) => r.id}>
              {(row) => (
                <View class={tab === "clusters" ? "gap-2 py-1.5" : "flex-row items-center gap-2 py-1.5"}>
                  <View class="min-w-0 flex-1 gap-1">
                    <Text class="text-sm font-medium text-foreground">{row().name}</Text>
                    <If when={lineDetail(row())}>
                      <Text class="text-xs text-muted-foreground">{lineDetail(row())}</Text>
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
                            onPress={() => chooseFabric(a())}
                          />
                        )}
                      </Each>
                      <If when={snapshot().fabric?.nodes.some((node) => node.id === row().id)}>
                        <RuntimeNodeActions base={base} id={row().id} snapshot={snapshot()} disabled={!canEdit()}
                          load={service.clusters} writing={maintenanceWriting}
                          finish={result => {
                            if (result.snapshot) snapshot.set(result.snapshot)
                            else retireInventory()
                            failed.set(result.failed)
                            message.set(result.message)
                            poolReload.update(v => v + 1)
                          }} />
                        <RuntimeNodeLogs base={base} id={row().id} label={row().name} disabled={!canEdit()} />
                      </If>
                    </View>
                  </If>
                  <If when={tab === "metrics" && row().kind === "session"}>
                    <Button
                      compact
                      id={"session-detail-" + row().id}
                      label={l("详情", "Details", "詳情", "詳細", "Détails", "विवरण")}
                      onPress={() => inspected.set({ id: row().id.slice(2),
                        row: snapshot().metrics?.sessions?.find(s => s.session_id === row().id.slice(2)) })}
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
                      label={l("替换", "Replace", "取代", "置き換え", "Remplacer", "बदलें")}
                      compact
                      disabled={!canEdit()}
                      onPress={() => edit("replace", row())}
                    />
                    <Button
                      id={"runtime-delete-" + row().id}
                      label={text("delete_2f9daa82")}
                      compact
                      disabled={!canEdit()}
                      onPress={() => edit("remove", row())}
                    />
                  </If>
                </View>
              )}
            </Each>
          </Card>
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
          preflight={inventoryState() === "stale" ? command()?.verifyInventory : undefined}
          busy={busy()}
          dirty={(v) => props.onDirty?.(v)}
          cancel={() => {
            if (inventoryState() === "stale") message.set(catalog("loadError"))
            command.set(null)
            props.onDirty?.(false)
          }}
          submit={submitCommand}
        />
      </If>
      <If when={!!exporting()}>
        <RuntimeExport
          base={base}
          items={exporting()!}
          exportShare={service.exportShare}
          close={finishExport}
          writing={props.onWriting}
        />
      </If>
      <If when={dialog()}>
        <Modal
          title={dialogTitle()[dialog()!]}
          action={text(dialog() === "remove" ? "delete_2f9daa82" : "save_a3030bf8")}
          danger={dialog() === "remove"}
          disabled={busy() || !!validation()}
          cancel={close}
          confirm={submit}
        >
          <View class="gap-3">
            <If
              when={dialog() === "add"}
              else={
                <Text class="text-sm text-foreground">
                  {dialog() === "remove" ? "确定删除 " + name() + "？此操作无法撤销。" : name()}
                </Text>
              }
            >
              <TextField
                testID="runtime-name"
                readonly={busy()}
                accessibilityLabel={text("name_d44e9b3d")}
                placeholder={l(
                  "变量名，例如 APP_MODE",
                  "Variable name, e.g. APP_MODE",
                  "變數名稱，例如 APP_MODE",
                  "変数名（例：APP_MODE）",
                  "Nom de la variable, par ex. APP_MODE",
                  "वेरिएबल का नाम, जैसे APP_MODE",
                )}
                value={name()}
                onChange={(e) => name.set(e.value)}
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
              <TextField
                testID="runtime-number"
                readonly={busy()}
                accessibilityLabel={name()}
                placeholder={active()?.kind === "subagent" ? "留空恢复默认值" : "输入整数"}
                value={value()}
                onChange={(e) => value.set(e.value)}
              />
            </If>
            <If when={dialog() === "add"}>
              <SelectField
                id="runtime-kind"
                disabled={busy()}
                label={l("变量类型", "Variable type", "變數類型", "変数の種類", "Type de variable", "वेरिएबल का प्रकार")}
                options={[
                  { value: "secret", label: runtimeKind("secret") },
                  { value: "plain", label: runtimeKind("plain") },
                ]}
                value={secret() ? "secret" : "plain"}
                onChange={(v) => secret.set(v === "secret")}
              />
            </If>
            <If when={dialog() === "add" || dialog() === "replace"}>
              <TextField
                testID="runtime-value"
                readonly={busy()}
                accessibilityLabel={newValue()}
                placeholder={newValue()}
                masked
                value={value()}
                onChange={(e) => value.set(e.value)}
              />
              <Text class="text-xs text-muted-foreground">
                {secret()
                  ? l(
                      "密钥只写入当前 Bamboo。",
                      "This secret is sent only to the connected Bamboo host.",
                      "密鑰只寫入目前的 Bamboo。",
                      "接続中の Bamboo にのみシークレットを書き込みます。",
                      "Ce secret est envoyé uniquement au serveur Bamboo connecté.",
                      "गुप्त कुंजी सिर्फ़ मौजूदा Bamboo होस्ट को भेजी जाती है।",
                    )
                  : l(
                      "普通变量按明文保存，请勿输入凭据。",
                      "Plain variables are stored as text. Do not enter credentials.",
                      "一般變數以明文儲存，請勿輸入憑證。",
                      "通常の変数は平文で保存されます。認証情報は入力しないでください。",
                      "Les variables ordinaires sont enregistrées en clair. Ne saisissez aucun identifiant.",
                      "सामान्य वेरिएबल सादे टेक्स्ट में सहेजे जाते हैं। लॉगिन जानकारी न डालें।",
                    )}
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
  // Reconnecting at the same URL must discard usage, inventory and any
  // pending confirmation belonging to the previous owner.
  const scoped = () => props.tab === "clusters" || props.tab === "metrics"
  let epoch = 0
  const identity = computed(() => {
    if (scoped()) {
      props.chat?.capabilities()
      return props.base + "|" + props.tab + "|" + ++epoch
    }
    return props.base + "|" + props.tab + "|" + Boolean(props.tab === "system" && props.supportsStateFirst)
  })
  return (
    <View class="gap-4">
      <If when={props.tab === "notifications"}>
        <LocalNotifications />
      </If>
      <If when={props.tab === "system"}>
        <Card gap={2}>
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
        </Card>
      </If>
      <If
        when={!!props.base && props.owner && (!scoped() || !props.chat ||
          (props.chat.owner() && !props.chat.connecting() && props.chat.base() === props.base))}
        else={
          <Text class="text-sm text-muted-foreground">
            {props.base ? "Bamboo 运行设置仅限所有者访问。" : "连接 Bamboo 后可查看服务器设置。"}
          </Text>
        }
      >
        <Each
          of={[identity()]}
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
