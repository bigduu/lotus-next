import { Text, View, token } from "nsh"
import { Button, Modal } from "../lotus-kit"
import { Attachments } from "./HistoryCards"
import { localize as l } from "./preferences"
import type { supervisorOutbox } from "./SupervisorOutbox"
import type { Delivery } from "./SupervisorPreviews"

type Outbox = ReturnType<typeof supervisorOutbox>

export const workExitWarning = () => l(
  "还有工单消息待处理。断开或退出后将失去本次核对和重试记录。请先检查工单，避免重复发送。",
  "A work message still needs attention. Disconnecting or quitting will clear its review and retry details. Check the work first to avoid sending twice.",
  "還有工單訊息待處理。中斷或退出後將失去本次核對和重試紀錄。請先檢查工單，避免重複傳送。",
  "未確認の作業メッセージがあります。切断または終了すると、確認と再試行の記録が失われます。重複送信を防ぐため、先に作業を確認してください。",
  "Un message reste à vérifier. La déconnexion ou la fermeture effacera les informations de vérification et de nouvel essai. Vérifiez le ticket pour éviter un doublon.",
  "एक कार्य संदेश की जाँच बाकी है। कनेक्शन बंद करने या बाहर निकलने पर जाँच और पुनः प्रयास के विवरण मिट जाएँगे। दोबारा भेजने से पहले कार्य जाँचें।",
)

// Every interrupted managed visit gets the same message, including an
// empty editor. A replacement login cannot infer whether there is a draft.
const interruptedWarning = () => l(
  "本地连接已中断。退出会清除只保存在内存中的内容。请先重新连接，核对草稿和发送结果。",
  "The local connection was interrupted. Quitting clears anything held only in memory. Reconnect first to check your drafts and delivery status.",
  "本機連線已中斷。結束應用程式會清除只保留在記憶體中的內容。請先重新連線，核對草稿和傳送結果。",
  "ローカル接続が切れました。終了するとメモリ内だけにある内容が失われます。先に再接続し、下書きと送信結果を確認してください。",
  "La connexion locale a été interrompue. Si vous quittez, les données conservées uniquement en mémoire seront perdues. Reconnectez-vous pour vérifier vos brouillons et vos envois.",
  "स्थानीय कनेक्शन टूट गया। ऐप बंद करने पर केवल मेमोरी में रखा डेटा मिट जाएगा। पहले फिर से कनेक्ट करके ड्राफ़्ट और भेजे गए संदेशों की स्थिति जाँचें।",
)

export function SupervisorExit(props: { outbox: Outbox }) {
  const quit = props.outbox.quit
  const message = () => [quit.interrupted() && interruptedWarning(), quit.work() && workExitWarning()].filter(Boolean).join("\n\n")
  return (
    <If when={quit.visible()}>
      <Modal danger title={l("确认退出", "Confirm quit", "確認退出", "終了の確認", "Confirmer la fermeture", "बाहर निकलने की पुष्टि करें")}
        description={message()} action={l("仍然退出", "Quit anyway", "仍然退出", "終了する", "Quitter", "फिर भी बाहर निकलें")}
        cancel={quit.cancel} confirm={quit.confirm} />
    </If>
  )
}

function status(state?: string) {
  switch (state) {
    case "sending": return l("正在发送…", "Sending…", "正在傳送…", "送信中…", "Envoi…", "भेज रहे हैं…")
    case "saved": return l("已接收，正在同步历史记录", "Received. Syncing history.", "已接收，正在同步歷史記錄",
      "受信済み。履歴を同期中です。", "Reçu. Synchronisation de l’historique.", "प्राप्त हुआ। इतिहास सिंक हो रहा है।")
    case "unconfirmed": return l("送达待核对。重试会使用原消息和原编号。", "Delivery unconfirmed. Retry uses the original message and ID.",
      "送達待核對。重試會使用原訊息和原編號。", "送信未確認。元のメッセージと ID で再試行します。",
      "Réception non confirmée. Le nouvel essai conserve le message et son identifiant.",
      "डिलीवरी की पुष्टि नहीं हुई। फिर कोशिश करने पर वही संदेश और आईडी इस्तेमाल होंगे।")
    case "rejected": return l("消息未被接受。新草稿已保留。", "Message declined. Your newer draft is intact.",
      "訊息未被接受。新草稿已保留。", "メッセージは受理されませんでした。新しい下書きはそのままです。",
      "Message refusé. Votre nouveau brouillon est intact.", "संदेश अस्वीकार हुआ। नया ड्राफ़्ट सुरक्षित है।")
    case "start_failed": return l("消息已接收，运行未启动。请核对会话，勿重复发送。",
      "Message received but the run didn’t start. Check the chat before continuing. Do not resend.",
      "訊息已接收，執行未啟動。請核對對話，勿重複傳送。",
      "メッセージは受信済みですが実行は開始されていません。再送せず会話を確認してください。",
      "Message reçu mais non démarré. Vérifiez la conversation sans renvoyer le message.",
      "संदेश मिला पर काम शुरू नहीं हुआ। चैट जाँचें और संदेश दोबारा न भेजें।")
    default: return ""
  }
}

