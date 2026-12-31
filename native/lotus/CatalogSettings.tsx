import { Button, Card, focusRing, Icon, IconButton, Modal, SelectField, TextField } from "../lotus-kit"
import { CatalogAdmin } from "./CatalogAdmin"
import { PluginConnections } from "./PluginConnections"
import { SkillSettings } from "./SkillSettings"
import type { Conversation } from "./conversation"
import { mcpImport } from "./CatalogMcpImport"
import { ProjectMemories } from "./CatalogMemories"
import { SettingError, object, unconfirmed } from "./ProviderAPI"
import { OfficialControls } from "./CatalogOfficial"
import { CatalogDialog } from "./CatalogDialog"
import { mcpEditor, mcpOperation } from "./CatalogMcp"
import { createMcpEdits, McpReceiptError } from "./McpReceipts"
import { pluginEditor } from "./CatalogPlugins"
import { scheduleEditor, runSchedule, workflowScheduleEditor, cancelRun, ordinarySchedule } from "./CatalogSchedule"
import { promptAction, ruleAction, removeItem, type Context, type Action, type Values } from "./CatalogActions"
import type { PermissionMode } from "./BambooSession"
import { cleanup, computed, effect, signal, Text, untracked, View, windowSize } from "nsh"
import { text, localize as l } from "./preferences"
import { nativeText } from "./locales/native"
import { catalog } from "./locales/catalog"
import { jianduText } from "./locales/jiandu"
import { permissionModes } from "../../src/shared/i18n/permissionModes"
import { uiZhCn } from "../../src/shared/i18n/resources/ui-zh-CN"
import {
  inspectCatalog,
  loadCatalog,
  loadRuns,
  original,
  type ScheduleRun,
  saveCatalog,
  type Change,
  type Entry,
  type Page,
} from "./CatalogService"

interface CatalogProps {
  chat?: Conversation
  secondary?: Conversation
  onMcp?: () => void
  sessionId?: string
  tab: string
  base: string
  onWriting?: (writing: boolean) => void
  onDirty?: (dirty: boolean) => void
  onSaved?: (mode: PermissionMode) => void
  onPolicyUnknown?: () => void
}
const modes = () => permissionModes.map(({ value, label, hint }) => ({ value, label: text(label), hint: text(hint) }))
const labels: Record<string, () => string> = {
  mcp: () => catalog("mcp"),
  plugins: () => catalog("plugins"),
  prompts: () => text("system_prompt_0894b78b"),
  schedules: () => text("scheduled_tasks_3c39e9bd"),
  jiandu: () => text("settings_group_tasks"),
  permissions: () => catalog("rules"),
  masking: () => text("keyword_masking_62e701d9"),
}
const choices = () => [
  { value: "on", label: text("supervisor_approval_handoff_on") },
  { value: "off", label: text("supervisor_approval_handoff_off") },
]
const matchTypes = () => [
  { value: "exact", label: catalog("exact") },
  { value: "regex", label: catalog("regex") },
]
const operation = (tab: string, row: Entry) =>
  tab === "mcp"
    ? row.toggle?.enabled
      ? nativeText("disconnect")
      : nativeText("connect")
    : tab === "schedules"
      ? row.toggle?.enabled
        ? catalog("pause")
        : text("session_loop_resume")
      : row.toggle?.enabled
        ? text("disable_4e6fd0e2")
        : text("enable_action")
