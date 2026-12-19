import { Text, View, signal, computed, cleanup, untracked } from "nsh"
import { Input } from "nsh/base"
import { summaryDiff } from "../../src/solid/workbench/inspector/summaryDiff"
import type { CompactionHistory } from "../../src/services/chat/compactionProtocol"
import { text } from "./preferences"
import { Button, Modal } from "./ui"
import { SelectField } from "./SelectField"
import { IconButton } from "./Icons"
import { inspectorError, type HistoryAction, type InspectorClient, type InspectorHost } from "./InspectorService"

const muted = "text-xs text-muted-foreground",
  body = "text-sm text-foreground",
  title = "text-sm font-medium text-foreground",
  bar = "flex-row flex-wrap items-center gap-2"
const modelLabels = {
  goal_missing: "model_review_goal",
  condition_lost: "model_review_condition",
  meaning_changed: "model_review_meaning",
  withdrawal_ignored: "model_review_withdrawal",
  completion_overstated: "model_review_completion",
} as const
const errors = {
  provider: "model_review_provider",
  invalid: "model_review_invalid",
  incomplete: "model_review_incomplete",
  timed_out: "model_review_timeout",
} as const
const strategyNames = {
  summary: "完整摘要",
  message_summary: "消息摘要",
  retrieval_window: "检索窗口",
  state_first: "状态优先",
}
const format = (s: string) => new Date(s).toLocaleString()
export function InspectorSummary(props: { chat: InspectorHost; api: InspectorClient }) {
  const c = props.chat,
    api = props.api
  const history = signal<CompactionHistory | null>(null),
    revision = () => history()?.revision
  const pending = signal<HistoryAction | null>(null),
    busy = signal(false),
    error = signal(""),
    notice = signal(""),
    draft = signal("")
  const section = signal("current"),
    version = signal(""),
    eventId = signal(""),
    source = signal("")
  const profile = () => history()?.current,
    review = () => history()?.model_review,
    semantic = () => history()?.review
  const cap = () => history()?.capabilities
  const old = () => history()?.versions.find((v) => String(v.version) === version())
  const event = () => history()?.events.find((e) => e.id === eventId())
  const excerpt = computed(() => history()?.sources.filter((e) => e.event === eventId()) ?? [])
  const preview = () => excerpt().find((e) => e.id === source())
  const diff = computed(() =>
    section() === "earlier" && old() && profile() ? summaryDiff(old()!.content, profile()!.content) : undefined,
  )
  const blocked = () => busy() || !!error() || c.busy() || api.pending() || !c.info()?.created
  const locked = () => blocked() || !api.idle() || review()?.status === "running"
  const modelInfo = () => text("model_review_scope").replace("{{count}}", String(review()?.sources ?? 0))
  const tabs = computed(() => [
    { value: "current", label: "当前摘要" },
    ...(semantic() || review() ? [{ value: "review", label: "摘要核对与模型复核" }] : []),
    ...(profile() && history()?.versions.length ? [{ value: "earlier", label: text("summary_history_earlier") }] : []),
    { value: "events", label: "压缩记录与来源" },
  ])
  let live = true,
    polling = false,
    seq = 0
  cleanup(() => {
    live = false
    seq++
  })
  const current = () => live && api.valid()
  function adopt(next: CompactionHistory) {
    history.set(next)
    if (!tabs().some((t) => t.value === section())) section.set("current")
    if (!event()) eventId.set(next.events[0]?.id || "")
    if (!old()) version.set(String(next.versions[0]?.version ?? ""))
    if (!preview()) source.set(excerpt()[0]?.id || "")
  }
  async function load() {
    if (busy() || !current()) return
    busy.set(true)
    error.set("")
    notice.set("")
    seq++
    try {
      const data = await api.history()
      if (current()) adopt(data)
    } catch (e) {
      if (current()) {
        history.set(null)
        error.set(inspectorError(e))
      }
    } finally {
      if (live) busy.set(false)
    }
  }
  async function poll() {
    const r = review(),
      stamp = seq
    if (!current() || busy() || polling || error() || pending() || r?.status !== "running" || !r.attempt) return
    polling = true
    try {
      if (!(await api.reviewRunning(r.attempt)) && current() && stamp === seq) await load()
    } catch {
      if (current() && stamp === seq) error.set(text("model_review_unknown"))
    } finally {
      polling = false
    }
  }
  const timer = setInterval(() => void poll(), 1500)
  cleanup(() => clearInterval(timer))
  untracked(() => void load())
  const label = () => {
    const req = pending()
    switch (req?.action) {
      case "edit":
        return text("summary_history_edit")
      case "reopen":
        return text("summary_history_reopen")
      case "pin":
        return text(req.pinned ? "summary_history_pin" : "summary_history_unpin")
      case "review":
        return text("model_review_start")
      case "stop-review":
        return text("model_review_cancel")
      case "restore":
        return text("summary_history_restore")
      case "rebuild":
        return text("summary_history_retry")
      default:
        return ""
    }
  }
  const detail = () => {
    switch (pending()?.action) {
      case "edit":
        return "仅修改当前上下文摘要，保留原始会话记录。"
      case "reopen":
        return text("summary_history_confirm")
      case "pin":
        return preview()?.preview
      case "review":
        return modelInfo()
      case "stop-review":
        return text("model_review_running")
      case "restore":
        return "用已选择的先前版本替换当前摘要。"
      case "rebuild":
        return "使用原始消息重新生成此段，可能消耗模型额度。"
      default:
        return ""
    }
  }
  function request(action: HistoryAction) {
    if (!current() || !revision() || (action.action === "stop-review" ? blocked() : locked())) return
    if (action.action === "edit") draft.set(action.content)
    pending.set(action)
  }
  const invalid = () =>
    (pending()?.action === "stop-review" ? blocked() : locked()) ||
    (pending()?.action === "edit" &&
      (!draft().trim() || draft() === profile()?.content || new TextEncoder().encode(draft()).length > 65536))
  async function submit() {
    const observed = history(),
      action = pending()
    if (!current() || !action || !observed || invalid()) return
    busy.set(true)
    error.set("")
    notice.set("")
    seq++
    const editing = action.action === "edit"
    const reviewing = action.action === "review" || action.action === "stop-review"
    try {
      await api.change(observed, editing ? { action: "edit", content: draft() } : action)
      if (!current()) return
      pending.set(null)
      draft.set("")
      if (!reviewing) c.refreshCurrent()
      const next = await api.history()
      if (!current()) return
      adopt(next)
      if (!reviewing)
        notice.set(
          next.revision !== observed.revision ? text("summary_history_changed") : "操作已提交，请核对当前版本。",
        )
    } catch (e) {
      if (current()) {
        error.set(inspectorError(e, true))
        if (!editing) pending.set(null)
        if (e instanceof Error && e.message === "denied") {
          history.set(null)
          draft.set("")
          pending.set(null)
        }
      }
    } finally {
      if (live) busy.set(false)
    }
  }
  return (
    <View class="gap-2">
      <View class="flex-row items-center gap-2">
        <View class="min-w-0 flex-1">
          <SelectField
            id="summary-tab"
            compact
            label="查看摘要详情"
            options={tabs()}
            value={section()}
            disabled={busy() || !history()}
            onChange={section.set}
          />
        </View>
        <IconButton
          id="summary-refresh"
          label="刷新摘要历史"
          icon="refresh"
          disabled={busy()}
          onPress={() => void load()}
        />
      </View>
      <If when={busy()}>
        <Text class={muted}>请稍候…</Text>
      </If>
      <If when={!!error()}>
        <Text testID="summary-error" class="text-xs text-destructive">
          {error()}
        </Text>
      </If>
      <If when={!!notice()}>
        <Text testID="summary-notice" class={muted}>
          {notice()}
        </Text>
      </If>
      <If when={!!history()}>
        <If when={section() === "current"}>
          <If when={!!profile()} else={<Text class={muted}>暂无当前摘要</Text>}>
            <Text class={muted}>
              {(profile()?.info ? "v" + profile()!.info!.number + " · " : "") +
                profile()?.tokens +
                " tokens · " +
                format(profile()!.updated_at)}
            </Text>
            <Text testID="summary-current" class={body}>
              {profile()?.content}
            </Text>
          </If>
          <View class={bar}>
            <If when={cap()?.edit && !!profile()}>
              <Button
                id="summary-edit"
                label={text("summary_history_edit")}
                compact
                disabled={locked()}
                onPress={() => request({ action: "edit", content: profile()!.content })}
              />
            </If>
            <If when={cap()?.reopen}>
              <Button
                id="summary-reopen"
                label={text("summary_history_reopen")}
                compact
                disabled={locked()}
                onPress={() => request({ action: "reopen" })}
              />
            </If>
          </View>
        </If>
        <If when={section() === "review"}>
          <If when={!!semantic()}>
            <Text class={title}>{text("semantic_title")}</Text>
            <Text class={muted}>
              {"目标 " +
                semantic()?.goals +
                " · 约束 " +
                semantic()?.constraints +
                " · 撤销 " +
                semantic()?.withdrawn +
                " · 任务 " +
                semantic()?.tasks}
            </Text>
            <If when={semantic()?.partial}>
              <Text class={muted}>{text("semantic_partial")}</Text>
            </If>
            <If when={!semantic()?.total}>
              <Text class={muted}>
                {text(
                  semantic()!.goals + semantic()!.constraints + semantic()!.withdrawn + semantic()!.tasks
                    ? "semantic_clear"
                    : "semantic_no_data",
                )}
              </Text>
            </If>
            <If when={(semantic()?.total ?? 0) > 12}>
              <Text class={muted}>{text("semantic_limited")}</Text>
            </If>
            <Each of={semantic()?.findings ?? []} key={(_, i) => String(i)}>
              {(f) => (
                <View class="gap-1 rounded-lg bg-muted p-2">
                  <Text class={title}>{text(`semantic_${f().kind}`)}</Text>
                  <Text class={body}>{f().reference}</Text>
                  <If when={!!f().line}>
                    <Text class={muted}>
                      {"摘要第 " + f().line + " 行 · " + profile()?.content.split("\n")[f().line! - 1]}
                    </Text>
                  </If>
                </View>
              )}
            </Each>
          </If>
          <If when={!!review()}>
            <Text class={title}>{text("model_review_title")}</Text>
            <Text class={body}>{review()?.provider + " · " + review()?.model}</Text>
            <Text class={muted}>{modelInfo()}</Text>
            <If when={review()?.partial}>
              <Text class={muted}>{text("model_review_partial")}</Text>
            </If>
            <If when={review()?.reason}>
              <Text class={muted}>{text(errors[review()!.reason!])}</Text>
            </If>
            <If when={review()?.status === "running"}>
              <Text class={muted}>{text("model_review_running")}</Text>
            </If>
            <If when={review()?.status === "complete" && !review()?.findings?.length}>
              <Text class={muted}>{text("model_review_clear")}</Text>
            </If>
            <If when={review()?.status === "cancelled"}>
              <Text class={muted}>{text("model_review_cancelled")}</Text>
            </If>
            <Each of={review()?.findings ?? []} key={(_, i) => String(i)}>
              {(f) => (
                <View class="gap-1 rounded-lg bg-muted p-2">
                  <Text class={title}>{text(modelLabels[f().kind])}</Text>
                  <Text class={body}>{f().original}</Text>
                  <Text class={muted}>{f().summary ?? text("model_review_absent")}</Text>
                </View>
              )}
            </Each>
            <Button
              id="summary-model"
              compact
              label={text(review()?.status === "running" ? "model_review_cancel" : "model_review_start")}
              disabled={review()?.status === "running" ? blocked() : locked()}
              onPress={() => request({ action: review()?.status === "running" ? "stop-review" : "review" })}
            />
          </If>
        </If>
        <If when={section() === "earlier"}>
          <SelectField
            id="summary-version"
            compact
            label="版本"
            value={version()}
            onChange={version.set}
            options={
              history()?.versions.map((v) => ({
                value: String(v.version),
                label: "v" + (v.info?.number ?? v.version) + " · " + format(v.updated_at),
              })) ?? []
            }
          />
          <Text class={muted}>红色为先前版本内容，绿色为当前新增内容。</Text>
          <Each of={diff()?.blocks ?? []} key={(_, i) => String(i)}>
            {(block) => (
              <Text
                class={
                  block().kind === "removed"
                    ? "rounded-md bg-destructive/10 p-1 text-sm text-destructive"
                    : block().kind === "added"
                      ? "rounded-md bg-emerald-500/10 p-1 text-sm text-emerald-600"
                      : body
                }
              >
                {block().text}
              </Text>
            )}
          </Each>
          <If when={cap()?.restore && !!old()}>
            <Button
              compact
              id="summary-restore"
              label={text("summary_history_restore")}
              disabled={locked()}
              onPress={() => request({ action: "restore", version: old()!.version })}
            />
          </If>
        </If>
        <If when={section() === "events"}>
          <If when={!!event()} else={<Text class={muted}>{text("summary_history_empty")}</Text>}>
            <SelectField
              compact
              id="summary-event"
              label="压缩记录"
              value={eventId()}
              onChange={(v) => {
                eventId.set(v)
                source.set(excerpt()[0]?.id || "")
              }}
              options={
                history()?.events.map((e) => ({
                  value: e.id,
                  label: strategyNames[e.strategy] + " · " + format(e.created_at),
                })) ?? []
              }
            />
            <Text class={muted}>
              {event()?.messages +
                " 条消息 · " +
                event()?.source_tokens +
                " → " +
                event()?.summary_tokens +
                " tokens · " +
                event()?.latency_ms +
                " ms"}
            </Text>
            <If when={!!event()?.quality}>
              <Text class={muted}>
                {"保留 " +
                  event()?.quality?.retained +
                  " · 恢复 " +
                  event()?.quality?.recovered +
                  " · 缺失 " +
                  event()?.quality?.missing}
              </Text>
            </If>
            <Each of={event()?.parts ?? []} key={(p) => p.key}>
              {(part) => (
                <View class="gap-1.5 rounded-lg bg-muted p-2">
                  <Text class={body}>{(part().reused ? "已复用" : "新生成") + " · " + part().tokens + " tokens"}</Text>
                  <Text class={muted}>{part().first + " → " + part().last}</Text>
                  <If when={!!event()?.first && history()?.events[0]?.id === eventId() && cap()?.rebuild}>
                    <Button
                      id={"summary-rebuild-" + part().key}
                      compact
                      label={text("summary_history_retry")}
                      disabled={locked()}
                      onPress={() => request({ action: "rebuild", key: part().key })}
                    />
                  </If>
                </View>
              )}
            </Each>
            <If when={!!excerpt().length}>
              <Text class={title}>{text("summary_history_sources")}</Text>
              <SelectField
                id="summary-source"
                compact
                label="来源"
                value={source()}
                onChange={source.set}
                options={excerpt().map((s, i) => ({
                  value: s.id,
                  label: i + 1 + " · " + (s.role === "user" ? "用户" : "助手") + " · " + s.id,
                }))}
              />
              <Text class={body}>{preview()?.preview + (preview()?.truncated ? "…" : "")}</Text>
              <If when={preview()?.role === "user" && preview()?.can_pin && cap()?.pin}>
                <Button
                  compact
                  id="summary-pin"
                  label={text(preview()?.pinned ? "summary_history_unpin" : "summary_history_pin")}
                  disabled={locked()}
                  onPress={() => request({ action: "pin", source: source(), pinned: !preview()!.pinned })}
                />
              </If>
            </If>
          </If>
        </If>
      </If>
      <If when={!!pending()}>
        <Modal
          title={label()}
          description={detail()}
          compact
          action={pending()?.action === "edit" ? "保存" : label()}
          danger={pending()?.action === "reopen"}
          disabled={invalid()}
          cancel={() => {
            if (!busy()) {
              pending.set(null)
              draft.set("")
            }
          }}
          confirm={() => void submit()}
        >
          <If when={pending()?.action === "edit"}>
            <Input
              testID="summary-editor"
              accessibilityLabel="摘要内容"
              multiline
              readonly={busy() || !!error()}
              value={draft()}
              onChange={(e) => draft.set(e.value)}
              class="h-36 rounded-xl border border-input p-3 text-sm text-foreground"
            />
            <If when={!!error()}>
              <Text class="text-sm text-destructive">{error()}</Text>
            </If>
          </If>
        </Modal>
      </If>
    </View>
  )
}
