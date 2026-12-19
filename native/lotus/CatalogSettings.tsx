import { CatalogAdmin } from "./CatalogAdmin"
import { mcpImport } from "./CatalogMcpImport"
import { ProjectMemories } from "./CatalogMemories"
import { SettingError, object, unconfirmed } from "./ProviderAPI"
import { OfficialControls } from "./CatalogOfficial"
import { CatalogDialog } from "./CatalogDialog"
import { mcpEditor, mcpOperation } from "./CatalogMcp"
import { pluginEditor } from "./CatalogPlugins"
import { scheduleEditor, runSchedule, workflowScheduleEditor, cancelRun, ordinarySchedule } from "./CatalogSchedule"
import { promptAction, ruleAction, removeItem, type Context, type Action, type Values } from "./CatalogActions"
import type { PermissionMode } from "./BambooSession"
import { settingsCard, settingsField } from "./settingsStyle"
import { cleanup, computed, effect, signal, Text, untracked, View, windowSize } from "nsh"
import { Input } from "nsh/base"
import { uiZhCn } from "../../src/shared/i18n/resources/ui-zh-CN"
import {
  inspectCatalog,
  loadCatalog,
  loadRuns,
  original,
  type ScheduleRun,
  modes,
  saveCatalog,
  type Change,
  type Entry,
  type Page,
} from "./CatalogService"
import { Icon, IconButton } from "./Icons"
import { SelectField } from "./SelectField"
import { focusRing } from "./theme"
import { Button, Modal } from "./ui"

interface CatalogProps {
  sessionId?: string
  tab: string
  base: string
  onWriting?: (writing: boolean) => void
  onDirty?: (dirty: boolean) => void
  onSaved?: (mode: PermissionMode) => void
  onPolicyUnknown?: () => void
}
const labels: Record<string, string> = {
  mcp: "MCP 服务",
  plugins: "已安装插件",
  skills: "技能",
  prompts: "系统提示词",
  schedules: "定时任务",
  jiandu: "记忆",
  permissions: "附加审批规则",
  masking: "关键词掩码",
}
const choices = [
  { value: "on", label: "已开启" },
  { value: "off", label: "已关闭" },
]
const matchTypes = [
  { value: "exact", label: "精确匹配" },
  { value: "regex", label: "正则表达式" },
]
const operation = (tab: string, row: Entry) =>
  tab === "mcp"
    ? row.toggle?.enabled
      ? "断开"
      : "连接"
    : tab === "schedules"
      ? row.toggle?.enabled
        ? "暂停"
        : "恢复"
      : row.toggle?.enabled
        ? "停用"
        : "启用"