function imageSummary(row: Delivery) {
  if (row.state !== "saved" || !row.names?.length) return ""
  const total = row.names.length
  const label = l(`${total} 张图片`, `Images (${total})`, `${total} 張圖片`, `画像 ${total} 枚`,
    `Images (${total})`, `${total} चित्र`)
  return [label, ...new Set(row.names.filter(Boolean))].join(" · ")
}

// Provisional rows never become selectable history, citations or actions.
export function SupervisorDelivery(props: { row: Delivery }) {
  const row = () => props.row
  return (
    <View class="self-end gap-1" style={{ maxWidth: "85%" }}>
      <View class="gap-2 rounded-2xl px-3.5 py-2.5" style={{ backgroundColor: token("user-message-background") }}>
        <If when={!!row().options.reference}>
          <Text class="text-xs" style={{ color: token("user-message-foreground") }}>{row().options.reference?.title}</Text>
        </If>
        <If when={!!imageSummary(row())}>
          <Text testID="supervisor-photo-summary" class="text-xs" style={{ color: token("user-message-foreground") }}>
            {imageSummary(row())}
          </Text>
        </If>
        <If when={!!row().options.images?.length}>
          <View class="flex-row flex-wrap gap-2">
            <Each of={row().options.images ?? []} key={image => image.id}>
              {(image, index) => (
                <View testID={"supervisor-photo-" + index()}>
                  <Attachments images={["data:" + image().type + ";base64," + image().base64]} />
                </View>
              )}
            </Each>
          </View>
        </If>
        <Text class="text-base" style={{ color: token("user-message-foreground") }}>{row().text}</Text>
      </View>
      <Text testID={"supervisor-" + row().state} class="self-end text-xs text-muted-foreground">
        {status(row().state)}
      </Text>
    </View>
  )
}

// Acknowledging a failed start is not authority to resume the entire
// Supervisor. Selected-input activation is limited to ordinary Roots.
export function SupervisorReview(props: { outbox: Outbox; canSend(): boolean; send(): void }) {
  const box = props.outbox
  const state = () => box.pending()?.state
  return (
    <>
      <If when={!!box.channel.state() && !state()}>
        <View class="flex-row flex-wrap items-center gap-2 px-2 pb-2">
          <If when={box.channel.state() === "failed"}>
            <Button id="supervisor-reload-work" compact label={l(
              "重新核对工单入口", "Recheck work availability", "重新核對工單入口",
              "作業の送信先を再確認", "Revérifier les tickets", "कार्य की उपलब्धता फिर जाँचें",
            )} onPress={box.channel.refresh} />
          </If>
          <If when={box.channel.state() !== "failed"}>
            <Button id="supervisor-send-work" variant="primary" compact label={l(
              "发送至工单", "Send to ticket", "傳送至工單", "作業に送信", "Envoyer au ticket", "कार्य को भेजें",
            )} disabled={!props.canSend()} onPress={props.send} />
          </If>
        </View>
      </If>
      <If when={!!state() && state() !== "sending"}>
        <View class="gap-1 px-2 pb-2">
          <Text testID="supervisor-delivery" class="text-sm text-foreground">{status(state())}</Text>
          <View class="flex-row flex-wrap gap-2">
            <Button id="supervisor-check" compact label={l("刷新记录", "Refresh history", "重新整理記錄", "履歴を更新",
              "Actualiser l’historique", "इतिहास ताज़ा करें")} disabled={box.inReview()} onPress={box.check} />
            <If when={state() !== "start_failed"}>
              <Button id="supervisor-retry" compact label={l("按原样重试", "Retry original", "照原樣重試",
                "元の内容で再試行", "Réessayer à l’identique", "मूल संदेश फिर भेजें")}
                disabled={!box.canRetry()} onPress={box.retry} />
            </If>
            <If when={state() === "rejected" || state() === "start_failed"}>
              <Button id="supervisor-dismiss" compact disabled={box.inReview()} onPress={box.dismiss}
                label={state() === "rejected" ? l("放弃被拒消息", "Discard declined message", "捨棄被拒訊息",
                  "拒否されたメッセージを破棄", "Supprimer le message refusé", "अस्वीकृत संदेश हटाएँ")
                  : l("已核对", "Reviewed", "已核對", "確認しました", "Vérifié", "जाँच लिया")} />
            </If>
          </View>
        </View>
      </If>
    </>
  )
}
