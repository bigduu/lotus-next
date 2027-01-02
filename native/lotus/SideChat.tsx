import { cleanup, computed, signal, Text, View } from "nsh"
import { Button, Modal, PaneHeading, SelectField, TextField, typography, focusRing, Icon } from "../lotus-kit"
import { sideChatStatus } from "./WorkbenchLabels"
import { localize as l, text as tr } from "./preferences"
import type { Conversation } from "./conversation"
import { PanelError, withPanel, jsonBody, safeId, requireRecord } from "./WorkbenchParts"
import { checkOwner } from "./settingsCatalog"
import { importedProfile } from "./ProfileIdentity"
import { createExcerpt, ExcerptAction } from "./ExcerptAction"
import { isReferenceRow, matchesReference, sideOccurrence, sideReference, type SideReference } from "./SideReference"
import { matchesLifetime, readSession, type SessionSnapshot } from "./BambooSession"
import {
  sideChatQuestionFits, type SideChatTurn, type SideChatSnapshot, type SideChatSource,
} from "../../src/services/chat/sideChatProtocol"
import { verifySource, unchanged, canRetry, matchesReceipt, sideRequest, type SideIntent } from "./SideExchange"

const draftBlocked = () => l(
  "主草稿暂时不可引用，已保留原内容。", "Cannot quote into the main draft right now. Its contents are unchanged.",
  "主草稿暫時無法引用，已保留原內容。", "今はメインの下書きに引用できません。元の内容はそのままです。",
  "Citation impossible pour le moment. Le brouillon principal est inchangé.",
  "अभी मुख्य ड्राफ़्ट में उद्धरण नहीं जोड़ सकते। उसकी सामग्री सुरक्षित है।",
)

// A side turn can be available without permission to quote into the main
// composer. Bamboo's source generation does not bind the first turn's model.
// An existing side chat already has its own model, independent of the root.
function destination(root: SessionSnapshot, source: SideChatSource) {
  const route = source.side_chat ? source.side_chat.model : root
  return JSON.stringify([
    root.birth, root.created, root.dialogueRoot, root.localText, root.projectId, root.workspace,
    root.permission, root.dispatchInherits, root.executionAllowed, root.mode, root.rootMode?.epoch,
    root.expectedRootMode?.tool_authority_revision, route?.provider, route?.model,
  ])
}

