import { Modal } from "../lotus-kit"
import { localize as l } from "./preferences"
import type { createExitReview } from "./DesktopExit"
import { workExitWarning } from "./SupervisorDelivery"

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

export const draftWarning = () => l(
  "还有草稿只保存在内存中，退出后将丢失。请先返回草稿，另存需要的内容。",
  "Some drafts are only in memory. Quitting will discard them. Return to your drafts and save anything you need.",
  "仍有草稿只保存在記憶體中，結束後將遺失。請先返回草稿，另存需要的內容。",
  "一部の下書きはメモリにのみ保存されています。終了すると失われるため、下書きに戻って必要な内容を保存してください。",
  "Certains brouillons ne sont conservés qu’en mémoire. Ils seront perdus à la fermeture. Revenez à vos brouillons pour enregistrer ce dont vous avez besoin.",
  "कुछ ड्राफ़्ट केवल मेमोरी में हैं। ऐप बंद करने पर वे मिट जाएंगे। अपने ड्राफ़्ट पर लौटकर ज़रूरी सामग्री सहेज लें।",
)

export function DesktopExitDialog(props: { review: ReturnType<typeof createExitReview> }) {
  const quit = props.review
  const message = () => [
    quit.interrupted() && interruptedWarning(),
    quit.work() && workExitWarning(),
    quit.drafts() && draftWarning(),
  ].filter(Boolean).join("\n\n")
  return (
    <If when={quit.visible()}>
      <Modal danger title={l("确认退出", "Confirm quit", "確認退出", "終了の確認", "Confirmer la fermeture", "बाहर निकलने की पुष्टि करें")}
        description={message()} action={l("仍然退出", "Quit anyway", "仍然退出", "終了する", "Quitter", "फिर भी बाहर निकलें")}
        cancel={quit.cancel} confirm={quit.confirm} />
    </If>
  )
}
