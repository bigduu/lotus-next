import { sideChatQuestionFits, type SideChatSnapshot, type SideChatSource } from "../../src/services/chat/sideChatProtocol"
import { matchesReceipt, sideRequest, verifySource, type SideIntent } from "./SideExchange"
import { Modal, PDFViewer, ImageViewer } from "../lotus-kit"
import { actorLabel, sideChatStatus, taskStatus, tokenUnit } from "./WorkbenchLabels"
import { ChildTranscript } from "./ChildTranscript"
import { localize as l, text as tr } from "./preferences"
import { Button, Card, IconButton, PaneHeading, SelectField, TextField, typography } from "../lotus-kit"
import { getUsageDenominator, getUsagePercentage } from "../../src/shared/types/tokenUsage"
import { cleanup, signal, Text, View } from "nsh"
import type { Conversation } from "./conversation"
interface ActorSubtreeSnapshot {
  schema_version: number
  root_actor_id: string
  subtree_actor_id: string
  nodes: {
    actor_id: string
    root_actor_id: string
    title: string
    role: string
    logical_state?: string
    depth: number
    placement_class?: string
    activation?: { status: string }
    local_task?: { state: string }
  }[]
}
interface Orchestration {
  session_id: string
  process_v1?: { steps: { id: string; status: string; phase: string; criteria: number; evidence: number }[] }
}
import type { WorkspaceFileEntry } from "../../src/services/workspace/types"
import { saveFile } from "./nativeExport"
import { request } from "./BambooSession"
import { PanelError, withPanel, jsonBody, safeId, requireRecord } from "./WorkbenchParts"

export function Stats(p: { chat: Conversation }) {
  const usage = () => p.chat.info()?.usage
  const tokens = () => p.chat.info()?.tokenUsage
  const ratio = () => {
    const u = tokens()
    return u ? Math.round(getUsagePercentage(u) * 10) / 10 : 0
  }
  return (
    <If when={!!usage()}>
      <View class="gap-2 border-t border-border pt-3">
        <View class="flex-row justify-between">
          <Text class={typography.subtitle}>{tr("usage_window")}</Text>
          <Text class={typography.muted}>
            {tokens() && getUsageDenominator(tokens()!)
              ? tr("usage_estimate").replace("{{percent}}", ratio() + "%")
              : ""}
          </Text>
        </View>
        <If when={!!usage()?.limit}>
          <View class="h-1.5 overflow-hidden rounded-full bg-muted">
            <View
              class="h-full rounded-full bg-primary"
              style={{ width: `${Math.min(100, Math.max(0, ratio()))}%` as const }}
            />
          </View>
        </If>
        <Text class={typography.muted}>
          {String(tokens()?.contextPressure?.estimatedInputTokens ?? usage()?.total) +
            (tokens() ? " / " + getUsageDenominator(tokens()!) : "") +
            " " +
            tokenUnit()}
        </Text>
        <Text class={typography.muted}>
          {l("系统", "System", "系統", "システム", "Système", "सिस्टम") +
            " " +
            usage()?.system +
            "   ·   " +
            l("摘要", "Summary", "摘要", "要約", "Résumé", "सारांश") +
            " " +
            usage()?.summary +
            "   ·   " +
            l("窗口", "Window", "視窗", "ウィンドウ", "Fenêtre", "विंडो") +
            " " +
            usage()?.window}
        </Text>
        <Text class={typography.muted}>
          {l("推理", "Reasoning", "推理", "推論", "Raisonnement", "तर्क") +
            " " +
            usage()?.thinking +
            "   ·   " +
            tr("cache_diag_read") +
            " " +
            usage()?.cached}
        </Text>
      </View>
    </If>
  )
}

