import { Button, IconButton, Modal, SelectField, TextField } from "../lotus-kit"
import { Text, View, signal, computed, cleanup, untracked } from "nsh"
import { summaryDiff } from "../../src/solid/workbench/inspector/summaryDiff"
import type { CompactionHistory } from "../../src/services/chat/compactionProtocol"
import { localize as l, text } from "./preferences"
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
export const shortStrategy = {
  summary: () => l("完整摘要", "Full summary", "完整摘要", "全体の要約", "Résumé complet", "पूरा सारांश"),
  message_summary: () =>
    l("消息摘要", "Message summary", "訊息摘要", "メッセージの要約", "Résumé des messages", "संदेश सारांश"),
  retrieval_window: () =>
    l("检索窗口", "Retrieval window", "檢索視窗", "検索ウィンドウ", "Fenêtre de recherche", "खोज विंडो"),
  state_first: () => l("状态优先", "State first", "狀態優先", "状態優先", "État prioritaire", "पहले स्थिति"),
}
export function inspectorMessage(error: unknown, write = false) {
  const original = inspectorError(error, write)
  switch (error instanceof Error ? error.message : "") {
    case "conflict":
      return l(
        original,
        "State changed. Refresh before continuing.",
        "目前狀態已變更，請重新整理後再操作。",
        "状態が変わりました。更新してから操作してください。",
        "L’état a changé. Actualisez avant de poursuivre.",
        "स्थिति बदल गई है। आगे बढ़ने से पहले रीफ़्रेश करें।",
      )
    case "denied":
      return l(
        original,
        "Access denied. Reconnect to continue.",
        "此連線無存取權，請重新連線。",
        "アクセスできません。再接続してください。",
        "Accès refusé. Reconnectez-vous.",
        "ऐक्सेस नहीं है। फिर से कनेक्ट करें।",
      )
    case "unavailable":
      return l(
        original,
        "This session or Bamboo version does not support this feature.",
        "目前工作階段或 Bamboo 版本不支援此功能。",
        "このセッションまたは Bamboo のバージョンでは利用できません。",
        "Fonction indisponible pour cette session ou cette version de Bamboo.",
        "यह सत्र या Bamboo संस्करण इस सुविधा का समर्थन नहीं करता।",
      )
    default:
      return write
        ? l(
            original,
            "Result unconfirmed. Refresh to verify.",
            "結果未確認，請重新整理核對。",
            "結果を確認できません。更新して確認してください。",
            "Résultat non confirmé. Actualisez pour vérifier.",
            "परिणाम की पुष्टि नहीं हुई। रीफ़्रेश करके जाँचें।",
          )
        : l(
            original,
            "Could not load. Check your connection and refresh.",
            "讀取失敗，請檢查連線後重新整理。",
            "読み込めません。接続を確認して更新してください。",
            "Échec du chargement. Vérifiez la connexion et actualisez.",
            "लोड नहीं हुआ। कनेक्शन जाँचें और रीफ़्रेश करें।",
          )
  }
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
    {
      value: "current",
      label: l("当前摘要", "Current summary", "目前摘要", "現在の要約", "Résumé actuel", "वर्तमान सारांश"),
    },
    ...(semantic() || review()
      ? [
          {
            value: "review",
            label: l(
              "摘要核对与模型复核",
              "Summary checks and model review",
              "摘要核對與模型複核",
              "要約の確認とモデルによる再確認",
              "Vérification du résumé et revue par le modèle",
              "सारांश जाँच और मॉडल समीक्षा",
            ),
          },
        ]
      : []),
    ...(profile() && history()?.versions.length ? [{ value: "earlier", label: text("summary_history_earlier") }] : []),
    {
      value: "events",
      label: l(
        "压缩记录与来源",
        "Compaction history and sources",
        "壓縮記錄與來源",
        "圧縮履歴と出典",
        "Historique de compression et sources",
        "संपीड़न इतिहास और स्रोत",
      ),
    },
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
        error.set(inspectorMessage(e))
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
        return l(
          "仅修改当前上下文摘要，保留原始会话记录。",
          "Edit only the current summary. Original messages are kept.",
          "僅修改目前的上下文摘要，保留原始工作階段記錄。",
          "現在の要約だけを編集し、元の会話記録を残します。",
          "Modifier uniquement le résumé actuel. Les messages d’origine sont conservés.",
          "केवल वर्तमान सारांश बदलें। मूल बातचीत सुरक्षित रहेगी।",
        )
      case "reopen":
        return text("summary_history_confirm")
      case "pin":
        return preview()?.preview
      case "review":
        return modelInfo()
      case "stop-review":
        return text("model_review_running")
      case "restore":
        return l(
          "用已选择的先前版本替换当前摘要。",
          "Replace the current summary with the selected earlier version.",
          "用已選取的先前版本取代目前摘要。",
          "現在の要約を選択した以前のバージョンで置き換えます。",
          "Remplacer le résumé actuel par la version précédente sélectionnée.",
          "वर्तमान सारांश को चुने गए पिछले संस्करण से बदलें।",
        )
      case "rebuild":
        return l(
          "使用原始消息重新生成此段，可能消耗模型额度。",
          "Regenerate this section from the original messages. This may use model credits.",
          "使用原始訊息重新產生此段，可能消耗模型額度。",
          "元のメッセージからこの部分を再生成します。モデルの利用枠を消費する場合があります。",
          "Recréer ce passage à partir des messages d’origine. Cela peut consommer des crédits du modèle.",
          "मूल संदेशों से यह भाग फिर बनाएँ। इसमें मॉडल क्रेडिट लग सकते हैं।",
        )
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
          next.revision !== observed.revision
            ? text("summary_history_changed")
            : l(
                "操作已提交，请核对当前版本。",
                "Submitted. Check the current version.",
                "操作已提交，請核對目前版本。",
                "送信しました。現在のバージョンを確認してください。",
                "Demande envoyée. Vérifiez la version actuelle.",
                "अनुरोध भेजा गया। वर्तमान संस्करण जाँचें।",
              ),
        )
    } catch (e) {
      if (current()) {
        error.set(inspectorMessage(e, true))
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
            label={l(
              "查看摘要详情",
              "View summary details",
              "檢視摘要詳情",
              "要約の詳細を表示",
              "Afficher le détail du résumé",
              "सारांश का विवरण देखें",
            )}
            options={tabs()}
            value={section()}
            disabled={busy() || !history()}
            onChange={section.set}
          />
        </View>
        <IconButton
          id="summary-refresh"
          label={l(
            "刷新摘要历史",
            "Refresh summary history",
            "重新整理摘要歷史",
            "要約履歴を更新",
            "Actualiser l’historique des résumés",
            "सारांश इतिहास रीफ़्रेश करें",
          )}
          icon="refresh"
          disabled={busy()}
          onPress={() => void load()}
        />
      </View>
      <If when={busy()}>
        <Text class={muted}>
          {l("请稍候…", "Please wait…", "請稍候…", "お待ちください…", "Veuillez patienter…", "कृपया प्रतीक्षा करें…")}
        </Text>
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
          <If
            when={!!profile()}
            else={
              <Text class={muted}>
                {l(
                  "暂无当前摘要",
                  "No current summary",
                  "暫無目前摘要",
                  "現在の要約はありません",
                  "Aucun résumé actuel",
                  "अभी कोई सारांश नहीं है",
                )}
              </Text>
            }
          >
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
              {text("semantic_scope")
                .replace("{{goals}}", String(semantic()?.goals))
                .replace("{{constraints}}", String(semantic()?.constraints))
                .replace("{{withdrawn}}", String(semantic()?.withdrawn))
                .replace("{{tasks}}", String(semantic()?.tasks))}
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
                      {text("semantic_line").replace("{{number}}", String(f().line)) +
                        " · " +
                        profile()?.content.split("\n")[f().line! - 1]}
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
            label={l("版本", "Version", "版本", "バージョン", "Version", "संस्करण")}
            value={version()}
            onChange={version.set}
            options={
              history()?.versions.map((v) => ({
                value: String(v.version),
                label: "v" + (v.info?.number ?? v.version) + " · " + format(v.updated_at),
              })) ?? []
            }
          />
          <Text class={muted}>
            {l(
              "红色为先前版本内容，绿色为当前新增内容。",
              "Red shows the previous text. Green shows additions.",
              "紅色為先前版本內容，綠色為目前新增內容。",
              "以前の内容は赤、追加部分は緑で表示されます。",
              "Le texte précédent est en rouge, les ajouts en vert.",
              "पुराना पाठ लाल और नया पाठ हरे रंग में है।",
            )}
          </Text>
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
              label={l(
                "压缩记录",
                "Compaction history",
                "壓縮記錄",
                "圧縮履歴",
                "Historique de compression",
                "संपीड़न इतिहास",
              )}
              value={eventId()}
              onChange={(v) => {
                eventId.set(v)
                source.set(excerpt()[0]?.id || "")
              }}
              options={
                history()?.events.map((e) => ({
                  value: e.id,
                  label: shortStrategy[e.strategy]() + " · " + format(e.created_at),
                })) ?? []
              }
            />
            <Text class={muted}>
              {event()?.messages +
                " " +
                l("条消息", "messages", "則訊息", "件のメッセージ", "messages", "संदेश") +
                " · " +
                event()?.source_tokens +
                " → " +
                event()?.summary_tokens +
                " tokens · " +
                event()?.latency_ms +
                " ms"}
            </Text>
            <If when={!!event()?.quality}>
              <Text class={muted}>
                {text("summary_check_retained") +
                  " " +
                  event()?.quality?.retained +
                  " · " +
                  l("恢复", "Recovered", "復原", "復元済み", "Récupérés", "बहाल") +
                  " " +
                  event()?.quality?.recovered +
                  " · " +
                  text("summary_check_missing") +
                  " " +
                  event()?.quality?.missing}
              </Text>
            </If>
            <Each of={event()?.parts ?? []} key={(p) => p.key}>
              {(part) => (
                <View class="gap-1.5 rounded-lg bg-muted p-2">
                  <Text class={body}>
                    {(part().reused
                      ? text("summary_history_reused")
                      : l("新生成", "New", "新產生", "新規生成", "Nouveau", "नया")) +
                      " · " +
                      part().tokens +
                      " tokens"}
                  </Text>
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
                label={text("environment_sources")}
                value={source()}
                onChange={source.set}
                options={excerpt().map((s, i) => ({
                  value: s.id,
                  label:
                    i + 1 + " · " + text(s.role === "user" ? "user_0d0e1a86" : "assistant_e5ce5f6d") + " · " + s.id,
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
          action={pending()?.action === "edit" ? text("save_a3030bf8") : label()}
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
            <TextField
              testID="summary-editor"
              accessibilityLabel={l(
                "摘要内容",
                "Summary text",
                "摘要內容",
                "要約の内容",
                "Texte du résumé",
                "सारांश का पाठ",
              )}
              variant="textarea"
              readonly={busy() || !!error()}
              value={draft()}
              onChange={(e) => draft.set(e.value)}
              class="h-36"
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
