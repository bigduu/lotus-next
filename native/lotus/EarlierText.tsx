import { Scroll, signal, Text, View } from "nsh"
import { Button, Modal } from "../lotus-kit"
import type { Conversation } from "./conversation"
import type { Saved } from "./LocalRecovery"
import { localize as l } from "./preferences"

/** Preserve an unexpected text backup separately from this visit's draft and delivery state. */
export function EarlierText(props: { chat: Conversation }) {
  const previous = props.chat.priorText
  const checking = signal<Saved<string> | undefined>(undefined)
  const title = () => l("另有一份自动保存的文字", "Separate text backup", "另有一份自動儲存的文字",
    "別の下書きがあります", "Autre texte sauvegardé", "एक अलग टेक्स्ट बैकअप है")
  const ready = () => !props.chat.busy() && !props.chat.connecting() && !previous.removing()
  return (
    <View class="flex-row items-center gap-2 px-2 py-1">
      <Text class="min-w-0 flex-1 text-xs text-foreground">{title()}</Text>
      <Button id="review-recovery" compact disabled={!ready()}
        label={l("查看原文", "Review text", "檢視原文", "原文を確認", "Afficher le texte", "मूल टेक्स्ट देखें")}
        onPress={() => { if (ready()) checking.set(previous.review()) }} />
      <If when={!!checking() && checking() === previous.review()}>
        <Modal title={title()} danger disabled={!ready()}
          description={l("请先选中并复制需要的文字，核对发送记录。移除这份备份不会更改当前输入或手动保存的副本。",
            "Select and copy any text you need. Check delivery before reusing it. Removing this backup leaves the editor and your manual copy unchanged.",
            "請先選取並複製需要的文字，核對傳送記錄。移除此備份不會變更目前的輸入或手動儲存的副本。",
            "必要な文を選択してコピーし、送信履歴を確認してください。削除しても入力内容や手動保存したコピーは変わりません。",
            "Copiez le texte à garder et vérifiez les envois. Seule cette sauvegarde sera supprimée. La saisie et la copie manuelle seront conservées.",
            "ज़रूरी टेक्स्ट चुनकर कॉपी करें और भेजने का इतिहास जाँचें। यह बैकअप हटाने पर मौजूदा ड्राफ़्ट और हाथ से सहेजी कॉपी नहीं बदलेंगे।")}
          action={l("移除这份自动备份", "Remove this backup", "移除此自動備份",
            "このバックアップを削除", "Supprimer cette sauvegarde", "यह बैकअप हटाएँ")}
          cancel={() => checking.set(undefined)}
          confirm={() => {
            const row = checking()
            if (!row || row !== previous.review() || !ready()) return
            checking.set(undefined)
            void previous.removeReviewed(row)
          }}>
          <Scroll class="h-36">
            <View selectable class="rounded-lg bg-muted p-3">
              <Text testID="prior-recovery-text" class="text-sm text-foreground">{previous.review()?.value ?? ""}</Text>
            </View>
          </Scroll>
        </Modal>
      </If>
    </View>
  )
}