const handoff = () => text("supervisor_approval_handoff_description")
const confirmation = (tab: string, change: Change | null) => {
  if (!change) return ""
  if (change.type === "toggle") {
    const target = change.plugin ? "mcp" : tab
    const action = operation(target, change.entry)
    const impact =
      target === "mcp"
        ? change.entry.toggle?.enabled
          ? catalog("mcpStop")
          : catalog("mcpStart")
        : change.entry.toggle?.enabled
          ? catalog("pauseHint")
          : catalog("resumeHint") + "\n" + change.entry.summary
    const name = change.plugin
      ? change.plugin.title + " · " + change.entry.title + " (" + change.entry.id + ")"
      : change.entry.title
    return (
      l(
        action + "「" + name + "」？",
        action + " “" + name + "”? ",
        action + "「" + name + "」？",
        "「" + name + "」を" + action + "？",
        action + " « " + name + " » ? ",
        "“" + name + "” " + action + "? ",
      ) + impact
    )
  }
  if (change.type === "ask") return catalog("askHint")
  if (change.type === "rename") return ""
  if (change.type === "mode") {
    const selected = modes().find((m) => m.value === change.value)
    return (
      catalog("modeChange").replace("{{value}}", () => selected?.label ?? "") +
      (selected?.hint ?? "") +
      " " +
      catalog("modeImpact")
    )
  }
  if (change.type === "handoff") return change.value ? l("开启后，", "", "開啟後，") + handoff() : catalog("handoffOff")
  if (change.type === "mask")
    return catalog("maskChange").replace("{{value}}", () => catalog(change.match === "regex" ? "regex" : "exact"))
  return catalog("promptChange").replace("{{value}}", () => change.name)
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
  const label = () =>
    props.tab === "mcp" ? catalog("tools") : props.tab === "schedules" ? text("runs_6e55e0f2") : catalog("official")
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
          status.set(result.length ? text("runs_6e55e0f2") + " · " + result.length : text("no_runs_yet_6c3df58b"))
        }
        return
      }
      const description = await inspectCatalog(props.base, props.tab, props.id)
      if (!disposed) status.set(description)
    } catch {
      if (!disposed) status.set(catalog("retry"))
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
          label={loading() ? catalog("loading") : label()}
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
                  label={catalog("stop")}
                  disabled={props.disabled || loading()}
                  onPress={() => props.stop?.(r())}
                />
              </View>
            </If>
          </View>
        )}
      </Each>
      <If when={runs().length > limit()}>
        <Button id="schedule-more" compact label={catalog("moreRuns")} onPress={() => limit.update((n) => n + 10)} />
      </If>
    </View>
  )
}
const saving = new Set<string>()
export function CatalogSettings(props: CatalogProps) {
  return (
    <If when={props.tab === "skills"} else={<GenericCatalog {...props} />}>
      <SkillSettings base={props.base} chat={props.chat} secondary={props.secondary} onWriting={props.onWriting}
        onDirty={props.onDirty} onMcp={props.onMcp} />
    </If>
  )
}

