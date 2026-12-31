import { Scroll, signal, Text, View, windowSize } from "nsh"
import { Button, DialogFrame, Modal } from "../lotus-kit"
import type { Conversation } from "./conversation"
import { type Retained } from "./DraftStorage"
import { localize as l, text as tr } from "./preferences"
import { saveFile } from "./nativeExport"
import { EarlierText } from "./EarlierText"
import { checkOwner } from "./settingsCatalog"

type Decision = { kind: "remove" | "replace" | "restart"; entry: Retained }

// Let the action buttons wrap before they can squeeze the warning into a column.
const statusWidth = { flexBasis: 200 }

// A change to read-only access hides the text. The same visit still needs
// a deliberate way to discard its in-memory copies before desktop handoff.
function ReadOnlyWithdrawals(props: { chat: Conversation }) {
  const c = props.chat, w = c.withdrawals
  const decision = signal<{ current(): boolean } | null>(null)
  const label = () => l("丢弃本会话的撤回副本", "Discard this chat’s withdrawn copies",
    "捨棄本對話的撤回副本", "この会話の取り消し済みのコピーを破棄",
    "Supprimer les copies retirées de cette discussion", "इस चैट की वापस ली गई प्रतियाँ हटाएँ")
  const ready = () => w.discardOnly() && !c.busy() && !c.connecting() && !w.reading()
  function ask() {
    if (!ready()) return
    const visit = c.captureVisit(), copies = w.items()
    decision.set({ current: () => visit() && ready() && w.items() === copies })
  }
  function confirm() {
    if (!decision()?.current()) return
    decision.set(null)
    w.replace([])
  }
  return (
    <View class="flex-row flex-wrap items-center gap-2 px-2 py-1">
      <Button wrapLabel id="forget-disabled-withdrawals" label={label()} compact disabled={!ready()} onPress={ask} />
      <If when={!!decision()}>
        <Modal title={label()} action={label()} danger disabled={!decision()?.current()}
          description={l("当前权限下无法恢复。丢弃后，所有已撤回消息的本机副本都无法找回。",
            "You cannot restore these messages with the current permissions. Discarding all withdrawn copies in this chat is permanent.",
            "目前權限無法還原。捨棄後，本對話的所有撤回副本都無法找回。",
            "現在の権限では復元できません。この会話の取り消し済みコピーをすべて破棄すると元に戻せません。",
            "Vos droits actuels empêchent la restauration. Toutes les copies retirées de cette discussion seront supprimées définitivement.",
            "मौजूदा अनुमति से इन्हें बहाल नहीं कर सकते। इस चैट की सभी वापस ली गई प्रतियाँ हमेशा के लिए हट जाएँगी।")}
          cancel={() => decision.set(null)} confirm={confirm} />
      </If>
    </View>
  )
}

function FirstDeliveryNotice(props: { chat: Conversation }) {
  const c = props.chat, attempt = c.firstDelivery()!
  const confirming = signal(false)
  const discard = () => l("放弃核对", "Discard receipt", "放棄核對", "確認を取りやめる", "Abandonner la vérification", "पुष्टि छोड़ें")
  const blocked = () => c.retention.busy() || c.firstDelivery() !== attempt
  return (
    <View class="flex-row flex-wrap items-center gap-2 px-2 py-1">
      <Text testID="first-delivery" style={statusWidth} class="min-w-0 grow shrink text-xs text-muted-foreground">
        {c.firstBlocked() ? l(
          "首条消息可能已送达。请先查看会话记录，放弃核对后才能重新发送。",
          "The first message may have arrived. Check your chat history before discarding the receipt and sending again.",
          "首則訊息可能已送達。請先查看對話記錄，放棄核對後才能重新傳送。",
          "最初のメッセージは届いた可能性があります。履歴を確認し、確認を取りやめてから再送してください。",
          "Le premier message a pu être remis. Consultez l’historique avant d’abandonner la vérification pour le renvoyer.",
          "पहला संदेश पहुँच चुका हो सकता है। फिर से भेजने से पहले चैट इतिहास देखें और पुष्टि छोड़ें।",
        ) : l(
          "请查看会话记录，首条消息可能已送达。原样重试会沿用原消息 ID。",
          "The first message may have arrived. Check your chat history. An unchanged retry uses the same message ID.",
          "請查看對話記錄，首則訊息可能已送達。原樣重試會沿用原訊息 ID。",
          "最初のメッセージは届いた可能性があります。履歴を確認してください。変更せずに再送すると同じ ID を使います。",
          "Vérifiez l’historique. Le premier message a pu être remis. Un nouvel envoi sans modification garde le même identifiant.",
          "चैट इतिहास देखें। पहला संदेश पहुँच चुका हो सकता है। बिना बदलाव के फिर से भेजने पर वही संदेश ID रहेगी।",
        )}
      </Text>
      <Button wrapLabel compact id="discard-first-delivery" label={discard()} disabled={blocked()} onPress={() => confirming.set(true)} />
      <If when={confirming()}>
        <Modal title={discard()} danger action={discard()} disabled={blocked()} description={l(
          "当前输入会保留。再次发送将使用新消息 ID，可能产生重复消息。请先检查会话记录。",
          "Your input will stay. A new message ID may cause a duplicate. Check your chat history first.",
          "目前輸入會保留。再次傳送將使用新訊息 ID，可能產生重複訊息。請先檢查對話記錄。",
          "入力内容は残ります。新しい ID で送信すると重複する場合があります。先に履歴を確認してください。",
          "Votre saisie sera conservée. Un nouvel identifiant peut créer un doublon. Vérifiez d’abord l’historique.",
          "आपका लिखा पाठ बना रहेगा। नई संदेश ID के साथ दोबारा भेजने पर संदेश दोहराया जा सकता है। पहले इतिहास देखें।",
        )} cancel={() => confirming.set(false)} confirm={() => c.discardFirstDelivery(attempt)} />
      </If>
    </View>
  )
}

