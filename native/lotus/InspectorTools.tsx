import { ManagerInspector } from "./ProjectWorkbench"
import { Button, Icon, IconButton, Modal, SelectField } from "../lotus-kit"
import { View, Text, signal, cleanup, computed, untracked } from "nsh"
import { text, type LabelKey } from "./preferences"
import { InspectorSupervisor } from "./InspectorSupervisor"
import { InspectorSummary } from "./InspectorSummary"
import {
  inspectorService,
  inspectorError,
  recoveryOptions,
  type RecoveryChoice,
  type InspectorHost,
  type InspectorClient,
} from "./InspectorService"
import type { SessionCompactionStatus } from "../../src/services/chat/compactionProtocol"

const muted = "text-xs text-muted-foreground",
  body = "text-sm text-foreground",
  bar = "flex-row flex-wrap items-center gap-2"
const strategies = {
  summary: "完整对话摘要",
  message_summary: "消息正文摘要",
  retrieval_window: "检索窗口",
  state_first: "状态优先",
}
const phases = {
  preparing: "准备中",
  validating: "核对输入",
  saving: "正在保存",
  summarizing: "生成摘要",
  merging: "合并摘要",
}
const outcomes = {
  failed: "压缩失败",
  failed_checkpoint: "未确认保存",
  reasoning_unsupported: "推理设置不兼容",
  timed_out: "已超时",
  skipped: "已跳过",
  cancelled: "已取消",
  background_failed: "后台压缩失败",
}
const names = {
  watch: "等待本轮选择",
  continue: "本轮不压缩，继续执行",
  compress_less: "本轮减少压缩",
  cancel: "取消压缩",
  manual: "手动压缩",
}
const descriptions = {
  watch: "如果本轮摘要未达到要求，等待你确认恢复方式。",
  continue: "按当前输入继续本轮执行，不更改后续策略。",
  compress_less: "保留更多原始上下文，只在本轮生效。",
  cancel: "中止当前准备阶段。保存开始后无法取消。",
  manual: "按会话当前策略压缩上下文，保留原始消息和输入草稿。生成摘要可能消耗模型额度。",
}
const events: Record<string, LabelKey> = {
  first_observation: "cache_diag_first",
  scope_changed: "cache_diag_route",
  epoch_changed: "cache_diag_epoch",
  prefix_changed: "cache_diag_changed",
  policy_changed: "cache_diag_policy",
  unexplained_read_drop: "cache_diag_drop",
  unchanged: "cache_diag_stable",
  missing_evidence: "cache_diag_unknown",
}
const sections: Record<string, LabelKey> = {
  tools: "cache_diag_tools",
  base: "cache_diag_base",
  core_directives: "cache_diag_core",
  paced_loop: "cache_diag_loop",
  system: "cache_diag_system",
  stable_message: "cache_diag_guide",
}
const resets: Record<string, LabelKey> = {
  compression: "cache_diag_compress",
  rollback: "cache_diag_rollback",
  hard_truncation: "cache_diag_truncate",
  cache_scope_changed: "cache_diag_scope",
  retention_limit: "cache_diag_limit",
  explicit_history_rewrite: "cache_diag_rewrite",
  provider_switch: "cache_diag_route",
}
const shown = (n: number | null | undefined) => (n == null ? "—" : String(n))
function Cache(props: { api: InspectorClient }) {
  const page = signal<Awaited<ReturnType<InspectorClient["cache"]>> | null>(null),
    loading = signal(false),
    error = signal(""),
    selected = signal("0")
  const calls = () => page()?.calls ?? [],
    active = () => calls()[Number(selected())]
  let live = true
  cleanup(() => {
    live = false
  })
  async function load() {
    if (loading()) return
    loading.set(true)
    error.set("")
    page.set(null)
    try {
      const data = await props.api.cache()
      if (live) {
        page.set(data)
        selected.set(String(Math.max(0, data.calls.length - 1)))
      }
    } catch (e) {
      if (live) error.set(inspectorError(e))
    } finally {
      if (live) loading.set(false)
    }
  }
  untracked(() => void load())
  const share = () => {
    const c = active()
    return !c?.input || c.read === null ? null : c.read / c.input
  }
  const data = computed(() => {
    const c = active()
    if (!c) return []
    return [
      [text("cache_diag_input"), shown(c.input)],
      [text("cache_diag_read"), shown(c.read)],
      [text("cache_diag_created"), shown(c.creation)],
      [text("cache_diag_write"), shown(c.write)],
      [text("cache_diag_decrease"), shown(c.read_drop)],
      ...(c.first_changed_section && Object.hasOwn(sections, c.first_changed_section)
        ? [[text("cache_diag_section"), text(sections[c.first_changed_section])]]
        : []),
      ...(c.reset && Object.hasOwn(resets, c.reset) ? [["重置", text(resets[c.reset])]] : []),
    ]
  })
  return (
    <View class="gap-2">
      <View class="flex-row items-center gap-2">
        <Text class="min-w-0 flex-1 text-xs text-muted-foreground">
          {error() ||
            (loading()
              ? "加载中…"
              : !page()?.enabled
                ? text("cache_diag_disabled")
                : !calls().length
                  ? text("cache_diag_empty")
                  : text("cache_diag_recent").replace("{{total}}", String(calls().length)))}
        </Text>
        <IconButton
          id="cache-refresh"
          label="刷新缓存诊断"
          icon="refresh"
          onPress={() => void load()}
          disabled={loading()}
        />
      </View>
      <If when={!!active()}>
        <SelectField
          id="cache-call"
          label="模型调用"
          compact
          value={selected()}
          onChange={selected.set}
          options={calls()
            .map((c, i) => ({
              value: String(i),
              label: i + 1 + " · " + new Date(c.ended_at).toLocaleString() + " · " + c.status,
            }))
            .reverse()}
        />
        <Text class={body}>
          {(share() === null ? "—" : Math.round(share()! * 1000) / 10 + "%") +
            " · " +
            text(
              active()?.effort_changed ? "cache_diag_effort" : (events[active()?.transition] ?? "cache_diag_unknown"),
            )}
        </Text>
        <If when={share() !== null}>
          <View class="h-1.5 overflow-hidden rounded-full bg-muted">
            <View
              class="h-full rounded-full bg-primary"
              style={{ width: ((share() ?? 0) * 100 + "%") as `${number}%` }}
            />
          </View>
        </If>
        <Each of={data()} key={(d) => d[0]}>
          {(d) => (
            <View class="flex-row gap-2">
              <Text class="min-w-0 flex-1 text-xs text-muted-foreground">{d()[0]}</Text>
              <Text class="text-xs text-foreground">{d()[1]}</Text>
            </View>
          )}
        </Each>
        <Text class={muted}>{(page()?.partial ? text("cache_diag_partial") : "") + text("cache_diag_note")}</Text>
      </If>
    </View>
  )
}
type Action = "manual" | RecoveryChoice
function Progress(props: { chat: InspectorHost; api: InspectorClient }) {
  const c = props.chat,
    api = props.api
  const status = signal<SessionCompactionStatus | null>(null),
    reading = signal(false),
    sending = signal(false),
    pending = signal(api.pending())
  const error = signal(""),
    notice = signal(""),
    confirm = signal<{ action: Action; attempt: string } | null>(null)
  const active = () => status()?.active,
    info = () => active()?.recovery ?? (!active() ? status()?.last_attempt?.recovery : undefined)
  const options = computed(() => recoveryOptions(status()))
  let live = true,
    readSeq = 0
  const current = () => live && api.valid()
  const disabled = () => sending() || reading() || c.busy() || !c.info()?.created
  const canManual = () => !!status() && !disabled() && !pending() && !active() && api.idle()
  async function load() {
    const seq = ++readSeq
    reading.set(true)
    try {
      const next = await api.status()
      if (current() && readSeq === seq) {
        status.set(next)
        pending.set(api.pending())
        error.set("")
      }
    } catch (e) {
      if (current() && readSeq === seq) {
        error.set(inspectorError(e))
        status.set(null)
      }
    } finally {
      if (live && readSeq === seq) reading.set(false)
    }
  }
  const timer = setInterval(() => {
    if (current() && !reading() && !sending() && !confirm() && (active() || pending() || c.running())) void load()
  }, 1800)
  cleanup(() => {
    live = false
    clearInterval(timer)
  })
  untracked(() => void load())
  function request(action: Action) {
    if (disabled() || (action === "manual" ? !canManual() : !options().includes(action))) return
    confirm.set({ action, attempt: active()?.id ?? "" })
  }
  async function submit() {
    const choice = confirm()
    if (!choice || disabled() || !current()) return
    const { action, attempt } = choice
    confirm.set(null)
    if (action === "manual" ? !canManual() : attempt !== active()?.id || !options().includes(action)) return
    if (action === "manual") pending.set(true)
    else sending.set(true)
    notice.set("")
    error.set("")
    try {
      if (action === "manual") {
        const result = await api.manual()
        if (!current()) return
        notice.set(
          result.status === "unchanged"
            ? "当前上下文无需压缩。"
            : "已压缩 · " +
                Math.round(result.usage_before_percent) +
                "% → " +
                Math.round(result.usage_after_percent) +
                "%",
        )
      } else {
        await api.recover(attempt, action)
        if (!current()) return
        notice.set(action === "cancel" ? "已请求取消压缩。" : "已提交本轮选择。")
      }
      if (current()) c.refreshCurrent()
    } catch (e) {
      if (current()) notice.set(inspectorError(e, true))
    } finally {
      if (current()) {
        pending.set(api.pending())
        if (action !== "manual") sending.set(false)
        await load()
      }
    }
  }
  const progress = () => {
    const a = active()
    return a
      ? phases[a.phase] +
          ("part" in a ? " " + a.part + "/" + a.total : "") +
          " · " +
          Math.round(a.elapsed_ms / 1000) +
          " 秒"
      : ""
  }
  return (
    <View class="gap-2">
      <View class="flex-row items-center gap-2">
        <Text class="min-w-0 flex-1 text-sm font-medium text-foreground">
          {status() ? strategies[status()!.configured_strategy] : "压缩状态"}
        </Text>
        <IconButton
          id="compact-refresh"
          label="刷新压缩状态"
          icon="refresh"
          disabled={reading() || sending()}
          onPress={() => void load()}
        />
      </View>
      <If when={!!error()}>
        <Text testID="compact-error" class="text-xs text-destructive">
          {error()}
        </Text>
      </If>
      <If when={!!status()}>
        <If
          when={!!active() || pending()}
          else={
            <View class="gap-2">
              <If when={!!status()?.applied}>
                <Text class={muted}>
                  {"上次应用 · " +
                    strategies[status()!.applied!.strategy] +
                    (status()?.applied?.compressed_less ? " · 减少压缩" : "")}
                </Text>
              </If>
              <If when={!!status()?.last_attempt}>
                <Text class={muted}>{"最近尝试 · " + outcomes[status()!.last_attempt!.outcome]}</Text>
              </If>
              <View class={bar}>
                <Button
                  id="compact-manual"
                  compact
                  label={names.manual}
                  disabled={!canManual()}
                  onPress={() => request("manual")}
                />
              </View>
            </View>
          }
        >
          <Text class={body}>{progress() || "正在准备压缩…"}</Text>
          <If when={!!active()?.background}>
            <Text class={muted}>{text("compact_background")}</Text>
          </If>
        </If>
        <If when={!!info()}>
          <Text class={body}>
            {text(
              info()?.reason === "above_target"
                ? "compact_recovery_above"
                : info()?.reason === "deadline"
                  ? "compact_recovery_timeout"
                  : "compact_recovery_floor",
            )}
          </Text>
          <Text class={muted}>
            {"输入 " +
              shown(info()?.verified_input_tokens ?? info()?.estimated_input_tokens) +
              " · 上限 " +
              shown(info()?.input_limit) +
              " · 目标 " +
              shown(info()?.target_tokens)}
          </Text>
          <If when={info()?.projected_tokens != null}>
            <Text class={muted}>{"压缩后预计 " + shown(info()?.projected_tokens) + " tokens"}</Text>
          </If>
          <If when={info()?.dispatch === "cannot_fit"}>
            <Text class={muted}>{text("compact_recovery_cannot_fit")}</Text>
          </If>
          <If when={info()?.dispatch === "awaiting_choice"}>
            <Text class={muted}>{text("compact_recovery_pending")}</Text>
          </If>
        </If>
        <View class={bar}>
          <Each of={options()} key={(k) => k}>
            {(k) => (
              <Button
                id={"compact-" + k()}
                compact
                label={names[k()]}
                disabled={disabled()}
                onPress={() => request(k())}
              />
            )}
          </Each>
        </View>
      </If>
      <If when={!!notice()}>
        <Text testID="compact-notice" class={muted}>
          {notice()}
        </Text>
      </If>
      <If when={!!confirm()}>
        <Modal
          compact
          title={names[confirm()!.action]}
          description={descriptions[confirm()!.action]}
          action={names[confirm()!.action]}
          disabled={disabled()}
          cancel={() => confirm.set(null)}
          confirm={() => void submit()}
        />
      </If>
    </View>
  )
}
function Inspector(props: { chat: InspectorHost }) {
  let live = true
  const api = inspectorService(props.chat, () => live)
  cleanup(() => {
    live = false
  })
  const c = props.chat,
    open = signal("")
  const panels = [
    ...(c.features().includes("session_compaction_status") ? [{ key: "compact", name: "上下文管理" }] : []),
    ...(c.features().includes("session_compaction_history")
      ? [{ key: "history", name: text("summary_history_title") }]
      : []),
    { key: "cache", name: text("cache_diag_title") },
    ...(c.selected() === "bamboo-default-supervisor" ? [{ key: "supervisor", name: "Supervisor 管理范围" }] : []),
  ]
  return (
    <View class="gap-1 border-t border-border pt-2">
      <If when={!!c.info()?.projectId && !!c.openWork && !!c.select}>
        <ManagerInspector chat={c} />
      </If>
      <Each of={panels} key={(p) => p.key}>
        {(p) => (
          <View class="gap-1">
            <View
              testID={"inspector-" + p().key}
              role="button"
              focusable
              accessible
              accessibilityLabel={p().name}
              accessibilityState={{ expanded: open() === p().key }}
              class="h-9 flex-row items-center gap-2 rounded-lg px-2 hover:bg-accent focus:bg-accent"
              onPress={() => open.set(open() === p().key ? "" : p().key)}
            >
              <Icon name={p().key === "cache" ? "database" : p().key === "history" ? "book" : "gauge"} size={15} />
              <Text class="min-w-0 flex-1 text-sm font-medium text-foreground">{p().name}</Text>
              <Icon name={open() === p().key ? "down" : "next"} size={14} />
            </View>
            <If when={open() === p().key}>
              <View class="gap-2 rounded-xl border border-border bg-card p-3">
                <If when={p().key === "compact"}>
                  <Progress chat={c} api={api} />
                </If>
                <If when={p().key === "history"}>
                  <InspectorSummary chat={c} api={api} />
                </If>
                <If when={p().key === "supervisor"}>
                  <InspectorSupervisor api={api} />
                </If>
                <If when={p().key === "cache"}>
                  <Cache api={api} />
                </If>
              </View>
            </If>
          </View>
        )}
      </Each>
    </View>
  )
}
export function InspectorTools(props: { chat: InspectorHost }) {
  const c = props.chat
  return (
    <If when={!!c.base() && !!c.selected() && c.owner() && !c.connecting() && !!c.info()}>
      <Each
        of={[
          JSON.stringify([
            c.base(),
            c.selected(),
            c.info()?.created,
            c.info()?.projectId,
            c
              .features()
              .filter((f) => f.startsWith("session_compaction_"))
              .sort(),
          ]),
        ]}
        key={(v) => v}
      >
        {() => <Inspector chat={c} />}
      </Each>
    </If>
  )
}
