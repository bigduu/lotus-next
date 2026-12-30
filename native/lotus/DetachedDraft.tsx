import { Clipboard, signal, Text, View } from "nsh"
import { Button, IconButton, Modal } from "../lotus-kit"
import { handoffText } from "./locales/handoff"
import { localize as l } from "./preferences"
import type { Conversation } from "./conversation"

type Part = { kind: "main" | "side" | "unconfirmed"; text: string }
export type DetachedDraft = { scope: string; parts: readonly Part[] }

// Keep only text written in the old editors. An unresolved retry can have
// no typed message. In that case keep the warning, never the server turn.
export function separateDraft(
  scope: string | undefined,
  previous: DetachedDraft | undefined,
  main: string,
  side: string,
  submitted?: { message?: string },
): DetachedDraft | undefined {
  if (!scope) return
  const parts = previous?.scope === scope ? [...previous.parts] : []
  if (main) parts.push({ kind: "main", text: main })
  const same = submitted?.message === side.trim()
  if (submitted) parts.push({ kind: "unconfirmed", text: same ? side : submitted.message ?? "" })
  if (side && !same) parts.push({ kind: "side", text: side })
  if (parts.length) return { scope, parts }
}

function heading(part: Part) {
  if (part.kind === "main") return handoffText("chatDraft")
  return part.kind === "side"
    ? l("侧聊草稿", "Side chat draft", "側聊草稿", "サイドチャットの下書き", "Brouillon de discussion parallèle", "साइड चैट का ड्राफ़्ट")
    : l("侧聊问题可能已发送", "Side question may have been sent", "側聊問題可能已送出",
        "送信済みの可能性がある質問", "Question peut-être déjà envoyée", "साइड चैट का सवाल शायद भेजा जा चुका है")
}

const discard = () => l("丢弃原稿", "Discard old drafts", "捨棄原稿", "元の下書きを破棄", "Supprimer les anciens brouillons", "पुराने ड्राफ़्ट हटाएँ")
const discardWarning = () => l(
  "丢弃后无法取回这些原稿，包括未发送的侧聊问题。", "You cannot recover these drafts, including unsent side questions, after discarding them.",
  "捨棄後無法取回這些原稿，包括未傳送的側聊問題。", "未送信のサイドチャットの質問を含め、破棄した下書きは復元できません。",
  "Les brouillons supprimés, y compris les questions non envoyées, seront irrécupérables.",
  "हटाए गए ड्राफ़्ट और साइड चैट के न भेजे गए सवाल वापस नहीं मिलेंगे।",
)
const warning = () => l(
  "会话已更换。侧聊问题可能已发送，请先核对记录，避免重复发送。",
  "This chat was replaced. Your side question may have been sent. Check the history before sending again.",
  "對話已更換。側聊問題可能已送出，請先核對記錄，避免重複傳送。",
  "会話が置き換わりました。サイドチャットの質問は送信済みの可能性があります。再送前に履歴を確認してください。",
  "La conversation a changé. Votre question a peut-être déjà été envoyée. Vérifiez l’historique avant de la renvoyer.",
  "चैट बदल गई है। साइड चैट का सवाल शायद भेजा जा चुका है। दोबारा भेजने से पहले इतिहास जाँचें।",
)

export function DetachedNotice(props: { chat: Conversation }) {
  const current = () => props.chat.detachedDraft()
  const pending = () => current()?.parts.some(part => part.kind === "unconfirmed")
  const confirming = signal<DetachedDraft | undefined>(undefined)
  function copy() {
    const draft = current()
    if (!draft) return
    const entries = draft.parts.filter(part => !!part.text)
    if (!entries.length) return
    const text = draft.parts.length === 1 ? entries[0].text
      : entries.map(part => "[" + heading(part) + "]\n" + part.text).join("\n\n")
    const failed = () => {
      if (current() === draft) props.chat.notice.set(l("无法复制原稿", "Could not copy drafts", "無法複製原稿",
        "下書きをコピーできません", "Impossible de copier les brouillons", "ड्राफ़्ट कॉपी नहीं हुए"))
    }
    void Clipboard.writeText(text).then(result => { if (result === "failed") failed() }).catch(failed)
  }
  function drop() {
    const draft = current()
    if (!draft) return
    if (draft.parts.some(part => part.kind !== "main")) confirming.set(draft)
    else props.chat.discardDetached(draft)
  }
  return (
    <View class="flex-row flex-wrap items-center gap-2 px-2">
      <If when={pending()} else={
        <Text class="min-w-0 flex-1 text-sm text-muted-foreground">
          {l("会话身份已更换，原草稿已移出输入框。", "This session was replaced. Your old drafts are separate.",
            "對話身分已更換，原草稿已移出輸入框。", "会話が置き換わり、元の下書きは別に保管されています。",
            "Cette conversation a été remplacée. Vos anciens brouillons restent à part.",
            "यह चैट बदल गई है। आपके पुराने ड्राफ़्ट अलग रखे गए हैं।")}
        </Text>
      }>
        <Text testID="detached-delivery-unknown" class="min-w-0 flex-1 text-sm text-destructive">{warning()}</Text>
      </If>
      <If when={current()?.parts.some(part => !!part.text)}>
        <Button compact id="copy-detached" onPress={copy} label={l("复制原稿", "Copy old drafts", "複製原稿",
          "元の下書きをコピー", "Copier les brouillons", "पुराने ड्राफ़्ट कॉपी करें")} />
      </If>
      <IconButton id="drop-detached" icon="close" label={discard()} onPress={drop} />
      <If when={!!confirming() && confirming() === current()}>
        <Modal title={discard()} action={discard()} description={pending() ? warning() : discardWarning()} danger
          cancel={() => confirming.set(undefined)}
          confirm={() => {
            const draft = confirming()
            confirming.set(undefined)
            if (draft) props.chat.discardDetached(draft)
          }} />
      </If>
    </View>
  )
}