export function Actors(p: { chat: Conversation }) {
  const io = withPanel(p.chat),
    tree = signal<ActorSubtreeSnapshot | null>(null),
    selected = signal(""),
    plan = signal<Orchestration | null>(null)
  const load = () =>
    io.run(async () => {
      const id = safeId(io.ref.session)
      const result = await io.read<ActorSubtreeSnapshot>(io.root + "actors/" + id + "/snapshot?subtree_id=" + id, {
        headers: { Accept: "application/vnd.bamboo.actor-snapshot.v2+json, application/json;q=0.9" },
      })
      requireRecord(
        [1, 2].includes(result.schema_version) &&
          result.root_actor_id === io.ref.session &&
          result.subtree_actor_id === io.ref.session &&
          Array.isArray(result.nodes) &&
          result.nodes.length <= 256 &&
          new Set(result.nodes.map((n) => n.actor_id)).size === result.nodes.length &&
          result.nodes.every(
            (n) =>
              n.root_actor_id === io.ref.session &&
              typeof n.actor_id === "string" &&
              n.actor_id.length > 0 &&
              typeof n.title === "string" &&
              Number.isSafeInteger(n.depth) &&
              n.depth >= 0,
          ),
      )
      if (!result.nodes.some((n) => n.actor_id === selected() && n.depth > 0)) selected.set("")
      tree.set(result)
    })
  const process = () =>
    io.run(async () => {
      const result = await io.read<Orchestration>(io.url + "/orchestration")
      requireRecord(
        result?.session_id === io.ref.session && (!result.process_v1 || Array.isArray(result.process_v1.steps)),
      )
      plan.set(result)
    })
  void load()
  return (
    <View class="gap-2">
      <PaneHeading
        label={l(
          "代理与子任务",
          "Agents and subtasks",
          "代理和子任務",
          "エージェントとサブタスク",
          "Agents et sous-tâches",
          "एजेंट और उपकार्य",
        )}
        refresh={load}
        pending={io.pending()}
        error={io.error()}
      />
      <Each of={tree()?.nodes ?? []} key={(n) => n.actor_id}>
        {(n) => (
          <Card variant="panel" style={{ marginLeft: Math.min(n().depth, 4) * 12 }}>
            <Text class={typography.subtitle}>{n().title || n().actor_id}</Text>
            <Text class={typography.muted}>
              {[
                n().role === "root" ? tr("org_root") : tr("org_child"),
                actorLabel(n().logical_state),
                actorLabel(n().placement_class),
                actorLabel(n().activation?.status),
                actorLabel(n().local_task?.state),
              ]
                .filter(Boolean)
                .join("  ·  ")}
            </Text>
            <Text class={typography.muted}>{n().actor_id}</Text>
            <If when={n().actor_id !== io.ref.session && n().depth > 0}>
              <Button
                compact
                id={"child-messages-" + n().actor_id}
                label={
                  selected() === n().actor_id
                    ? l(
                        "收起消息",
                        "Hide messages",
                        "收合訊息",
                        "メッセージを隠す",
                        "Masquer les messages",
                        "संदेश छिपाएँ",
                      )
                    : tr("discussion_guest_read")
                }
                onPress={() => selected.set(selected() === n().actor_id ? "" : n().actor_id)}
              />
              <If when={selected() === n().actor_id}>
                <ChildTranscript chat={p.chat} id={n().actor_id} title={n().title || n().actor_id} />
              </If>
            </If>
          </Card>
        )}
      </Each>
      <Button
        compact
        id="process-plan"
        label={l(
          "查看编排进度",
          "View orchestration progress",
          "檢視編排進度",
          "実行計画の進捗を表示",
          "Voir la progression de l’orchestration",
          "ऑर्केस्ट्रेशन की प्रगति देखें",
        )}
        disabled={io.pending()}
        onPress={process}
      />
      <If when={!!plan() && !plan()?.process_v1?.steps.length}>
        <Text class={typography.muted}>
          {l(
            "暂无流程计划",
            "No process plan",
            "暫無流程計畫",
            "実行計画はありません",
            "Aucun plan d’exécution",
            "अभी कोई प्रक्रिया योजना नहीं है",
          )}
        </Text>
      </If>
      <Each of={plan()?.process_v1?.steps ?? []} key={(s) => s.id}>
        {(s) => (
          <Card variant="panel">
            <Text class={typography.subtitle}>{s().id + "   ·   " + taskStatus(s().status)}</Text>
            <Text class={typography.body}>{actorLabel(s().phase)}</Text>
            <Text class={typography.muted}>
              {l("条件", "Criteria", "條件", "条件", "Critères", "शर्तें") +
                " " +
                s().criteria +
                "   ·   " +
                l("证据", "Evidence", "證據", "証拠", "Preuves", "प्रमाण") +
                " " +
                s().evidence}
            </Text>
          </Card>
        )}
      </Each>
    </View>
  )
}
type Preview = { name: string; image?: string; text?: string; pdf?: Uint8Array }
export function Files(p: { chat: Conversation }) {
  const io = withPanel(p.chat),
    files = signal<WorkspaceFileEntry[]>([]),
    filter = signal(""),
    preview = signal<Preview | null>(null),
    loaded = signal(false)
  const workspace = () => p.chat.info()?.workspace ?? ""
  const show = () => files().filter((f) => f.path.toLowerCase().includes(filter().trim().toLowerCase()))
  const clear = () => {
    const current = preview()
    if (current?.image) URL.revokeObjectURL(current.image)
    preview.set(null)
  }
  cleanup(clear)
  const load = () =>
    io.run(async () => {
      if (!workspace() || !p.chat.owner())
        throw new PanelError(() =>
          l(
            "请先选择有工作目录的会话，并确认访问权限",
            "Select a session with an accessible workspace.",
            "請選擇設有工作目錄的會話，並確認存取權限。",
            "作業ディレクトリがあるセッションを選び、アクセス権を確認してください。",
            "Choisissez une session avec un répertoire de travail accessible.",
            "कार्य निर्देशिका वाला सत्र चुनें और उसकी ऐक्सेस जाँचें।",
          ),
        )
      const rows = await io.read<WorkspaceFileEntry[]>(
        io.root + "workspace/files",
        jsonBody({ path: workspace(), max_depth: 3, max_entries: 500, include_hidden: false }),
      )
      requireRecord(
        Array.isArray(rows) &&
          rows.every(
            (r) => r && typeof r.path === "string" && typeof r.name === "string" && typeof r.is_directory === "boolean",
          ),
      )
      clear()
      files.set(rows)
      loaded.set(true)
    })
  const view = (item: WorkspaceFileEntry) =>
    io.run(async () => {
      const info = p.chat.info()
      if (
        !info?.workspace ||
        !info.created ||
        !p.chat.owner() ||
        !p.chat.capabilities().includes("sessions.file_preview.v1")
      )
        throw new PanelError(() =>
          l(
            "服务没有提供文件预览权限",
            "The host did not grant preview access.",
            "伺服器未授予檔案預覽權限。",
            "サーバーがファイルのプレビューを許可していません。",
            "Le serveur n’a pas autorisé l’aperçu des fichiers.",
            "सर्वर ने फ़ाइल के पूर्वावलोकन की अनुमति नहीं दी।",
          ),
        )
      const result = await request(
        io.url + "/file-preview",
        jsonBody({
          expected_created_at: info.created,
          expected_workspace: info.workspace,
          expected_project_id: info.projectId || null,
          path: item.path,
        }),
      )
      const mime = result.headers.get("content-type")?.split(";")[0]
      const blob = await result.blob()
      if (!io.alive() || info.workspace !== workspace()) return
      requireRecord(blob.size <= 24 * 1024 * 1024)
      clear()
      if (mime === "text/plain") preview.set({ name: item.name, text: await blob.text() })
      else if (mime && /^image\/(png|jpeg|gif|webp)$/.test(mime))
        preview.set({ name: item.name, image: URL.createObjectURL(blob) })
      else if (mime === "application/pdf")
        preview.set({ name: item.name, pdf: new Uint8Array(await blob.arrayBuffer()) })
      else
        throw new PanelError(() =>
          l(
            "暂不支持此格式",
            "Unsupported format",
            "暫不支援此格式",
            "未対応の形式です",
            "Format non pris en charge",
            "यह प्रारूप समर्थित नहीं है",
          ),
        )
    })
  if (workspace() && p.chat.owner()) void load()
  return (
    <View class="gap-2">
      <PaneHeading
        label={preview()?.name || tr("workspace_files_c0c1e416")}
        pending={io.pending()}
        error={io.error()}
        refresh={load}
      />
      <Text class={typography.muted}>
        {workspace() ||
          l(
            "此会话没有工作目录",
            "No workspace for this session",
            "此會話沒有工作目錄",
            "このセッションに作業ディレクトリはありません",
            "Aucun répertoire de travail pour cette session",
            "इस सत्र में कोई कार्य निर्देशिका नहीं है",
          )}
      </Text>
      <If
        when={!!preview()}
        else={
          <View class="gap-2">
            <View class="flex-row">
              <TextField
                testID="file-filter"
                placeholder={l(
                  "筛选文件",
                  "Filter files",
                  "篩選檔案",
                  "ファイルを絞り込む",
                  "Filtrer les fichiers",
                  "फ़ाइलें फ़िल्टर करें",
                )}
                variant="inline"
                value={filter()}
                onChange={(e) => filter.set(e.value)}
              />
            </View>
            <If when={loaded() && !show().length}>
              <Text class={typography.muted}>
                {l(
                  "没有匹配的文件",
                  "No matching files",
                  "找不到相符的檔案",
                  "一致するファイルはありません",
                  "Aucun fichier correspondant",
                  "कोई मेल खाती फ़ाइल नहीं है",
                )}
              </Text>
            </If>
            <Each of={show()} key={(f) => f.path}>
              {(f) => (
                <View class="flex-row items-center gap-1 rounded-lg px-1 hover:bg-accent">
                  <View
                    class="min-w-0 flex-1 gap-0.5 py-2"
                    role="button"
                    focusable
                    testID={"file-" + f().path}
                    disabled={io.pending()}
                    onPress={() => {
                      if (f().is_directory) filter.set(f().path.replace(/\/$/, "") + "/")
                      else void view(f())
                    }}
                  >
                    <Text class={typography.body}>{(f().is_directory ? "▸  " : "") + f().name}</Text>
                    <Text class="truncate text-xs text-muted-foreground">{f().path}</Text>
                  </View>
                  <IconButton
                    id={"cite-" + f().path}
                    icon="plus"
                    label={l("引用路径", "Quote path", "引用路徑", "パスを引用", "Citer le chemin", "पथ का संदर्भ दें")}
                    disabled={p.chat.busy()}
                    onPress={() => p.chat.draft.update((d) => d + (d ? " " : "") + "@" + f().path + " ")}
                  />
                </View>
              )}
            </Each>
          </View>
        }
      >
        <Button
          compact
          id="files-back"
          label={l(
            "返回文件列表",
            "Back to files",
            "返回檔案清單",
            "ファイル一覧に戻る",
            "Revenir aux fichiers",
            "फ़ाइलों पर लौटें",
          )}
          onPress={clear}
        />
        <If when={!!preview()?.image}>
          <ImageViewer id="file-image" src={preview()?.image ?? ""} height={360} label={preview()?.name ?? ""} />
        </If>
        <If when={!!preview()?.pdf}>
          <PDFViewer id="document" label={preview()?.name ?? "PDF"} data={preview()!.pdf!} />
          <Button
            id="save-pdf-file"
            label={l("保存 PDF", "Save PDF", "儲存 PDF", "PDF を保存", "Enregistrer le PDF", "PDF सहेजें")}
            onPress={() =>
              void io.run(async () => {
                const data = preview()
                const source = p.chat.info()
                const valid = () =>
                  io.alive() && p.chat.owner() && !p.chat.loading() && !!source &&
                  preview() === data && source.workspace === workspace() &&
                  source.created === p.chat.info()?.created && source.birth === p.chat.info()?.birth &&
                  source.projectId === p.chat.info()?.projectId
                if (data?.pdf && valid()) await saveFile(data.name, "pdf", data.pdf, valid)
              })
            }
          />
        </If>
        <If when={preview()?.text !== undefined}>
          <Text testID="file-preview" class="rounded-lg bg-muted p-3 font-mono text-xs text-foreground">
            {preview()?.text}
          </Text>
        </If>
      </If>
    </View>
  )
}