export function SideChat(p: { chat: Conversation; floating?: boolean }) {
  const io = withPanel(p.chat),
    endpoint = io.url + "/side-chat"
  const source = signal<SideChatSource | null>(null),
    question = p.chat.sideQuestion,
    quote = p.chat.sideQuote,
    previous = p.chat.sideIntent
  const turns = () => source()?.side_chat?.turns ?? []
  const last = () => turns().at(-1)
  const writing = () => last()?.status === "running"
  let scheduled: ReturnType<typeof setTimeout> | undefined
  const c = p.chat
  // Bamboo chooses the main model only when creating a side chat. Restored
  // turns and retries continue using that side chat's original provider.
  const missingModel = () => {
    const chat = source()?.side_chat
    if (!chat || !importedProfile(io.ref.base)) return false
    const ref = chat.model
    return typeof ref?.provider !== "string" || !ref.provider.trim() ||
      typeof ref.model !== "string" || !ref.model.trim() ||
      !c.groups().some(group => group.provider === ref.provider && group.models.includes(ref.model))
  }
  const blocked = () => c.executionBlocked() || missingModel()
  const modelName = () => {
    const ref = source()?.side_chat?.model
    return [missingModel() && ref?.provider, ref?.model].filter(v => typeof v === "string" && v).join(" / ")
  }
  const excerpt = createExcerpt()
  const acknowledging = signal<SideIntent | undefined>(undefined)
  const acknowledgeLabel = () => l("已核对，清除待确认标记", "Reviewed. Clear the pending receipt", "已核對，清除待確認標記",
    "確認済みとして保留を解除", "Vérifié, retirer le suivi", "जाँच लिया, लंबित स्थिति हटाएँ")
  const scope = c.sideTarget()
  const active = () => !!scope && io.alive() && c.sideTarget() === scope
  const unavailable = () => tr("side_chat_source_unavailable")
  const initial = c.info()
  const visit = c.captureVisit()
  function checkSession(sending?: SideChatSource, next = c.info()) {
    if (!io.alive() || !visit() || c.connecting() || !initial || !next || !matchesLifetime(initial, next))
      throw new PanelError(unavailable)
    if (sending && destination(initial, sending) !== destination(next, sending)) {
      if (previous()) throw new PanelError(() => tr("side_chat_send_failed"))
      throw new PanelError(() => l(
        "主会话设置已变更。请重新进入主会话，打开侧聊核对后再发送。",
        "The main chat settings changed. Reopen the main chat and review the side chat before sending.",
        "主對話設定已變更。請重新進入主對話，開啟側聊核對後再傳送。",
        "メインの会話の設定が変わりました。会話を開き直し、サイドチャットを確認してから送信してください。",
        "Les réglages de la conversation principale ont changé. Rouvrez-la et vérifiez la conversation annexe avant l’envoi.",
        "मुख्य चैट की सेटिंग बदल गई है। मुख्य चैट फिर से खोलें और भेजने से पहले साइड चैट जाँचें।",
      ))
    }
    if (scope && c.sideTarget(next) !== scope) throw new PanelError(unavailable)
  }
  async function confirmSession(sending?: SideChatSource) {
    checkSession(sending)
    if (c.owner() && !await checkOwner(io.ref.base)) throw new PanelError(unavailable)
    checkSession(sending)
    const latest = await readSession(io.ref)
    checkSession(sending)
    checkSession(sending, latest)
  }
  function revealSource(message: string, pending?: SideReference) {
    if (p.floating) c.dock.close()
    // A page read can delay navigation beyond the lifetime of this panel.
    // Keep the click's checks in memory. Saved turns only identify a message
    // by id; their clipped quote cannot prove its original text or index.
    c.searchJump.set({
      session: io.ref.session, message,
      fromSide: {
        current: () => c.sideTarget() === scope && (!pending || c.sideQuote() === pending),
        matches: row => !pending || isReferenceRow(pending, row),
        index: pending?.index,
      },
    })
  }
  // A side answer can outlive its session or be replaced by another client.
  // Re-read both ends without writing to the main chat or mutating this turn.
  const returnToMain = (turn: SideChatTurn, action: "source" | "quote", selected = turn.answer,
    origin = source()) => io.run(async () => {
    const shown = source()
    const draft = c.draft()
    const input = c.editor.ready()
    if (!active() || !shown?.side_chat) return
    // A poll can replace the object while a selection remains onscreen.
    if (origin?.source_generation !== shown.source_generation || origin.side_chat?.id !== shown.side_chat.id ||
        !unchanged(turn, turns().find(t => t.id === turn.id))) throw new PanelError(unavailable)
    if (action === "quote" && (turn.status !== "completed" || !selected.trim() || !turn.answer.includes(selected) || !c.sideDraftReady())) return
    try {
      await confirmSession()
      const fresh = verifySource(await io.read<SideChatSource>(endpoint, { cache: "no-store" }))
      if (!active() || !await checkOwner(io.ref.base) || !active()) throw Error()
      if (source() !== shown || fresh.source_generation !== shown.source_generation ||
          fresh.side_chat?.id !== shown.side_chat.id ||
          !unchanged(turn, fresh.side_chat.turns.find(item => item.id === turn.id))) throw Error()
    } catch {
      if (!io.alive()) return
      clearTimeout(scheduled)
      source.set(null)
      throw new PanelError(unavailable)
    }
    if (action === "quote") {
      if (input !== c.editor.ready() || !c.appendSideQuote(scope, draft, selected, !!p.floating))
        throw new PanelError(draftBlocked)
    } else if (turn.quote?.message_id) revealSource(turn.quote.message_id)
  })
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
      // Even an empty editor can retain an unresolved retry or lost send.
      // Only an exact receipt or explicit review can release that guard.
      previous.set(undefined)
      if (!sent.retry && sent.request.message === question().trim() && matchesReference(sent.quote, quote())) {
        question.set("")
        quote.set(undefined)
      }
    }
  }
  cleanup(() => clearTimeout(scheduled))
  const readSource = async () => {
    try {
      if (scope && (!active() || !await checkOwner(io.ref.base) || !active())) throw Error()
      const data = verifySource(await io.read<SideChatSource>(endpoint, { cache: "no-store" }))
      if (scope && (!active() || !await checkOwner(io.ref.base) || !active())) throw Error()
      return data
    } catch {
      source.set(null)
      throw new PanelError(() => tr("side_chat_read_failed"))
    }
  }
  const read = async () => {
    const value = await readSource()
    reconcile(value)
    source.set(value)
    scheduleRefresh()
  }
  function scheduleRefresh() {
    clearTimeout(scheduled)
    if (!io.alive() || !writing()) return
    scheduled = setTimeout(() => {
      // A read for a quoted answer can outlive the poll. Never lose the only
      // refresh for a running turn when the panel is occupied by that read.
      if (io.pending()) scheduleRefresh()
      else void load()
    }, 1500)
  }
  const load = () => io.run(read)
  const reference = (id: string) => {
    const row = c.rows().find(item => item.id === id)
    return row && sideReference(row, c.lines().window?.ids)
  }
  const recent = computed(() => {
    const ids = c.lines().window?.ids
    return c.rows().slice(-20).reverse().filter(m => sideOccurrence(m, ids) && !!m.content.trim())
      .map(m => ({ value: m.id, label: m.content.slice(0, 42) }))
  })
  const selected = computed(() => {
    const saved = quote()
    if (!saved) return
    const row = c.rows().find(item => item.id === saved.message_id)
    // Check against the original row. Re-trimming an excerpt at the byte
    // boundary can strip a final space and invalidate the exact preview.
    return row && isReferenceRow(saved, row) &&
      sideOccurrence(row, c.lines().window?.ids) ? saved : undefined
  })
  const revealPending = () => io.run(async () => {
    const saved = selected()
    if (!saved || !active()) return
    await confirmSession()
    if (!active() || selected() !== saved) throw new PanelError(unavailable)
    revealSource(saved.message_id, saved)
  })
  const send = (failed?: SideChatTurn) =>
    io.run(async () => {
      const s = source(),
        text = question().trim(),
        row = failed ? undefined : selected()
      if (!s || !initial || writing() || blocked() || (failed ? (!active() || failed !== last() || !canRetry(failed)) : !text)) return
      if (!failed && quote() && !row) throw new PanelError(unavailable)
      if (!failed && (!sideChatQuestionFits(text) || (row && !sideChatQuestionFits(row.text))))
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
      const payload = sideRequest(s, text, row, failed)
      // Only the in-memory retry key includes the original destination. A
      // reopened draft cannot replay its request id against a changed route.
      const signature = JSON.stringify([payload, destination(initial, s)])
      const pending = previous()
      if (pending && pending.signature !== signature) {
        await read()
        if (previous()) throw new PanelError(() => tr("side_chat_send_failed"))
        return
      }
      const intent: SideIntent = pending ?? {
        signature,
        request: { ...payload, id: crypto.randomUUID() },
        quote: row,
        retry: failed,
      }
      const imported = importedProfile(io.ref.base)
      const expectedModel = s.side_chat?.model
      // Keep the final root read after any asynchronous receipt check.
      checkSession(s)
      const fresh = failed || pending || (imported && expectedModel) ? await readSource() : undefined
      await confirmSession(s)
      if (fresh) {
        const tip = fresh.side_chat?.turns.at(-1)
        const model = fresh.side_chat?.model
        if (fresh.source_generation !== s.source_generation || fresh.side_chat?.id !== s.side_chat?.id ||
            model?.provider !== expectedModel?.provider || model?.model !== expectedModel?.model ||
            tip?.id !== last()?.id || (failed && !unchanged(failed, tip))) {
          reconcile(fresh)
          source.set(fresh)
          scheduleRefresh()
          if ((pending && !previous()) || missingModel()) return
          throw new PanelError(unavailable)
        }
      }
      checkSession(s)
      if (source() !== s || blocked() || imported !== importedProfile(io.ref.base)) return
      if (!failed && (question().trim() !== text || !matchesReference(row, selected()))) return
      previous.set(intent)
      let confirmed: SideChatSource
      try {
        const response = await io.read<{ side_chat: SideChatSnapshot; source_generation?: string }>(
          endpoint + "/turns",
          jsonBody(intent.request),
        )
        await confirmSession(s)
        confirmed = verifySource({ ...s, side_chat: response.side_chat })
        requireRecord(
          (response.source_generation === undefined || response.source_generation === intent.request.source_generation) &&
          (!s.side_chat || response.side_chat.id === s.side_chat.id) &&
          response.side_chat.turns.some(t => matchesReceipt(t, intent)),
        )
        if (response.source_generation === undefined) {
          // A legacy reply alone cannot confirm which source was updated.
          await read()
          return
        }
      } catch {
        throw new PanelError(() => tr("side_chat_send_failed"))
      }
      if (previous() !== intent) return
      checkSession(s)
      source.set(confirmed)
      reconcile(confirmed)
      await read()
    })
  const stop = () =>
    io.run(async () => {
      const chat = source()?.side_chat,
        turn = last()
      if (!chat || !turn || !writing()) return
      await confirmSession()
      if (!io.alive() || turn !== last() || chat !== source()?.side_chat) return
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
              <View class="border-l-2 border-border pl-2 gap-1">
                <Text class="text-xs text-muted-foreground">{t().quote?.text}</Text>
                <If when={active() && !!t().quote?.message_id}>
                  <View role="button" testID={"side-source-" + t().id} focusable accessible
                    focusStyle={focusRing()} disabled={io.pending()}
                    accessibilityLabel={tr("side_chat_reveal_source")} onPress={() => void returnToMain(t(), "source")}
                    class="min-h-8 flex-row items-center gap-1 rounded-lg hover:bg-accent disabled:opacity-60">
                    <Icon name="search" size={14} />
                    <Text class="min-w-0 shrink text-xs text-foreground">{tr("side_chat_reveal_source")}</Text>
                  </View>
                </If>
              </View>
            </If>
            <Text class="self-end rounded-xl bg-muted p-3 text-sm text-foreground">{t().message}</Text>
            <View selectable onSelectionChange={e => {
              const item = t(), origin = source()
              excerpt.select(item.id, e, active() && item.status === "completed" && c.sideDraftReady()
                ? text => void returnToMain(item, "quote", text, origin) : undefined)
            }}>
              <Text testID={"side-answer-" + t().id} class={typography.body}>
                {(writing() && t().id === last()?.id && typeof source()?.side_chat?.preview === "string" && source()?.side_chat?.preview)
                  || t().answer || sideChatStatus(t().status)}
              </Text>
            </View>
            <If when={active() && t().id === last()?.id && canRetry(t())}>
              <Button compact id={"side-retry-" + t().id} label={tr("retry_b8784c8d")}
                disabled={io.pending() || blocked()} onPress={() => void send(t())} />
            </If>
            <If when={active() && t().status === "completed" && !!t().answer.trim()}>
              <View role="button" testID={"side-quote-" + t().id} focusable accessible
                focusStyle={focusRing()} disabled={io.pending() || !c.sideDraftReady()}
                accessibilityLabel={tr("side_chat_quote_to_main")} onPress={() => void returnToMain(t(), "quote")}
                class="min-h-9 self-start flex-row items-center gap-2 rounded-lg border border-border px-3 py-1 hover:bg-accent disabled:opacity-60">
                <Icon name="chat" size={15} />
                <Text class="min-w-0 shrink text-sm text-foreground">{tr("side_chat_quote_to_main")}</Text>
              </View>
            </If>
          </View>
        )}
      </Each>
      <If when={active() && !c.sideDraftReady() && turns().some(t => t.status === "completed" && !!t.answer.trim())}>
        <Text class={typography.muted}>{draftBlocked()}</Text>
      </If>
      <ExcerptAction id="side-return-selected" selection={excerpt} label={tr("side_chat_quote_to_main")}
        disabled={io.pending()} />
      <SelectField
        compact
        id="quote-message"
        label={l("引用消息", "Quote message", "引用訊息", "メッセージを引用", "Citer un message", "संदेश उद्धृत करें")}
        value={quote()?.message_id ?? ""}
        onChange={id => { if (!io.pending()) quote.set(reference(id)) }}
        options={[
          { value: "", label: l("不引用消息", "No quote", "不引用訊息", "引用しない", "Sans citation", "बिना उद्धरण") },
          ...recent(),
        ]}
      />
      <If when={!!quote()}>
        <View class="gap-2 rounded-xl bg-muted p-3">
          <If when={quote()?.clipped}>
            <Text testID="side-quote-prefix" class={typography.muted}>
              {l("引用仅包含下方开头部分。", "Only the opening excerpt below will be quoted.",
                "引用僅包含下方開頭部分。", "以下の冒頭部分のみを引用します。",
                "Seul le début affiché ci-dessous sera cité.", "नीचे दिखाया गया शुरुआती अंश ही उद्धृत किया जाएगा।")}
            </Text>
          </If>
          <Text testID="side-reference" class={typography.body}>{quote()?.text}</Text>
          <If when={!selected()}>
            <Text class={typography.muted}>{unavailable()}</Text>
          </If>
          <If when={active() && !!selected()}>
            <Button id="side-reveal-pending" compact label={tr("side_chat_reveal_source")}
              disabled={io.pending()} onPress={() => void revealPending()} />
          </If>
          <Button id="side-unquote" compact label={tr("side_chat_remove_quote")} disabled={io.pending()}
            onPress={() => quote.set(undefined)} />
        </View>
      </If>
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
      <If when={missingModel()}>
        <Text testID="imported-side-model-hint" class="text-sm text-muted-foreground">
          {l(
            "可查看并引用历史。侧聊仍需原提供方和模型，当前无法发送或重试。",
            "You can read and quote past replies. You can’t send or retry without the original provider and model.",
            "可查閱並引用歷史內容。側聊仍需原供應商和模型，目前無法傳送或重試。",
            "履歴の閲覧と引用はできます。元のプロバイダーとモデルが必要なため、今は送信や再試行ができません。",
            "Vous pouvez lire et citer les réponses passées. Sans le fournisseur et le modèle d’origine, vous ne pouvez ni envoyer ni réessayer.",
            "आप पुरानी बातचीत पढ़ सकते हैं और जवाब उद्धृत कर सकते हैं। मूल प्रदाता और मॉडल के बिना भेजना या दोबारा कोशिश करना संभव नहीं है।",
          )}
        </Text>
      </If>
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
        <Text class={"min-w-0 flex-1 truncate " + typography.muted}>{modelName()}</Text>
        <Button
          id="side-send"
          label={writing() ? tr("session_loop_stop_action") : l("发送", "Send", "傳送", "送信", "Envoyer", "भेजें")}
          variant="primary"
          disabled={!source() || io.pending() || (!writing() && (!question().trim() || blocked() || (!!quote() && !selected())))}
          onPress={() => void (writing() ? stop() : send())}
        />
      </View>
    </View>
  )
}
