import { Scroll, Text, View, windowSize } from "nsh"
import { Button } from "../lotus-kit"
import type { Conversation } from "./conversation"
import type { createComposerSuggestions } from "./ComposerSuggestions"
import { localize as l, text as tr } from "./preferences"

export function PathReview(props: { chat: Conversation; editor: ReturnType<typeof createComposerSuggestions> }) {
  const r = props.chat.pathReview
  // In a short window, show two rows at a time so the photo buttons remain visible.
  const listHeight = () => props.chat.images.items().length && windowSize().height < 640 ? 40 : 84
  return (
    <Each of={r?.pending() ? [r.pending()!] : []} key={item => item}>
      {item => (
        <View class="gap-1 px-2 py-1">
          <Text class="text-xs text-muted-foreground">
            {l(
              "只插入路径，不读取文件。发送前可编辑。",
              "Insert paths only. No files are read. You can edit before sending.",
              "只插入路徑，不讀取檔案。傳送前可編輯。",
              "パスのみを挿入します。ファイルは読みません。送信前に編集できます。",
              "Seuls les chemins sont insérés. Aucun fichier lu. Modifiable avant l’envoi.",
              "केवल पथ जोड़ें। फ़ाइलें पढ़ी नहीं जातीं। भेजने से पहले बदल सकते हैं।",
            )}
          </Text>
          <Scroll style={{ maxHeight: listHeight() }} class="shrink">
            <Text testID="path-review" class="text-sm text-foreground">{item().names.join("\n")}</Text>
          </Scroll>
          <View class="flex-row flex-wrap items-center gap-2">
            <Button compact id="cancel-paths" label={tr("cancel_2cd0f3be")} onPress={r.cancel} />
            <Button compact id="insert-paths" variant="primary" disabled={r.saving()}
              label={l("插入路径", "Insert paths", "插入路徑", "パスを挿入", "Insérer les chemins", "पथ जोड़ें")}
              onPress={() => void r.insert(item(), props.editor.canInsert, props.editor.insertPaths)} />
          </View>
        </View>
      )}
    </Each>
  )
}