const handoff = uiZhCn.supervisor_approval_handoff_description
const confirmation = (tab: string, change: Change | null) => {
  if (!change) return ""
  if (change.type === "toggle") {
    const action = operation(tab, change.entry)
    const impact =
      tab === "mcp"
        ? change.entry.toggle?.enabled
          ? "将停用服务，依赖它的工具将不可用。"
          : "将启用服务并发起连接，可能启动已配置的本机进程或连接远程端点。"
        : tab === "schedules"
          ? change.entry.toggle?.enabled
            ? "暂停后不再触发新任务，正在运行的任务将继续。"
            : "恢复后会按计划触发。自动执行可能调用工具并产生模型费用。\n" + change.entry.summary
          : "这会改变当前 Bamboo 服务的全局技能配置。"
    return action + "「" + change.entry.title + "」？" + impact
  }
  if (change.type === "ask") return "为当前 Bamboo 服务添加强制确认规则。「不再询问」模式会跳过此规则。"
  if (change.type === "rename") return ""
  if (change.type === "mode") {
    const selected = modes.find((m) => m.value === change.value)
    return "将 Bamboo 新建会话的默认权限改为「" + selected?.label + "」？" + selected?.hint + " 已有会话不受影响。"
  }
  if (change.type === "handoff")
    return change.value ? "开启后，" + handoff : "关闭后，无人处理的审批将不再交给 Supervisor。"
  if (change.type === "mask")
    return "新增一条" + (change.match === "regex" ? "正则表达式" : "精确匹配") + "规则并立即启用。"
  return "在当前 Bamboo 服务中新增「" + change.name + "」提示词。"
}
function MoreInfo(props: {
  stop?: (run: ScheduleRun) => void
  base: string
  tab: string
  id: string
  disabled: boolean
  testID?: string
}) {
  const runs = signal<ScheduleRun[]>([]),
    limit = signal(10)
  const status = signal(""),
    loading = signal(false)
  const label = () => (props.tab === "mcp" ? "查看工具" : props.tab === "schedules" ? "运行记录" : "检查官方版本")
  let disposed = false
  cleanup(() => {
    disposed = true
  })
  async function inspect() {
    if (loading() || props.disabled) return
    loading.set(true)
    status.set("")
    try {
      if (props.tab === "schedules") {
        runs.set([])
        limit.set(10)
        const result = await loadRuns(props.base, props.id)
        if (!disposed) {
          runs.set(result)
          status.set(result.length ? "运行记录 · " + result.length : "暂无运行记录")
        }
        return
      }
      const text = await inspectCatalog(props.base, props.tab, props.id)
      if (!disposed) status.set(text)
    } catch {
      if (!disposed) status.set("读取失败，请重试。")
    } finally {
      if (!disposed) loading.set(false)
    }
  }
  return (
    <View class="gap-2">
      <View class="flex-row">
        <Button
          compact
          id={props.testID ?? "catalog-inspect"}
          disabled={loading() || props.disabled}
          label={loading() ? "正在读取…" : label()}
          onPress={() => void inspect()}
        />
      </View>
      <If when={Boolean(status())}>
        <Text testID="catalog-observation" class="text-sm leading-5 text-muted-foreground">
          {status()}
        </Text>
      </If>
      <Each of={runs().slice(0, limit())} key={(r) => r.id}>
        {(r) => (
          <View class="gap-1 rounded-lg bg-muted p-3">
            <Text class="text-xs leading-5 text-foreground">{r().summary}</Text>
            <If when={r().cancellable && !!props.stop}>
              <View class="flex-row">
                <Button
                  id={"schedule-stop-" + r().id}
                  compact
                  label="停止本次执行"
                  disabled={props.disabled || loading()}
                  onPress={() => props.stop?.(r())}
                />
              </View>
            </If>
          </View>
        )}
      </Each>
      <If when={runs().length > limit()}>
        <Button id="schedule-more" compact label="更多运行记录" onPress={() => limit.update((n) => n + 10)} />
      </If>
    </View>
  )
}
const saving = new Set<string>()
export function CatalogSettings(props: CatalogProps) {
  const page = signal<Page | null>(null),
    loading = signal(false),
    writing = signal(false)
  const pending = signal<Change | null>(null),
    error = signal(""),
    notice = signal("")
  const query = signal(""),
    category = signal(""),
    expanded = signal(""),
    limit = signal(20)
  const command = signal<Action | null>(null),
    commandDirty = signal(false)
  const rename = signal<Entry | null>(null)
  const editing = signal(false),
    name = signal(""),
    content = signal(""),
    match = signal("exact")
  const compact = () => windowSize().width < 740 || (windowSize().width >= 768 && windowSize().width < 870)
  const options = computed(() => [
    { label: "全部", value: "all" },
    ...Array.from(new Set(page()?.rows.map((r) => r.category))).map((v) => ({ label: v, value: v })),
  ])
  const filtered = computed(() => {
    const q = query().trim().toLowerCase()
    return (
      page()?.rows.filter(
        (r) =>
          (!category() || category() === r.category) &&
          [r.title, r.summary, r.category, ...r.details].join(" ").toLowerCase().includes(q),
      ) ?? []
    )
  })
  const policy = () => page()?.policy
  const savedMode = () => modes.find((m) => m.value === policy()?.mode)
  const dirty = () =>
    commandDirty() || (editing() && Boolean(name() || content())) || Boolean(rename() && name() !== rename()?.title)
  const busy = () => loading() || writing()
  const addTitle = () =>
    props.tab === "prompts" ? "新建提示词" : props.tab === "permissions" ? "添加审批规则" : "添加规则"
  const canAdd = () => props.tab === "prompts" || props.tab === "masking" || Boolean(page()?.ask)
  const startEdit = () => {
    resetDraft()
    editing.set(true)
  }
  function submit() {
    if (props.tab === "permissions") propose({ type: "ask", rule: content() })
    else if (props.tab === "prompts") propose({ type: "prompt", name: name().trim(), content: content() })
    else if (props.tab === "masking") propose({ type: "mask", pattern: content(), match: match() })
  }
  const title = () => labels[props.tab]
  let loadedTab = ""
  let generation = 0
  function resetDraft() {
    rename.set(null)
    editing.set(false)
    name.set("")
    content.set("")
    match.set("exact")
  }
  function resetFilter() {
    category.set("")
    query.set("")
    expanded.set("")
    limit.set(20)
  }
  function changeFilter(value: string) {
    category.set(value === "all" ? "" : value)
    limit.set(20)
    expanded.set("")
  }
  async function refresh(base = props.base, tab = props.tab) {
    const seq = ++generation
    loading.set(true)
    page.set(null)
    pending.set(null)
    notice.set("")
    error.set("")
    resetFilter()
    try {
      const result = await loadCatalog(base, tab)
      if (seq === generation) {
        loadedTab = tab
        page.set(result)
      }
    } catch {
      if (seq === generation) error.set("读取失败，请检查服务和访问权限后刷新。")
    } finally {
      if (seq === generation) loading.set(false)
    }
  }
  effect(() => {
    const { base, tab } = props
    untracked(() => {
      command.set(null)
      commandDirty.set(false)
      resetDraft()
      writing.set(false)
      void refresh(base, tab)
    })
  })
  effect(() => props.onDirty?.(dirty() || writing()))
  cleanup(() => {
    ++generation
    props.onDirty?.(false)
  })
  async function updateMemoryCounts() {
    const seq = generation
    try {
      const latest = await loadCatalog(props.base, "jiandu")
      if (seq === generation && props.tab === "jiandu" && !busy()) page.set(latest)
    } catch {
      if (seq === generation) error.set("无法刷新汇总数据。")
    }
  }
  const context = (row?: Entry): Context => ({ base: props.base, tab: props.tab, page: page()!, row })
  async function chooseWorkflow(row?: Entry) {
    if (busy() || !page() || props.tab !== "schedules") return
    const seq = generation
    loading.set(true)
    error.set("")
    notice.set("")
    try {
      const action = await workflowScheduleEditor(context(row), () => props.sessionId)
      if (seq === generation) command.set(action)
    } catch (e) {
      if (seq === generation)
        error.set(e instanceof SettingError ? e.message : "无法读取工作流目录，请检查 Bamboo 连接和版本。")
    } finally {
      if (seq === generation) loading.set(false)
    }
  }
  function canChangeWorkflow(row: Entry) {
    if (props.tab !== "schedules" || !page()?.rows.includes(row)) return false
    const task = original(row).run_config
    return (
      object(task) && object(task.workflow_target) && ((!task.project_id && !task.workspace_path) || !!props.sessionId)
    )
  }
  async function previewEnabled(v: Values) {
    const action = command()
    if (!action?.preview || v.enabled !== "yes") return ""
    const timing = await action.preview(v)
    if (timing === uiZhCn.schedule_preview_no_occurrence) throw new SettingError(timing)
    return timing
  }
  function actions(row: Entry): Action[] {
    if (loadedTab !== props.tab || !page()?.rows.includes(row)) return []
    const ctx = context(row)
    switch (props.tab) {
      case "prompts":
        return row.rename ? [promptAction(ctx, row), removeItem(ctx, row)] : []
      case "permissions":
        return page()?.ask ? [ruleAction(ctx, row, false), ruleAction(ctx, row, true)] : []
      case "masking":
        return [ruleAction(ctx, row, false), ruleAction(ctx, row, true)]
      case "plugins":
        return [pluginEditor(ctx), removeItem(ctx, row)]
      case "mcp":
        return [
          mcpEditor(ctx),
          ...(row.toggle?.enabled ? [mcpOperation(ctx, row, true), mcpOperation(ctx, row, false)] : []),
          removeItem(ctx, row),
        ]
      case "schedules":
        return [scheduleEditor(ctx), runSchedule(ctx, row), removeItem(ctx, row)]
      default:
        return []
    }
  }
  function closeCommand() {
    commandDirty.set(false)
    command.set(null)
  }
  async function submitCommand(values: Values) {
    const task = command(),
      seq = generation,
      base = props.base,
      tab = props.tab
    const key = base + "/" + tab
    if (!task || busy() || saving.has(key)) return
    const active = () => seq === generation && base === props.base && tab === props.tab
    saving.add(key)
    writing.set(true)
    props.onWriting?.(true)
    error.set("")
    notice.set("")
    try {
      const result = await task.apply(values, active)
      if (!active()) return
      closeCommand()
      resetFilter()
      page.set(result.page)
      notice.set(result.notice ?? "已保存并核对设置")
      if (result.page.policy) props.onSaved?.(result.page.policy.mode)
    } catch (failure) {
      if (!active()) return
      if (failure instanceof SettingError && failure.message !== unconfirmed) throw failure
      // Never replay a possibly accepted mutation. Require a fresh inventory first.
      closeCommand()
      page.set(null)
      error.set(unconfirmed)
    } finally {
      saving.delete(key)
      if (active()) {
        writing.set(false)
        props.onWriting?.(false)
      }
    }
  }
  function propose(change: Change) {
    if (!page() || busy() || pending()) return
    pending.set(change)
  }
  async function apply() {
    const task = pending(),
      seen = page(),
      seq = generation,
      base = props.base,
      tab = props.tab
    if (!task || !seen || busy()) return
    pending.set(null)
    const key = base + "/" + tab
    if (saving.has(key)) {
      error.set("上一项更改仍在提交，请稍后刷新。")
      return
    }
    saving.add(key)
    const active = () => seq === generation && base === props.base && tab === props.tab
    props.onWriting?.(true)
    writing.set(true)
    notice.set("")
    error.set("")
    try {
      const result = await saveCatalog(base, tab, seen, task, active)
      if (active()) {
        page.set(result)
        resetDraft()
        resetFilter()
        notice.set("已保存并核对设置")
        if (result.policy) props.onSaved?.(result.policy.mode)
      }
    } catch {
      if (active()) {
        if (task.type === "mode") props.onPolicyUnknown?.()
        page.set(null)
        error.set("无法确认更改，请刷新并核对最新状态。")
      }
    } finally {
      saving.delete(key)
      if (active()) {
        writing.set(false)
        props.onWriting?.(false)
      }
    }
  }
  return (
    <View testID={"catalog-" + props.tab} class="w-full gap-4">
      <View class="flex-row items-center gap-2">
        <Text class="min-w-0 flex-1 text-sm font-medium text-foreground">
          {props.tab === "permissions" ? "审批策略" : props.tab === "jiandu" ? "记忆概览" : title()}
          {page() && props.tab !== "jiandu" && props.tab !== "permissions" ? "  ·  " + page()!.rows.length : ""}
        </Text>
        <If when={Boolean(page()) && !editing() && canAdd() && !rename()}>
          <Button compact id="catalog-add" variant="primary" label={addTitle()} disabled={busy()} onPress={startEdit} />
        </If>
        <If when={!!page() && props.tab === "mcp"}>
          <Button
            compact
            id="catalog-import"
            label="导入 JSON"
            disabled={busy()}
            onPress={() => command.set(mcpImport(context()))}
          />
        </If>
        <If when={!!page() && props.tab === "schedules"}>
          <Button
            compact
            id="schedule-workflow"
            label="工作流任务"
            disabled={busy()}
            onPress={() => void chooseWorkflow()}
          />
        </If>
        <If when={!!page() && ["mcp", "plugins", "schedules"].includes(props.tab)}>
          <Button
            compact
            id="catalog-create"
            label={props.tab === "mcp" ? "添加服务" : props.tab === "plugins" ? "安装插件" : "创建任务"}
            variant="primary"
            disabled={busy()}
            onPress={() =>
              command.set(
                props.tab === "mcp"
                  ? mcpEditor(context())
                  : props.tab === "plugins"
                    ? pluginEditor(context())
                    : scheduleEditor(context()),
              )
            }
          />
        </If>
        <IconButton
          id="catalog-refresh"
          icon="refresh"
          label="刷新"
          disabled={busy() || Boolean(rename())}
          onPress={() => void refresh()}
        />
      </View>
      <If when={Boolean(error())}>
        <Text testID="catalog-error" class="text-sm text-destructive">
          {error()}
        </Text>
      </If>
      <If when={Boolean(notice() || busy())}>
        <Text class="text-sm text-muted-foreground">
          {loading() ? "正在读取…" : writing() ? "正在保存…" : notice()}
        </Text>
      </If>
      <If when={props.tab === "jiandu"}>
        <Each of={[JSON.stringify([props.base, props.sessionId])]} key={(key) => key}>
          {() => (
            <ProjectMemories
              sessionId={props.sessionId ?? ""}
              base={props.base}
              busy={busy()}
              onDirty={commandDirty.set}
              onWriting={(v) => {
                writing.set(v)
                props.onWriting?.(v)
              }}
              onChange={() => void updateMemoryCounts()}
            />
          )}
        </Each>
      </If>
      <If when={Boolean(page())}>
        <If when={props.tab === "jiandu"}>
          <OfficialControls context={context()} id="jiandu" busy={busy()} choose={(action) => command.set(action)} />
        </If>
        <If when={props.tab === "plugins"}>
          <CatalogAdmin base={props.base} busy={busy()} choose={(action) => command.set(action)} />
          <View class={windowSize().width >= 1030 ? "flex-row gap-3" : "gap-3"}>
            <Each of={["nova", "jiandu"].filter((id) => !page()?.rows.some((r) => r.id === id))} key={(v) => v}>
              {(v) => (
                <View
                  class={
                    windowSize().width >= 1030
                      ? "flex-1 gap-2 rounded-2xl border border-border bg-background p-4 shadow-sm"
                      : "gap-2 rounded-2xl border border-border bg-background p-4 shadow-sm"
                  }
                >
                  <View class="flex-row items-center gap-2">
                    <Icon name={v() === "nova" ? "panel" : "history"} />
                    <Text class="text-sm font-semibold text-foreground">{v() === "nova" ? "Nova" : "Jiandu"}</Text>
                    <Text class="rounded-full bg-secondary px-2 py-1 text-xs text-muted-foreground">
                      {uiZhCn.plugin_official}
                    </Text>
                  </View>
                  <Text class="text-xs text-muted-foreground">
                    {v() === "nova" ? uiZhCn.plugin_nova_subtitle : uiZhCn.plugin_jiandu_subtitle} · 未安装
                  </Text>
                  <MoreInfo
                    base={props.base}
                    tab={props.tab}
                    id={v()}
                    disabled={busy()}
                    testID={"catalog-release-" + v()}
                  />
                  <OfficialControls
                    context={context()}
                    id={v()}
                    busy={busy()}
                    choose={(action) => command.set(action)}
                  />
                </View>
              )}
            </Each>
          </View>
        </If>
        <If when={Boolean(policy())}>
          <View class={settingsCard + " gap-3 p-4"}>
            <Text class="text-sm font-semibold text-foreground">新会话的默认权限</Text>
            <SelectField
              id="catalog-mode"
              label="新会话的默认权限"
              disabled={busy() || editing()}
              options={modes}
              value={policy()?.mode ?? ""}
              onChange={(value) => propose({ type: "mode", value })}
            />
            <Text class="text-xs leading-5 text-muted-foreground">{savedMode()?.hint}</Text>
            <If when={policy()?.handoff !== undefined}>
              <View class="gap-2 border-t border-border pt-3">
                <Text class="text-sm font-semibold text-foreground">{uiZhCn.supervisor_approval_handoff_setting}</Text>
                <SelectField
                  id="catalog-handoff"
                  label={uiZhCn.supervisor_approval_handoff_setting}
                  disabled={busy() || editing()}
                  options={choices}
                  value={policy()?.handoff ? "on" : "off"}
                  onChange={(value) => propose({ type: "handoff", value: value === "on" })}
                />
                <Text class="text-xs leading-5 text-muted-foreground">{handoff}</Text>
              </View>
            </If>
          </View>
        </If>
        <If when={Boolean(page()?.summary)}>
          <Text class="text-sm leading-5 text-muted-foreground">{page()?.summary}</Text>
        </If>
        <If when={editing()}>
          <View class={settingsCard + " gap-3 p-4"}>
            <Text class="text-sm font-semibold text-foreground">{addTitle()}</Text>
            <If
              when={props.tab === "prompts"}
              else={
                <>
                  <If
                    when={props.tab === "masking"}
                    else={
                      <Input
                        testID="catalog-rule"
                        accessibilityLabel="审批规则"
                        placeholder="例如 Bash(rm *)"
                        value={content()}
                        disabled={busy()}
                        onChange={(e) => content.set(e.value)}
                        class={settingsField}
                        focusStyle={focusRing()}
                      />
                    }
                  >
                    <Text class="text-xs text-muted-foreground">匹配方式</Text>
                    <SelectField
                      id="catalog-match"
                      label="匹配方式"
                      value={match()}
                      options={matchTypes}
                      disabled={busy()}
                      onChange={match.set}
                    />
                    <Input
                      masked
                      testID="catalog-pattern"
                      accessibilityLabel="匹配内容"
                      placeholder="输入要隐藏的内容"
                      value={content()}
                      disabled={busy()}
                      onChange={(e) => content.set(e.value)}
                      class={settingsField}
                      focusStyle={focusRing()}
                    />
                  </If>
                </>
              }
            >
              <Input
                testID="catalog-name"
                accessibilityLabel="名称"
                placeholder="名称"
                value={name()}
                disabled={busy()}
                onChange={(e) => name.set(e.value)}
                class={settingsField}
                focusStyle={focusRing()}
              />
              <Input
                testID="catalog-content"
                accessibilityLabel="提示词内容"
                placeholder="提示词内容"
                multiline
                value={content()}
                disabled={busy()}
                onChange={(e) => content.set(e.value)}
                class="h-28 rounded-[10px] border border-input bg-background px-3 py-2 text-sm text-foreground"
                focusStyle={focusRing()}
              />
            </If>
            <View class="flex-row justify-end gap-2">
              <Button compact id="catalog-cancel" label="取消" disabled={busy()} onPress={resetDraft} />
              <Button
                compact
                id="catalog-save"
                variant="primary"
                label="保存"
                disabled={busy() || !content().trim() || (props.tab === "prompts" && !name().trim())}
                onPress={submit}
              />
            </View>
          </View>
        </If>
        <If
          when={Boolean(page()?.rows.length)}
          else={
            <View class="items-center gap-2 rounded-xl border border-border p-6">
              <Icon name="list" size={20} />
              <Text testID="catalog-empty" class="text-sm text-muted-foreground">
                {"暂无" + title()}
              </Text>
            </View>
          }
        >
          <View class={compact() ? "gap-2" : "flex-row items-center gap-3"}>
            <View
              class={
                compact()
                  ? "h-10 flex-row items-center gap-2 rounded-[10px] border border-input bg-card px-3"
                  : "h-10 min-w-0 flex-1 flex-row items-center gap-2 rounded-[10px] border border-input bg-card px-3"
              }
              focusWithinStyle={focusRing()}
            >
              <Icon name="search" />
              <Input
                testID="catalog-search"
                value={query()}
                accessibilityLabel={"搜索" + title()}
                placeholder={"搜索" + title()}
                onChange={(e) => {
                  query.set(e.value)
                  limit.set(20)
                  expanded.set("")
                }}
                class="h-9 min-w-0 flex-1 text-sm text-foreground"
              />
              <If when={Boolean(query())}>
                <IconButton id="catalog-reset" icon="close" label="清空搜索" onPress={() => query.set("")} />
              </If>
            </View>
            <View class="flex-row items-center gap-2">
              <Text class="text-xs text-muted-foreground">筛选</Text>
              <SelectField
                width={144}
                id="catalog-filter"
                value={category() || "all"}
                label="筛选"
                options={options()}
                onChange={changeFilter}
              />
            </View>
          </View>
          <If when={!filtered().length}>
            <Text class="text-sm text-muted-foreground">没有匹配项</Text>
          </If>
          <View class="gap-2">
            <Each of={filtered().slice(0, limit())} key={(row) => row.id}>
              {(row, i) => (
                <View class={settingsCard}>
                  <View
                    testID={"catalog-card-" + i()}
                    role="button"
                    accessible
                    focusable
                    accessibilityLabel={row().title}
                    accessibilityState={{ expanded: expanded() === row().id }}
                    onPress={() => expanded.set(expanded() === row().id ? "" : row().id)}
                    focusVisibleStyle={focusRing()}
                    class="flex-row items-center gap-3 rounded-xl px-4 py-3 hover:bg-accent"
                  >
                    <View class="min-w-0 flex-1 gap-1">
                      <Text class="truncate text-sm font-medium text-foreground">{row().title}</Text>
                      <Text class="truncate text-xs text-muted-foreground">{row().summary}</Text>
                      <If when={row().fraction !== undefined}>
                        <View class="mt-1 h-1 rounded-full bg-secondary">
                          <View
                            class="h-1 rounded-full bg-primary"
                            style={{ width: ((row().fraction ?? 0) * 100 + "%") as `${number}%` }}
                          />
                        </View>
                      </If>
                    </View>
                    <View class="rounded-full bg-secondary px-2 py-1">
                      <Text class="text-xs text-foreground">{row().category}</Text>
                    </View>
                    <Icon name={expanded() === row().id ? "down" : "next"} size={14} />
                  </View>
                  <If when={expanded() === row().id}>
                    <View testID="catalog-detail" class="gap-2 border-t border-border px-4 py-3">
                      <Text class="text-sm leading-5 text-muted-foreground">{row().details.join("\n")}</Text>
                      <If
                        when={
                          props.tab === "mcp" ||
                          props.tab === "schedules" ||
                          (props.tab === "plugins" && ["nova", "jiandu"].includes(row().id))
                        }
                      >
                        <MoreInfo
                          base={props.base}
                          tab={props.tab}
                          id={row().id}
                          disabled={busy()}
                          stop={
                            props.tab === "schedules" && ordinarySchedule(row())
                              ? (run) => command.set(cancelRun(context(row()), row(), run))
                              : undefined
                          }
                        />
                      </If>
                      <If when={props.tab === "plugins" && ["jiandu", "nova"].includes(row().id)}>
                        <OfficialControls
                          context={context(row())}
                          id={row().id}
                          busy={busy()}
                          choose={(action) => command.set(action)}
                        />
                      </If>
                      <View class="flex-row flex-wrap justify-end gap-2">
                        <If when={canChangeWorkflow(row())}>
                          <Button
                            id="schedule-change-workflow"
                            label="更换工作流"
                            compact
                            disabled={busy()}
                            onPress={() => void chooseWorkflow(row())}
                          />
                        </If>
                        <Each of={actions(row())} key={(a) => a.id}>
                          {(act) => (
                            <Button
                              compact
                              id={"catalog-action-" + act().id}
                              label={act().title}
                              disabled={busy() || editing()}
                              onPress={() => command.set(act())}
                            />
                          )}
                        </Each>
                        <If when={Boolean(row().rename)}>
                          <Button
                            compact
                            id="catalog-rename"
                            label="重命名"
                            disabled={busy() || editing()}
                            onPress={() => {
                              name.set(row().title)
                              rename.set(row())
                            }}
                          />
                        </If>
                        <If when={Boolean(row().toggle)}>
                          <View class="flex-row justify-end">
                            <Button
                              compact
                              id="catalog-toggle"
                              label={operation(props.tab, row())}
                              disabled={busy() || editing()}
                              onPress={() => propose({ type: "toggle", entry: row() })}
                            />
                          </View>
                        </If>
                      </View>
                    </View>
                  </If>
                </View>
              )}
            </Each>
            <If when={filtered().length > limit()}>
              <Button id="catalog-more" label="加载更多" onPress={() => limit.set(limit() + 20)} />
            </If>
          </View>
        </If>
      </If>
      <If when={!!command()}>
        <CatalogDialog
          action={command()!}
          preflight={props.tab === "schedules" && command()?.preview ? previewEnabled : undefined}
          busy={writing()}
          dirty={commandDirty.set}
          cancel={closeCommand}
          submit={submitCommand}
        />
      </If>
      <If when={Boolean(rename())}>
        <Modal
          compact
          title="重命名"
          cancel={resetDraft}
          action="保存"
          disabled={busy() || !name().trim() || name().trim() === rename()?.title}
          confirm={() => {
            const entry = rename()
            if (!entry || busy()) return
            propose({ type: "rename", entry, name: name().trim() })
            resetDraft()
            void apply()
          }}
        >
          <Input
            testID="catalog-new-name"
            autoFocus
            accessibilityLabel="新名称"
            placeholder="新名称"
            value={name()}
            disabled={busy()}
            onChange={(e) => name.set(e.value)}
            class={settingsField}
            focusStyle={focusRing()}
          />
        </Modal>
      </If>
      <If when={Boolean(pending()) && pending()?.type !== "rename"}>
        <Modal
          compact
          title="确认更改"
          description={confirmation(props.tab, pending())}
          cancel={() => pending.set(null)}
          action="确认保存"
          danger={pending()?.type !== "prompt" && pending()?.type !== "mask"}
          disabled={busy()}
          confirm={() => void apply()}
        />
      </If>
    </View>
  )
}
