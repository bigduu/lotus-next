import { ManagerInspector } from "./ProjectWorkbench"
import { ProjectAccount } from "./ProjectAccount"
import { sameAuthorization } from "./Transport"
import { Button, Icon, IconButton, Modal, SelectField } from "../lotus-kit"
import { View, Text, signal, cleanup, computed, untracked } from "nsh"
import { localize as l, text, type LabelKey } from "./preferences"
import { InspectorSupervisor } from "./InspectorSupervisor"
import { actorLabel, panelMessage, tokenUnit, workbenchTime } from "./WorkbenchLabels"
import { InspectorSummary, shortStrategy } from "./InspectorSummary"
import {
  inspectorError,
  inspectorService,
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
  summary: () => text("context_full_summary_label"),
  message_summary: () => text("context_message_summary_label"),
  retrieval_window: shortStrategy.retrieval_window,
  state_first: shortStrategy.state_first,
}
const phases = {
  preparing: () => l("准备中", "Preparing", "準備中", "準備中", "Préparation", "तैयारी जारी है"),
  validating: () =>
    l("核对输入", "Checking input", "核對輸入", "入力を確認中", "Vérification de l’entrée", "इनपुट की जाँच जारी है"),
  saving: () => l("正在保存", "Saving", "正在儲存", "保存中", "Enregistrement", "सहेजा जा रहा है"),
  summarizing: () => l("生成摘要", "Summarizing", "產生摘要", "要約を生成中", "Création du résumé", "सारांश बन रहा है"),
  merging: () =>
    l("合并摘要", "Merging summaries", "合併摘要", "要約を統合中", "Fusion des résumés", "सारांश जोड़े जा रहे हैं"),
}
const outcomes = {
  failed: () => l("压缩失败", "Compaction failed", "壓縮失敗", "圧縮に失敗", "Échec de la compression", "संपीड़न विफल"),
  failed_checkpoint: () =>
    l(
      "未确认保存",
      "Save unconfirmed",
      "未確認儲存",
      "保存を確認できません",
      "Enregistrement non confirmé",
      "सहेजने की पुष्टि नहीं हुई",
    ),
  reasoning_unsupported: () =>
    l(
      "推理设置不兼容",
      "Incompatible reasoning settings",
      "推理設定不相容",
      "推論設定に非対応",
      "Paramètres de raisonnement incompatibles",
      "तर्क सेटिंग समर्थित नहीं है",
    ),
  timed_out: () => l("已超时", "Timed out", "已逾時", "タイムアウト", "Délai dépassé", "समय समाप्त"),
  skipped: () => text("skipped_71e95b28"),
  cancelled: () => text("cancelled_a37778f1"),
  background_failed: () =>
    l(
      "后台压缩失败",
      "Background compaction failed",
      "背景壓縮失敗",
      "バックグラウンド圧縮に失敗",
      "Échec de la compression en arrière-plan",
      "पृष्ठभूमि में संपीड़न विफल",
    ),
}
const names = {
  watch: () =>
    l(
      "等待本轮选择",
      "Wait for my choice this turn",
      "等待本輪選擇",
      "このターンの選択を待つ",
      "Attendre mon choix pour ce tour",
      "इस बार मेरे चयन की प्रतीक्षा करें",
    ),
  continue: () =>
    l(
      "本轮不压缩，继续执行",
      "Continue this turn without compressing",
      "本輪不壓縮，繼續執行",
      "このターンは圧縮せずに続行",
      "Continuer ce tour sans compression",
      "इस बार बिना संपीड़न के जारी रखें",
    ),
  compress_less: () =>
    l(
      "本轮减少压缩",
      "Compress less this turn",
      "本輪減少壓縮",
      "このターンの圧縮を減らす",
      "Moins compresser pour ce tour",
      "इस बार कम संपीड़ित करें",
    ),
  cancel: () =>
    l("取消压缩", "Cancel compaction", "取消壓縮", "圧縮をキャンセル", "Annuler la compression", "संपीड़न रद्द करें"),
  manual: () =>
    l("手动压缩", "Compact manually", "手動壓縮", "手動で圧縮", "Compresser manuellement", "मैन्युअल रूप से संपीड़ित करें"),
}
const descriptions = {
  watch: () =>
    l(
      "如果本轮摘要未达到要求，等待你确认恢复方式。",
      "If the summary falls short this turn, wait for you to choose how to recover.",
      "如果本輪摘要未達到要求，等待你確認復原方式。",
      "このターンの要約が要件を満たさない場合、復旧方法の選択を待ちます。",
      "Si le résumé de ce tour ne convient pas, vous pourrez choisir comment reprendre.",
      "अगर इस बार सारांश शर्तों को पूरा नहीं करता है, तो पुनर्प्राप्ति के आपके चयन की प्रतीक्षा होगी।",
    ),
  continue: () =>
    l(
      "按当前输入继续本轮执行，不更改后续策略。",
      "Continue this turn with the current input. Future turns keep the same strategy.",
      "按目前輸入繼續本輪執行，不變更後續策略。",
      "今回の入力で続行します。次のターン以降の方針は変わりません。",
      "Continuer ce tour avec l’entrée actuelle. La stratégie des prochains tours reste inchangée.",
      "मौजूदा इनपुट से इस बार जारी रखें। आगे की रणनीति नहीं बदलेगी।",
    ),
  compress_less: () =>
    l(
      "保留更多原始上下文，只在本轮生效。",
      "Keep more of the original context for this turn only.",
      "保留更多原始上下文，只在本輪生效。",
      "このターンだけ、元のコンテキストを多めに残します。",
      "Conserver davantage de contexte d’origine pour ce tour uniquement.",
      "केवल इस बार मूल संदर्भ का अधिक हिस्सा रखें।",
    ),
  cancel: () =>
    l(
      "中止当前准备阶段。保存开始后无法取消。",
      "Stop preparation now. You can’t cancel once saving starts.",
      "中止目前的準備階段。開始儲存後無法取消。",
      "準備を中止します。保存が始まるとキャンセルできません。",
      "Arrêter la préparation. Une fois l’enregistrement commencé, vous ne pourrez plus annuler.",
      "अभी तैयारी रोकें। सहेजना शुरू होने के बाद रद्द नहीं कर सकेंगे।",
    ),
  manual: () =>
    l(
      "按会话当前策略压缩上下文，保留原始消息和输入草稿。生成摘要可能消耗模型额度。",
      "Compact the context using the current session strategy. Original messages and your draft are kept. Generating a summary may use model credits.",
      "按工作階段目前的策略壓縮上下文，保留原始訊息和輸入草稿。產生摘要可能消耗模型額度。",
      "現在のセッションの方針でコンテキストを圧縮します。元のメッセージと下書きは保持されます。要約の生成でモデルの利用枠を消費する場合があります。",
      "Compresser le contexte selon la stratégie de la session. Les messages d’origine et le brouillon sont conservés. Le résumé peut consommer des crédits du modèle.",
      "सत्र की वर्तमान रणनीति से संदर्भ संपीड़ित करें। मूल संदेश और ड्राफ़्ट सुरक्षित रहेंगे। सारांश बनाने में मॉडल क्रेडिट लग सकते हैं।",
    ),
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
    error = panelMessage(),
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
      if (live) error.set(() => inspectorError(e))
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
      ...(c.reset && Object.hasOwn(resets, c.reset) ? [[text("reset_cb5d682b"), text(resets[c.reset])]] : []),
    ]
  })
  return (
    <View class="gap-2">
      <View class="flex-row items-center gap-2">
        <Text class="min-w-0 flex-1 text-xs text-muted-foreground">
          {error() ||
            (loading()
              ? text("loading_4927a53b")
              : !page()?.enabled
                ? text("cache_diag_disabled")
                : !calls().length
                  ? text("cache_diag_empty")
                  : text("cache_diag_recent").replace("{{total}}", String(calls().length)))}
        </Text>
        <IconButton
          id="cache-refresh"
          label={l(
            "刷新缓存诊断",
            "Refresh cache diagnostics",
            "重新整理快取診斷",
            "キャッシュ診断を更新",
            "Actualiser le diagnostic du cache",
            "कैश निदान रीफ़्रेश करें",
          )}
          icon="refresh"
          onPress={() => void load()}
          disabled={loading()}
        />
      </View>
      <If when={!!active()}>
        <SelectField
          id="cache-call"
          label={l("模型调用", "Model call", "模型呼叫", "モデル呼び出し", "Appel du modèle", "मॉडल कॉल")}
          compact
          value={selected()}
          onChange={selected.set}
          options={calls()
            .map((c, i) => ({
              value: String(i),
              label: i + 1 + " · " + workbenchTime(c.ended_at) + " · " + actorLabel(c.status),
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
  const error = panelMessage(),
    notice = panelMessage(),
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
        error.set(() => inspectorError(e))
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
        notice.set(() =>
          result.status === "unchanged"
            ? l(
                "当前上下文无需压缩。",
                "No compaction needed.",
                "目前上下文無需壓縮。",
                "コンテキストを圧縮する必要はありません。",
                "Aucune compression nécessaire.",
                "अभी संपीड़न की ज़रूरत नहीं है।",
              )
            : l("已压缩", "Compacted", "已壓縮", "圧縮済み", "Compressé", "संपीड़ित") +
              " · " +
              Math.round(result.usage_before_percent) +
              "% → " +
              Math.round(result.usage_after_percent) +
              "%",
        )
      } else {
        await api.recover(attempt, action)
        if (!current()) return
        notice.set(() =>
          action === "cancel"
            ? l(
                "已请求取消压缩。",
                "Cancellation requested.",
                "已要求取消壓縮。",
                "圧縮のキャンセルを要求しました。",
                "Annulation de la compression demandée.",
                "संपीड़न रद्द करने का अनुरोध भेजा गया।",
              )
            : l(
                "已提交本轮选择。",
                "Choice submitted for this turn.",
                "已提交本輪選擇。",
                "このターンの選択を送信しました。",
                "Choix envoyé pour ce tour.",
                "इस बार का चयन भेज दिया गया।",
              ),
        )
      }
      if (current()) c.refreshCurrent()
    } catch (e) {
      if (current()) notice.set(() => inspectorError(e, true))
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
      ? phases[a.phase]() +
          ("part" in a ? " " + a.part + "/" + a.total : "") +
          " · " +
          Math.round(a.elapsed_ms / 1000) +
          " " +
          text("seconds_9dcdc2b2")
      : ""
  }
  return (
    <View class="gap-2">
      <View class="flex-row items-center gap-2">
        <Text class="min-w-0 flex-1 text-sm font-medium text-foreground">
          {status()
            ? strategies[status()!.configured_strategy]()
            : l("压缩状态", "Compaction status", "壓縮狀態", "圧縮状況", "État de la compression", "संपीड़न की स्थिति")}
        </Text>
        <IconButton
          id="compact-refresh"
          label={l(
            "刷新压缩状态",
            "Refresh compaction status",
            "重新整理壓縮狀態",
            "圧縮状況を更新",
            "Actualiser l’état de la compression",
            "संपीड़न की स्थिति रीफ़्रेश करें",
          )}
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
                  {l("上次应用", "Last applied", "上次套用", "前回の適用", "Dernière application", "पिछली बार लागू") +
                    " · " +
                    strategies[status()!.applied!.strategy]() +
                    (status()?.applied?.compressed_less
                      ? " · " +
                        l("减少压缩", "Reduced compaction", "減少壓縮", "圧縮を軽減", "Compression réduite", "कम संपीड़न")
                      : "")}
                </Text>
              </If>
              <If when={!!status()?.last_attempt}>
                <Text class={muted}>
                  {l("最近尝试", "Last attempt", "最近嘗試", "前回の試行", "Dernière tentative", "पिछला प्रयास") +
                    " · " +
                    outcomes[status()!.last_attempt!.outcome]()}
                </Text>
              </If>
              <View class={bar}>
                <Button
                  id="compact-manual"
                  compact
                  label={names.manual()}
                  disabled={!canManual()}
                  onPress={() => request("manual")}
                />
              </View>
            </View>
          }
        >
          <Text class={body}>
            {progress() ||
              l(
                "正在准备压缩…",
                "Preparing to compact…",
                "正在準備壓縮…",
                "圧縮を準備中…",
                "Préparation de la compression…",
                "संपीड़न की तैयारी जारी है…",
              )}
          </Text>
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
            {text("usage_input") +
              " " +
              shown(info()?.verified_input_tokens ?? info()?.estimated_input_tokens) +
              " · " +
              l("上限", "Limit", "上限", "上限", "Limite", "सीमा") +
              " " +
              shown(info()?.input_limit) +
              " · " +
              text("target_57060c88") +
              " " +
              shown(info()?.target_tokens)}
          </Text>
          <If when={info()?.projected_tokens != null}>
            <Text class={muted}>
              {l(
                "压缩后预计",
                "Estimated after compaction",
                "壓縮後預計",
                "圧縮後の予測",
                "Estimation après compression",
                "संपीड़न के बाद अनुमान",
              ) +
                " " +
                shown(info()?.projected_tokens) +
                " " +
                tokenUnit()}
            </Text>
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
                label={names[k()]()}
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
          title={names[confirm()!.action]()}
          description={descriptions[confirm()!.action]()}
          action={names[confirm()!.action]()}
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
  const account = sameAuthorization(props.chat.base())
  const api = inspectorService(props.chat, () => live && account())
  cleanup(() => {
    live = false
  })
  const c = props.chat,
    open = signal("")
  const panels = () => [
    ...(c.features().includes("session_compaction_status")
      ? [{ key: "compact", name: text("context_management_29dde6e6") }]
      : []),
    ...(c.features().includes("session_compaction_history")
      ? [{ key: "history", name: text("summary_history_title") }]
      : []),
    { key: "cache", name: text("cache_diag_title") },
    ...(c.selected() === "bamboo-default-supervisor"
      ? [
          {
            key: "supervisor",
            name: l(
              "Supervisor 管理范围",
              "Supervisor scope",
              "Supervisor 管理範圍",
              "Supervisor の管理範囲",
              "Périmètre du superviseur",
              "Supervisor का दायरा",
            ),
          },
        ]
      : []),
  ]
  return (
    <View class="gap-1 border-t border-border pt-2">
      <If when={!!c.info()?.projectId && !!c.openWork && !!c.select}>
        <ManagerInspector chat={c} />
      </If>
      <Each of={panels()} key={(p) => p.key}>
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
  const visit = () => JSON.stringify([
    c.info()?.created,
    c.info()?.birth,
    c.info()?.projectId,
    c.features().filter((f) => f.startsWith("session_compaction_")).sort(),
  ])
  return (
    <Each of={[JSON.stringify([c.base(), c.selected()])]} key={(key) => key}>
      {() => (
        <ProjectAccount
          origin={c.base()}
          id="inspector-reconnect"
          available={!!c.base() && !!c.selected() && c.owner() && !c.connecting() && !!c.info()}
          render={() => (
            <Each of={[visit()]} key={(key) => key}>
              {() => <Inspector chat={c} />}
            </Each>
          )}
        />
      )}
    </Each>
  )
}