function location(c: Conversation, resource: string) {
  if (!resource.startsWith("\0"))
    return [c.list().find((item) => item.id === resource)?.title, resource].filter(Boolean).join(" · ")
  try {
    const [project, path, quick] = JSON.parse(resource.slice(1))
    return [quick ? l("快速对话", "Quick chat") : tr("new_session_c57c30bc"), project, path].filter(Boolean).join(" · ")
  } catch {
    return tr("new_session_c57c30bc")
  }
}

export function DraftRetention(props: { chat: Conversation; save?: typeof saveFile }) {
  const c = props.chat, r = c.retention, w = c.withdrawals
  const index = signal(0)
  const position = () => index() % Math.max(1, w.items().length)
  const selected = () => w.items()[position()]
  const locked = () => c.busy() || c.connecting() || w.reading()
  const decision = signal<Decision | null>(null), managing = signal(false), exporting = signal(false)
  const attachments = () => !!c.images.items().length || !!c.files.items().length
  const recoverable = () => attachments() || c.protectedDraft() || c.textSaveFailed() || (!c.selected() && !!c.draft())
  const canOffer = () => !!r.current() || (!c.photoReview?.() && !!r.scope() && recoverable())
  const label = () => {
    if (r.saving()) return tr("desktop_saving")
    if (r.uncertain()) return tr("desktop_uncertain")
    if (r.current() && r.matches()) return tr("desktop_saved")
    if (r.current() && r.occupied()) return l("本机副本与当前草稿不同。请更新或删除副本后再发送。", "Update or remove the older local copy before sending.")
    if (r.current()) return tr("desktop_restore")
    if (c.textSaveFailed()) return tr("desktop_save_failed")
    return tr("draft_lost_on_reload")
  }
  async function backup(entry?: Retained) {
    const source = r.backup(entry)
    if (!source || exporting()) return
    exporting.set(true)
    const current = () => (!entry || managing()) && r.backup(entry)?.identity === source.identity
    const authorized = async () => current() && (!entry || (await checkOwner(entry.origin) && current()))
    try {
      if (!await authorized()) throw Error()
      const saved = await (props.save ?? saveFile)("Lotus-draft-backup", "json",
        JSON.stringify({ version: 1, content: source.content, uncertain: source.uncertain }), authorized)
      if (saved && current()) {
        managing.set(false)
        c.notice.set(l("已导出到下载文件夹。", "Exported to Downloads."))
      }
    } catch {
      if (current()) {
        managing.set(false)
        c.notice.set(l("无法导出草稿，请重试。", "Could not export the draft. Try again."))
      }
    } finally {
      exporting.set(false)
    }
  }
  function copyLabel(row: Retained) {
    const title = row.resource === c.selected() && row !== r.current()
      ? l("会话身份不匹配，仅可另存或删除", "Different chat identity. Save a copy or remove it.",
          "對話身分不符，僅可另存或刪除", "会話が異なるため、別名保存または削除のみ可能です。",
          "Discussion différente. Enregistrez une copie ou supprimez-la.",
          "चैट की पहचान अलग है। केवल प्रति सहेजें या हटाएँ।")
      : location(c, row.resource)
    return [title, new Date(row.at).toLocaleString(), tr(row.value.delivery ? "desktop_uncertain" : "desktop_saved")].join(" · ")
  }
  const decide = (kind: Decision["kind"], entry: Retained) => {
    managing.set(false)
    decision.set({ kind, entry })
  }
  const forget = (entry?: Retained) => r.memoryOnly(entry) ? l("放弃核对", "Discard receipt") : tr("desktop_forget")
  const decideLabel = () => decision()?.kind === "restart" ? tr("desktop_new_draft")
    : decision()?.kind === "replace" ? l("更新本机副本", "Replace saved draft") : forget(decision()?.entry)
  const valid = () => {
    const item = decision()
    if (!item || r.busy()) return false
    if (item.kind === "remove") return r.rows().includes(item.entry)
    return item.entry === r.current() && (item.kind === "replace" ? r.canSave() : !r.occupied() || r.matches())
  }
  const manageLabel = () => l("管理草稿", "Manage drafts")
  return (
    <View>
      <Each of={c.firstDelivery() ? [c.firstDelivery()!] : []} key={item => item}>
        {() => <FirstDeliveryNotice chat={c} />}
      </Each>
      <If when={r.stale() && (!c.selected() || !!c.info())}>
        <Text class="px-2 text-xs text-destructive">
          {l("会话身份已变化。请清空原稿后重新导入。", "This conversation changed. Clear this draft before importing again.")}
        </Text>
      </If>
      <If when={!!c.priorText?.review()}>
        <EarlierText chat={c} />
      </If>
      <If when={r.unavailable()}>
        <View class="flex-row flex-wrap items-center gap-2 px-2">
          <Text style={statusWidth} class="min-w-0 grow shrink text-xs text-destructive">
            {l("暂时无法读取本机草稿。", "Local drafts are unavailable.")}
          </Text>
          <Button wrapLabel id="reload-drafts" compact label={tr("desktop_retry")} onPress={() => void r.reload()} />
        </View>
      </If>
      <If when={!!r.issue()}>
        <Text testID="draft-error" class="px-2 text-xs text-destructive">{r.issue()}</Text>
      </If>
      <If when={canOffer() || r.rows().length > 0 || c.waitingDrafts().length > 0}>
        <View testID="draft-retention" class="flex-row flex-wrap items-center gap-2 px-2 py-1">
          <If when={canOffer()}>
            <Text testID="draft-status" style={statusWidth} class="min-w-0 grow shrink text-xs text-muted-foreground">{label()}</Text>
            <If when={!r.uncertain() && !r.matches() && r.occupied()}>
              <Button wrapLabel compact id="save-draft" label={r.current() ? l("更新本机副本", "Replace saved draft") : tr("desktop_save")}
                disabled={!r.canSave()}
                onPress={() => r.current() ? decide("replace", r.current()!) : void r.save()} />
            </If>
            <If when={!!r.current() && !r.occupied() && (!r.uncertain() || !!r.current()?.value.delivery?.guidance)}>
              <Button wrapLabel compact id="restore-draft" label={tr("desktop_restore")} disabled={r.busy()} onPress={r.restore} />
            </If>
            <If when={r.uncertain()}>
              <Button wrapLabel compact id="check-delivery" label={tr("desktop_check")} disabled={r.busy()} onPress={() => void r.check()} />
              <Button wrapLabel compact id="restart-draft" label={tr("desktop_new_draft")} disabled={r.busy() || (r.occupied() && !r.matches())}
                onPress={() => decide("restart", r.current()!)} />
            </If>
            <If when={!!r.current()}>
              <Button wrapLabel compact id="forget-draft" label={forget(r.current())} disabled={r.busy()}
                onPress={() => decide("remove", r.current()!)} />
            </If>
            <If when={r.occupied() && (!!r.issue() || c.textSaveFailed() || r.unavailable())}>
              <Button wrapLabel compact id="export-draft" label={l("导出完整草稿", "Export draft")} disabled={exporting() || r.busy()}
                onPress={() => void backup()} />
            </If>
          </If>
          <If when={r.rows().length > (r.current() ? 1 : 0) || c.waitingDrafts().length > 0}>
            <Button wrapLabel id="manage-drafts" compact label={manageLabel()} onPress={() => managing.set(true)} />
          </If>
        </View>
      </If>
      <If when={!!c.info()?.birth && c.info()?.executionAllowed === true && !!w.items().length}>
        <View class="flex-row flex-wrap items-center gap-2 px-2 py-1">
          <Text style={statusWidth} class="min-w-0 grow shrink text-xs text-muted-foreground">
            {l("已撤回", "Withdrawn", "已撤回", "取り消し済み", "Retiré", "वापस लिया") +
              " · " + (position() + 1) + "/" + w.items().length + " · " +
              (selected()?.text.slice(0, 60) || tr("add_images_9f0d4e46"))}
          </Text>
          <If when={w.items().length > 1}>
            <Button wrapLabel id="next-withdrawn" compact disabled={locked()}
              label={l("下一条", "Next", "下一則", "次の項目", "Suivant", "अगला")}
              onPress={() => index.set(position() + 1)} />
          </If>
          <Button wrapLabel id="restore-withdrawn" compact label={tr("composer_restore_previous_draft")}
            disabled={r.busy() || r.occupied() || !!r.current() || locked()}
            onPress={() => void w.restore(selected())} />
          <If when={!!selected()?.text && (!!selected()?.images.length || !!selected()?.incomplete)}>
            <Button wrapLabel id="restore-withdrawn-text" compact label={tr("analysis_keep")}
              disabled={r.busy() || r.occupied() || !!r.current() || locked()}
              onPress={() => void w.restore(selected(), true)} />
          </If>
          <Button wrapLabel id="drop-withdrawn" compact label={tr("remove_6135d415")} disabled={locked()} onPress={() => w.drop(selected())} />
        </View>
      </If>
      <If when={w.discardOnly()}>
        <ReadOnlyWithdrawals chat={c} />
      </If>
      <If when={managing()}>
        <DialogFrame title={manageLabel()} onDismiss={() => managing.set(false)}>
          <View class="shrink gap-3 rounded-xl bg-background p-4">
            <Text class="text-base font-semibold text-foreground">{manageLabel()}</Text>
            <Scroll class="shrink" style={{ maxHeight: Math.max(100, windowSize().height - 160) }}>
              <View class="gap-3">
                <Each of={r.rows()} key={(row) => row.value.revision}>
                  {(row, index) => (
                    <View class="gap-2">
                      <Text class="text-sm text-foreground">
                        {copyLabel(row())}
                      </Text>
                      <View class="flex-row flex-wrap items-center gap-2">
                        <Button compact id={"export-copy-" + index()} disabled={exporting() || r.busy() || r.unavailable()}
                          label={l("另存副本", "Save a copy", "另存副本", "コピーを保存", "Enregistrer une copie", "प्रति सहेजें")}
                          onPress={() => void backup(row())} />
                        <Button compact id={"discard-copy-" + index()} label={forget(row())} disabled={exporting()}
                          onPress={() => decide("remove", row())} />
                      </View>
                    </View>
                  )}
                </Each>
                <Each of={c.waitingDrafts()} key={(resource) => resource}>
                  {(resource) => (
                    <Text class="text-sm text-foreground">
                      {location(c, resource()) + " · " + l("返回该会话处理未发送内容。", "Open this conversation to review unsent content.")}
                    </Text>
                  )}
                </Each>
              </View>
            </Scroll>
            <Button id="close-drafts" label={tr("close_3fd47edc")} onPress={() => managing.set(false)} />
          </View>
        </DialogFrame>
      </If>
      <If when={!!decision()}>
        <Modal title={decideLabel()} danger action={decideLabel()} disabled={!valid()}
          description={decision()?.entry.value.delivery
            ? l("消息可能已送达。继续后将无法再核对本次发送，再次发送可能重复。", "The message may already have arrived. Continuing discards this receipt and may cause a duplicate if sent again.")
            : l("当前输入会保留，之前保存的副本将被移除。", "Your current input will stay. The previous copy will be removed.")}
          cancel={() => decision.set(null)}
          confirm={() => {
            const item = decision()
            if (!item || !valid()) return
            decision.set(null)
            if (item.kind === "remove") void r.discard(item.entry)
            else if (item.kind === "replace") void r.save()
            else void r.continueAsNew(item.entry)
          }} />
      </If>
    </View>
  )
}