export function SideChat(p: { chat: Conversation }) {
  const io = withPanel(p.chat),
    endpoint = io.url + "/side-chat"
  const source = signal<SideChatSource | null>(null),
    question = p.chat.sideQuestion,
    quote = p.chat.sideQuote,
    previous = p.chat.sideIntent
  const acknowledging = signal<SideIntent | undefined>(undefined)
  const acknowledgeLabel = () => l("已核对，清除待确认标记", "Reviewed. Clear the pending receipt", "已核對，清除待確認標記",
    "確認済みとして保留を解除", "Vérifié, retirer le suivi", "जाँच लिया, लंबित स्थिति हटाएँ")
  const turns = () => source()?.side_chat?.turns ?? []
  const last = () => turns().at(-1)
  const writing = () => last()?.status === "running"
  let scheduled: ReturnType<typeof setTimeout> | undefined
  const reconcile = (value: SideChatSource) => {
    const sent = previous()
    if (!sent || !io.alive()) return
    if (sent.request.source_generation !== value.source_generation ||
        (sent.request.expected_chat_id && sent.request.expected_chat_id !== value.side_chat?.id)) {
      io.error.set(() =>
        l(
          "侧聊已切换，请核对草稿后再发送。",
          "Side chat changed. Check your draft before sending.",
          "側聊已切換，請先核對草稿再傳送。",
          "サイドチャットが切り替わりました。送信前に下書きを確認してください。",
          "La discussion parallèle a changé. Vérifiez votre brouillon avant l’envoi.",
          "साइड चैट बदल गई है। भेजने से पहले ड्राफ़्ट जाँचें।",
        ),
      )
      return
    }
    const turn = value.side_chat?.turns.find(t => t.id === sent.request.id)
    if (turn) {
      if (!matchesReceipt(turn, sent)) {
        io.error.set(() => tr("side_chat_send_failed"))
        return
      }
      previous.set(undefined)
      if (sent.request.message === question().trim() && (sent.quote?.message_id ?? "") === quote()) {
        question.set("")
        quote.set("")
      }
    }
  }
  cleanup(() => clearTimeout(scheduled))
  const read = async () => {
    const value = verifySource(await io.read<SideChatSource>(endpoint))
    reconcile(value)
    source.set(value)
    clearTimeout(scheduled)
    if (writing()) scheduled = setTimeout(() => void load(), 1500)
  }
  const load = () => io.run(read)
  const selected = () => p.chat.rows().find((m) => m.id === quote())
  const send = () =>
    io.run(async () => {
      const s = source(),
        text = question().trim(),
        row = selected()
      if (!s || writing() || !text || p.chat.executionBlocked()) return
      if (!sideChatQuestionFits(text) || (row && !sideChatQuestionFits(row.content)))
        throw new PanelError(() =>
          l(
            "提问和引用各不能超过 4096 字节",
            "Limit each question and quote to 4096 bytes.",
            "提問和引用各不能超過 4096 位元組。",
            "質問と引用はそれぞれ 4096 バイト以内にしてください。",
            "La question et la citation sont limitées à 4 096 octets chacune.",
            "प्रश्न और उद्धरण में से हर एक की सीमा 4096 बाइट है।",
          ),
        )
      if (quote() && !row) throw new PanelError(() => tr("side_chat_send_failed"))
      const reference = row ? { message_id: row.id, text: row.content } : undefined
      const payload = sideRequest(s, text, reference)
      const signature = JSON.stringify(payload)
      const pending = previous()
      // Reopen the source before reusing a lost receipt. Editing the draft
      // never turns that operation into a second send.
      if (pending) {
        await read()
        if (!io.alive() || !previous()) return
        const fresh = source()
        if (previous() !== pending || pending.signature !== signature || !fresh ||
            JSON.stringify(sideRequest(fresh, text, reference)) !== signature)
          throw new PanelError(() => tr("side_chat_send_failed"))
        if (question().trim() !== text || (reference?.message_id ?? "") !== quote() ||
            selected()?.content !== reference?.text || writing() || p.chat.executionBlocked()) return
      }
      const intent = pending ?? { signature, request: { ...payload, id: crypto.randomUUID() }, quote: reference }
      previous.set(intent)
      const response = await io.read<{ side_chat: SideChatSnapshot; source_generation?: string }>(
        endpoint + "/turns",
        jsonBody(intent.request),
      )
      const next = verifySource({ ...s, side_chat: response.side_chat })
      requireRecord(
        (response.source_generation === undefined || response.source_generation === s.source_generation) &&
          (!s.side_chat || response.side_chat.id === s.side_chat.id) &&
          response.side_chat.turns.some(t => matchesReceipt(t, intent)),
      )
      if (response.source_generation !== undefined) {
        source.set(next)
        reconcile(next)
      }
      await read()
    })
  const stop = () =>
    io.run(async () => {
      const chat = source()?.side_chat,
        turn = last()
      if (!chat || !turn || !writing()) return
      const receipt = await io.send(endpoint + "/runs/" + safeId(turn.id) + "/stop", jsonBody({ chat_id: chat.id }))
      requireRecord(receipt.status === 202 || receipt.status === 204)
      await read()
    })
  void load()
  return (
    <View class="gap-3">
      <PaneHeading label={tr("side_chat_title")} refresh={load} pending={io.pending()} error={io.error()} />
      <If when={!turns().length}>
        <Text class={typography.muted}>
          {l(
            "围绕本次对话追问，侧聊内容独立保存。",
            "Ask about this conversation. The side chat is saved separately.",
            "針對本次對話追問，側聊內容會獨立儲存。",
            "この会話について質問できます。サイドチャットは別に保存されます。",
            "Posez une question sur cette conversation. La discussion parallèle est enregistrée séparément.",
            "इस बातचीत से जुड़े सवाल पूछें। साइड चैट अलग से सहेजी जाती है।",
          )}
        </Text>
      </If>
      <Each of={turns()} key={(t) => t.id}>
        {(t) => (
          <View class="gap-2">
            <If when={!!t().quote}>
              <Text class="border-l-2 border-border pl-2 text-xs text-muted-foreground">{t().quote?.text}</Text>
            </If>
            <Text class="self-end rounded-xl bg-muted p-3 text-sm text-foreground">{t().message}</Text>
            <Text class={typography.body}>{t().answer || sideChatStatus(t().status)}</Text>
          </View>
        )}
      </Each>
      <If when={!!previous() && !io.pending()}>
        <Text class={typography.muted}>{tr("side_chat_send_failed")}</Text>
        <Button id="side-acknowledge" compact label={acknowledgeLabel()} onPress={() => acknowledging.set(previous())} />
      </If>
      <If when={!!acknowledging() && acknowledging() === previous()}>
        <Modal title={acknowledgeLabel()} action={acknowledgeLabel()} danger disabled={io.pending()}
          description={l("请先核对侧聊记录。清除标记会保留草稿，再次发送可能重复提问。",
            "Check the side chat first. The draft will stay. Sending again could duplicate your question.",
            "請先核對側聊紀錄。清除標記會保留草稿，再次傳送可能重複提問。",
            "先に履歴を確認してください。下書きは残ります。再送で質問が重複する場合があります。",
            "Vérifiez d’abord la discussion. Le brouillon reste. Un renvoi peut créer un doublon.",
            "पहले साइड चैट जाँचें। ड्राफ़्ट बना रहेगा। दोबारा भेजने पर सवाल दोहराया जा सकता है।")}
          cancel={() => acknowledging.set(undefined)}
          confirm={() => {
            if (io.alive() && !io.pending() && acknowledging() === previous()) previous.set(undefined)
            acknowledging.set(undefined)
          }} />
      </If>
      <SelectField
        compact
        id="quote-message"
        label={l("引用消息", "Quote message", "引用訊息", "メッセージを引用", "Citer un message", "संदेश उद्धृत करें")}
        value={quote()}
        onChange={quote.set}
        options={[
          { value: "", label: l("不引用消息", "No quote", "不引用訊息", "引用しない", "Sans citation", "बिना उद्धरण") },
          ...p.chat
            .rows()
            .filter((m) => m.content && (m.role === "assistant" || m.role === "user"))
            .slice(-20)
            .reverse()
            .map((m) => ({ value: m.id, label: m.content.slice(0, 42) })),
        ]}
      />
      <TextField
        variant="textarea"
        testID="side-question"
        placeholder={tr("side_chat_question")}
        value={question()}
        disabled={io.pending() || writing()}
        onChange={(e) => question.set(e.value)}
        class="h-20"
      />
      <View class="flex-row items-center justify-between">
        <Text class={typography.muted}>{source()?.side_chat?.model?.model ?? ""}</Text>
        <Button
          id="side-send"
          label={writing() ? tr("session_loop_stop_action") : l("发送", "Send", "傳送", "送信", "Envoyer", "भेजें")}
          variant="primary"
          disabled={!source() || io.pending() || (!writing() && (!question().trim() || p.chat.executionBlocked()))}
          onPress={() => void (writing() ? stop() : send())}
        />
      </View>
    </View>
  )
}