function GenericCatalog(props: CatalogProps) {
  const mcp = signal<ReturnType<typeof createMcpEdits> | null>(null)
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
    { label: catalog("all"), value: "all" },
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
  const savedMode = () => modes().find((m) => m.value === policy()?.mode)
  const dirty = () =>
    commandDirty() || (editing() && Boolean(name() || content())) || Boolean(rename() && name() !== rename()?.title)
  const busy = () => loading() || writing()
  const addTitle = () =>
    props.tab === "prompts"
      ? catalog("newPrompt")
      : props.tab === "permissions"
        ? catalog("newApproval")
        : catalog("newRule")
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
  const title = () => labels[props.tab]()
  const searchHint = () =>
    l(
      "搜索" + title(),
      "Search " + title(),
      "搜尋" + title(),
      title() + "を検索",
      "Rechercher dans " + title(),
      title() + " खोजें",
    )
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
      if (tab === "mcp" && !mcp()?.current()) mcp.set(createMcpEdits(base))
      const result = tab === "mcp"
        ? await mcp()!.read(() => seq === generation)
        : { page: await loadCatalog(base, tab), notice: "" }
      if (seq === generation) {
        loadedTab = tab
        page.set(result.page)
        notice.set(result.notice)
      }
    } catch (failure) {
      if (seq === generation) error.set(failure instanceof McpReceiptError ? failure.message : catalog("loadError"))
    } finally {
      if (seq === generation) loading.set(false)
    }
  }
  effect(() => {
    const { base, tab } = props
    untracked(() => {
      mcp.set(null)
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
      if (seq === generation) error.set(catalog("summaryError"))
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
      if (seq === generation) error.set(e instanceof SettingError ? e.message : catalog("workflowError"))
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
    if (timing === uiZhCn.schedule_preview_no_occurrence) throw new SettingError(text("schedule_preview_no_occurrence"))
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
          mcpEditor(ctx, mcp()!),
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
      if (tab === "mcp" && task.id === "remove") mcp()?.forget(expanded())
      closeCommand()
      resetFilter()
      page.set(result.page)
      notice.set(result.notice ?? catalog("saveSuccess"))
      if (result.page.policy) props.onSaved?.(result.page.policy.mode)
    } catch (failure) {
      if (!active()) return
      if (failure instanceof SettingError && failure.message !== unconfirmed) throw failure
      // Never replay a possibly accepted mutation. Require a fresh inventory first.
      closeCommand()
      page.set(null)
      error.set(failure instanceof McpReceiptError ? failure.message : unconfirmed)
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
      error.set(catalog("pending"))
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
        notice.set(catalog("saveSuccess"))
        if (result.policy) props.onSaved?.(result.policy.mode)
      }
    } catch {
      if (active()) {
        if (task.type === "mode") props.onPolicyUnknown?.()
        page.set(null)
        error.set(catalog("unconfirmed"))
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
          {props.tab === "permissions" ? catalog("approval") : props.tab === "jiandu" ? catalog("overview") : title()}
          {page() && props.tab !== "jiandu" && props.tab !== "permissions" ? "  ·  " + page()!.rows.length : ""}
        </Text>
        <If when={Boolean(page()) && !editing() && canAdd() && !rename()}>
          <Button compact id="catalog-add" variant="primary" label={addTitle()} disabled={busy()} onPress={startEdit} />
        </If>
        <If when={!!page() && props.tab === "mcp"}>
          <Button
            compact
            id="catalog-import"
            label={text("import_json_8f6e8682")}
            disabled={busy()}
            onPress={() => command.set(mcpImport(context()))}
          />
        </If>
        <If when={!!page() && props.tab === "schedules"}>
          <Button
            compact
            id="schedule-workflow"
            label={catalog("workflow")}
            disabled={busy()}
            onPress={() => void chooseWorkflow()}
          />
        </If>
        <If when={!!page() && ["mcp", "plugins", "schedules"].includes(props.tab)}>
          <Button
            compact
            id="catalog-create"
            label={
              props.tab === "mcp"
                ? catalog("addServer")
                : props.tab === "plugins"
                  ? text("install_plugin_edc3f028")
                  : catalog("addTask")
            }
            variant="primary"
            disabled={busy()}
            onPress={() =>
              command.set(
                props.tab === "mcp"
                  ? mcpEditor(context(), mcp()!)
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
          label={text("refresh_aee88743")}
          disabled={busy() || Boolean(rename())}
          onPress={() => void refresh()}
        />
      </View>
      <If when={!!mcp()?.warning()}>
        <Text testID="mcp-receipt" class="text-sm text-destructive">{mcp()?.warning()}</Text>
      </If>
      <If when={Boolean(error())}>
        <Text testID="catalog-error" class="text-sm text-destructive">
          {error()}
        </Text>
      </If>
      <If when={Boolean(notice() || busy())}>
        <Text class="text-sm text-muted-foreground">
          {loading() ? catalog("loading") : writing() ? text("supervisor_sessions_saving") : notice()}
        </Text>
      </If>
      <If when={props.tab === "jiandu" && !!page()}>
        <Each of={[JSON.stringify([props.base, props.sessionId])]} key={(key) => key}>
          {() => (
            <View class="items-start gap-2">
              <If when={page()?.memoryIssue && page()?.memoryIssue !== "request_failed"}>
                <Text class="text-sm text-destructive" testID="catalog-error">
                  {page()?.memoryIssue === "access_denied" ? jianduText("access_denied") :
                    page()?.memoryIssue === "malformed_response" ? jianduText("malformed_response") : jianduText("unavailable")}
                </Text>
              </If>
              <If when={!page()?.memoryIssue || page()?.memoryIssue === "request_failed"}>
                <OfficialControls context={context()} id="jiandu" busy={busy()} choose={(action) => command.set(action)} />
              </If>
              <If when={!!page()?.memoryIssue}>
                <Button compact id="memory-retry" label={jianduText("retry")} disabled={busy()} onPress={() => void refresh()} />
              </If>
            </View>
          )}
        </Each>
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
      <If when={Boolean(page()) && !page()?.memoryIssue}>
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
                      {text("plugin_official")}
                    </Text>
                  </View>
                  <Text class="text-xs text-muted-foreground">
                    {v() === "nova" ? text("plugin_nova_subtitle") : text("plugin_jiandu_subtitle")} ·{" "}
                    {catalog("missing")}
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
          <Card>
            <Text class="text-sm font-semibold text-foreground">{catalog("defaultPermission")}</Text>
            <SelectField
              id="catalog-mode"
              label={catalog("defaultPermission")}
              disabled={busy() || editing()}
              options={modes()}
              value={policy()?.mode ?? ""}
              onChange={(value) => propose({ type: "mode", value })}
            />
            <Text class="text-xs leading-5 text-muted-foreground">{savedMode()?.hint}</Text>
            <If when={policy()?.handoff !== undefined}>
              <View class="gap-2 border-t border-border pt-3">
                <Text class="text-sm font-semibold text-foreground">{text("supervisor_approval_handoff_setting")}</Text>
                <SelectField
                  id="catalog-handoff"
                  label={text("supervisor_approval_handoff_setting")}
                  disabled={busy() || editing()}
                  options={choices()}
                  value={policy()?.handoff ? "on" : "off"}
                  onChange={(value) => propose({ type: "handoff", value: value === "on" })}
                />
                <Text class="text-xs leading-5 text-muted-foreground">{handoff()}</Text>
              </View>
            </If>
          </Card>
        </If>
        <If when={Boolean(page()?.summary)}>
          <Text class="text-sm leading-5 text-muted-foreground">{page()?.summary}</Text>
        </If>
        <If when={editing()}>
          <Card>
            <Text class="text-sm font-semibold text-foreground">{addTitle()}</Text>
            <If
              when={props.tab === "prompts"}
              else={
                <>
                  <If
                    when={props.tab === "masking"}
                    else={
                      <TextField
                        testID="catalog-rule"
                        accessibilityLabel={catalog("rule")}
                        placeholder={catalog("ruleExample")}
                        value={content()}
                        disabled={busy()}
                        onChange={(e) => content.set(e.value)}
                        focusStyle={focusRing()}
                      />
                    }
                  >
                    <Text class="text-xs text-muted-foreground">{catalog("matchType")}</Text>
                    <SelectField
                      id="catalog-match"
                      label={catalog("matchType")}
                      value={match()}
                      options={matchTypes()}
                      disabled={busy()}
                      onChange={match.set}
                    />
                    <TextField
                      masked
                      testID="catalog-pattern"
                      accessibilityLabel={catalog("pattern")}
                      placeholder={catalog("maskHint")}
                      value={content()}
                      disabled={busy()}
                      onChange={(e) => content.set(e.value)}
                      focusStyle={focusRing()}
                    />
                  </If>
                </>
              }
            >
              <TextField
                testID="catalog-name"
                accessibilityLabel={text("name_d44e9b3d")}
                placeholder={text("name_d44e9b3d")}
                value={name()}
                disabled={busy()}
                onChange={(e) => name.set(e.value)}
                focusStyle={focusRing()}
              />
              <TextField
                testID="catalog-content"
                accessibilityLabel={text("prompt_content_cc1ab53a")}
                placeholder={text("prompt_content_cc1ab53a")}
                variant="textarea"
                value={content()}
                disabled={busy()}
                onChange={(e) => content.set(e.value)}
                class="h-28 py-2"
                focusStyle={focusRing()}
              />
            </If>
            <View class="flex-row justify-end gap-2">
              <Button
                compact
                id="catalog-cancel"
                label={text("cancel_2cd0f3be")}
                disabled={busy()}
                onPress={resetDraft}
              />
              <Button
                compact
                id="catalog-save"
                variant="primary"
                label={text("save_a3030bf8")}
                disabled={busy() || !content().trim() || (props.tab === "prompts" && !name().trim())}
                onPress={submit}
              />
            </View>
          </Card>
        </If>
        <If
          when={Boolean(page()?.rows.length)}
          else={
            <View class="items-center gap-2 rounded-xl border border-border p-6">
              <Icon name="list" size={20} />
              <Text testID="catalog-empty" class="text-sm text-muted-foreground">
                {l(
                  "暂无" + title(),
                  "No entries yet",
                  "目前沒有" + title(),
                  "項目はまだありません",
                  "Aucun élément",
                  "अभी कोई प्रविष्टि नहीं",
                )}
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
              <TextField
                testID="catalog-search"
                value={query()}
                accessibilityLabel={searchHint()}
                placeholder={searchHint()}
                onChange={(e) => {
                  query.set(e.value)
                  limit.set(20)
                  expanded.set("")
                }}
                variant="plain"
                class="h-9 min-w-0 flex-1"
              />
              <If when={Boolean(query())}>
                <IconButton
                  id="catalog-reset"
                  icon="close"
                  label={text("clear_search_b6f00afa")}
                  onPress={() => query.set("")}
                />
              </If>
            </View>
            <View class="flex-row items-center gap-2">
              <Text class="text-xs text-muted-foreground">{catalog("filter")}</Text>
              <SelectField
                width={144}
                id="catalog-filter"
                value={category() || "all"}
                label={catalog("filter")}
                options={options()}
                onChange={changeFilter}
              />
            </View>
          </View>
          <If when={!filtered().length}>
            <Text class="text-sm text-muted-foreground">{catalog("noMatch")}</Text>
          </If>
          <View class="gap-2">
            <Each of={filtered().slice(0, limit())} key={(row) => row.id}>
              {(row, i) => (
                <Card gap={0} padding={0}>
                  <View
                    testID={"catalog-card-" + i()}
                    role="button"
                    accessible
                    focusable
                    accessibilityLabel={props.tab === "mcp" ? row().title + " · " + row().summary : row().title}
                    accessibilityState={{ expanded: expanded() === row().id }}
                    onPress={() => expanded.set(expanded() === row().id ? "" : row().id)}
                    focusVisibleStyle={focusRing()}
                    class="flex-row items-center gap-3 rounded-xl px-4 py-3 hover:bg-accent"
                  >
                    <View class="min-w-0 flex-1 gap-1">
                      <Text class="truncate text-sm font-medium text-foreground">{row().title}</Text>
                      <Text class={props.tab === "mcp" ? "text-xs text-muted-foreground" : "truncate text-xs text-muted-foreground"}>
                        {row().summary}
                      </Text>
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
                      <If when={props.tab === "plugins" && !!row().connections}>
                        <PluginConnections
                          app={row()}
                          disabled={busy() || !!pending()}
                          onChange={(entry) => propose({ type: "toggle", entry, plugin: row() })}
                        />
                      </If>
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
                            label={catalog("changeFlow")}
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
                            label={text("rename_0d0cbac2")}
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
                </Card>
              )}
            </Each>
            <If when={filtered().length > limit()}>
              <Button id="catalog-more" label={text("project_work_more")} onPress={() => limit.set(limit() + 20)} />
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
          title={text("rename_0d0cbac2")}
          cancel={resetDraft}
          action={text("save_a3030bf8")}
          disabled={busy() || !name().trim() || name().trim() === rename()?.title}
          confirm={() => {
            const entry = rename()
            if (!entry || busy()) return
            propose({ type: "rename", entry, name: name().trim() })
            resetDraft()
            void apply()
          }}
        >
          <TextField
            testID="catalog-new-name"
            autoFocus
            accessibilityLabel={text("share_new_name")}
            placeholder={text("share_new_name")}
            value={name()}
            disabled={busy()}
            onChange={(e) => name.set(e.value)}
            focusStyle={focusRing()}
          />
        </Modal>
      </If>
      <If when={Boolean(pending()) && pending()?.type !== "rename"}>
        <Modal
          compact
          title={text("supervisor_sessions_confirm")}
          description={confirmation(props.tab, pending())}
          cancel={() => pending.set(null)}
          action={catalog("confirmSave")}
          danger={pending()?.type !== "prompt" && pending()?.type !== "mask"}
          disabled={busy()}
          confirm={() => void apply()}
        />
      </If>
    </View>
  )
}
