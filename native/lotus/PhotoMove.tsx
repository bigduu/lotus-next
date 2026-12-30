import { Text, View } from "nsh"
import { Button, IconButton } from "../lotus-kit"
import type { Conversation } from "./conversation"
import { localize as l, text as tr } from "./preferences"

function otherDraftHint(kind: ReturnType<Conversation["separateDraftKind"]>) {
  if (kind === "detached") return l(
    "转移图片前，请先复制要保留的内容，再点 × 丢弃原稿。",
    "Before moving your images, copy what you need, then use × to discard the old drafts.",
    "轉移圖片前，請先複製要保留的內容，再按 × 捨棄原稿。",
    "画像を移す前に、必要な内容をコピーしてから × で元の下書きを破棄してください。",
    "Avant de déplacer les images, copiez ce que vous souhaitez garder, puis supprimez les anciens brouillons avec ×.",
    "चित्र ले जाने से पहले ज़रूरी सामग्री कॉपी करें, फिर × दबाकर पुराने ड्राफ़्ट हटाएँ।",
  )
  if (kind === "side") return l(
    "请先到侧聊处理提问、引用或待核对的消息，再转移图片。",
    "Review any questions, quotes or unconfirmed messages in side chat before moving your images.",
    "請先到側聊處理提問、引用或待核對的訊息，再轉移圖片。",
    "画像を移す前に、サイドチャットの質問、引用、送信未確認のメッセージを確認してください。",
    "Avant de déplacer les images, vérifiez les questions, citations ou messages non confirmés dans l’aparté.",
    "चित्र ले जाने से पहले साइड चैट में प्रश्न, उद्धरण या अपुष्ट संदेश जाँचें।",
  )
  if (kind === "withdrawn") return l(
    "请先处理已撤回的消息，再转移图片。恢复消息需要空白草稿。",
    "Review withdrawn messages before moving your images. Restoring a message requires an empty draft.",
    "請先處理已撤回的訊息，再轉移圖片。還原訊息需要空白草稿。",
    "画像を移す前に、取り消したメッセージを確認してください。復元には空の下書きが必要です。",
    "Vérifiez les messages retirés avant de déplacer vos images. Pour restaurer un message, le brouillon doit être vide.",
    "चित्र ले जाने से पहले वापस लिए गए संदेश जाँचें। संदेश बहाल करने के लिए खाली ड्राफ़्ट चाहिए।",
  )
}

export function PhotoMove(props: { chat: Conversation }) {
  const c = props.chat
  const restore = () => !!c.photoOffer?.() && c.canRestore()
  const hint = () => c.photoOffer?.() && !restore() ? otherDraftHint(c.separateDraftKind()) : undefined
  const locked = () => c.busy() || c.connecting() || c.images.loading()
  return (
    <View>
      <If when={c.photoReview?.() || c.photoOffer?.()}>
        <View class="flex-row flex-wrap items-center gap-2 px-2 py-1">
          <Text testID={hint() ? "photo-source-draft" : undefined} class="min-w-0 flex-1 text-xs text-muted-foreground">
            {restore() ? l(
              "请先恢复原草稿，已添加的图片会保留。",
              "Restore the previous draft first. Your images will stay attached.",
              "請先還原原草稿，已加入的圖片會保留。",
              "先に元の下書きを復元してください。添付画像は残ります。",
              "Restaurez d’abord le brouillon précédent. Les images resteront jointes.",
              "पहले पिछला ड्राफ़्ट बहाल करें। जोड़ी गई तस्वीरें बनी रहेंगी।",
            ) : hint() ?? tr(c.photoReview() ? "local_image_review" : "local_image_limit")}
          </Text>
          <If when={restore()}>
            <Button id="restore-photo-draft" compact label={tr("composer_restore_previous_draft")} disabled={locked()}
              onPress={() => { if (restore() && !locked()) c.recall() }} />
          </If>
          <If when={!!c.photoReview()}>
            <Button id="return-photos" compact label={tr("local_image_return")} disabled={!c.canReturnPhotos()}
              onPress={() => void c.returnPhotos()} />
          </If>
          <If when={!c.photoReview()}>
            <Button id="move-photos" compact label={tr("local_image_move")} disabled={!c.canMovePhotos()}
              onPress={c.movePhotos} />
          </If>
        </View>
      </If>
      <If when={!!c.photoReview?.() && !!c.photoMismatch?.()}>
        <Text testID="photo-source-mismatch" class="px-2 text-xs text-destructive">
          {l(
            "无法核对原会话。请保留草稿，确认连接和会话后重试。",
            "Could not verify the original chat. Keep your draft and check the connection and session before retrying.",
            "無法核對原對話。請保留草稿，確認連線和工作階段後再試。",
            "元のチャットを確認できません。下書きを残し、接続とセッションを確認してください。",
            "Conversation d’origine non confirmée. Gardez le brouillon et vérifiez la connexion et la session.",
            "मूल चैट की पुष्टि नहीं हुई। ड्राफ़्ट बनाए रखें और कनेक्शन व सत्र जाँचें।",
          )}
        </Text>
      </If>
    </View>
  )
}

export function QuickPhotoPicker(props: { chat: Conversation }) {
  const c = props.chat
  return (
    <If when={!!c.canStagePhotos?.()}>
      <IconButton id="quick-photo" icon="image" label={tr("add_images_9f0d4e46")}
        disabled={c.connecting() || c.busy() || c.images.loading()} onPress={() => void c.images.add()} />
    </If>
  )
}
