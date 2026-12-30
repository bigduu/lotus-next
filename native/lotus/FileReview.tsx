import { computed, Scroll, signal, Text, View, windowSize } from "nsh"
import { Button, DialogFrame, Icon, IconButton, Modal } from "../lotus-kit"
import { permissionSummary } from "./ComposerPermission"
import type { Conversation } from "./conversation"
import { fileLabel, type ReviewedFile } from "./fileDraft"
import { localize as l, text as tr } from "./preferences"
import { selectionLimit } from "./zipText"

// Avoid handing an entire multi-megabyte document to a single native text view.
// Keep every character reachable, including pairs straddling a page boundary.
function pages(file: ReviewedFile) {
  return file.parts.flatMap((part) => {
    const name = fileLabel(file, part)
    const result = []
    let start = 0
    do {
      let end = start + 4096
      if (/[\udc00-\udfff]/.test(part.text.charAt(end))) end--
      result.push({ name, text: part.text.slice(start, end) })
      start = end
    } while (start < part.text.length)
    return result
  })
}

function Review(props: { chat: Conversation }) {
  const c = props.chat, files = c.files
  const source = files.review
  const entries = () => source()?.index?.entries ?? []
  const selected = signal<string[]>([]), page = signal(0)
  const bytes = computed(() => entries().reduce((n, e) => n + (selected().includes(e.name) ? e.size : 0), 0))
  const content = computed(() => {
    const preview = source()?.preview
    return preview ? pages(preview) : []
  })
  const current = () => content()[page()]
  const destination = () => [
    c.base(), c.info()?.title || tr("new_session_c57c30bc"), c.selected() || c.projectId(),
    c.info()?.workspace || c.workspacePath(), c.info()?.provider || c.draftModel()?.provider,
    c.info()?.model || c.draftModel()?.model,
  ].filter(Boolean).join(" · ")
  return (
    <DialogFrame title={tr("analysis_open")} width={640} onDismiss={files.cancel}>
      <View testID="review-file" class="shrink gap-3 rounded-2xl border border-border bg-background p-4 shadow-xl">
        <Text class="text-base font-semibold text-foreground">{tr("analysis_open")}</Text>
        <Scroll class="shrink" style={{ maxHeight: Math.max(100, windowSize().height - 245) }}>
          <View class="gap-2">
            <Text class="text-sm text-muted-foreground">{tr("analysis_snapshot")}</Text>
            <Text testID="file-destination" class="text-sm font-medium text-foreground">{destination()}</Text>
            <Text testID="file-permission" class="text-sm text-foreground">{permissionSummary(c)}</Text>
            <If when={!source()?.preview}>
              <Text class="text-sm font-medium text-foreground">{source()?.name}</Text>
              <Text class="text-xs text-muted-foreground">{tr("analysis_limit")}</Text>
              <Each of={entries()} key={(item) => item.name}>
                {(item, index) => (
                  <View
                    testID={"zip-entry-" + index()}
                    role="checkbox"
                    accessible
                    focusable
                    accessibilityLabel={item().name}
                    accessibilityState={{ checked: selected().includes(item().name) }}
                    class="flex-row items-center gap-2 rounded-lg bg-muted p-2 hover:bg-accent"
                    onPress={() => {
                      const name = item().name
                      selected.update((values) => values.includes(name) ? values.filter((v) => v !== name) : [...values, name])
                      files.error.set("")
                    }}
                  >
                    <View class="size-4 items-center justify-center rounded border border-input">
                      <If when={selected().includes(item().name)}><Icon name="check" size={13} /></If>
                    </View>
                    <Text class="min-w-0 flex-1 text-sm text-foreground">{item().name}</Text>
                    <Text class="text-xs text-muted-foreground">{item().size + " B"}</Text>
                  </View>
                )}
              </Each>
            </If>
            <If when={!!source()?.preview}>
              <Text testID="preview-source" class="font-mono text-sm font-medium text-foreground">{current()?.name}</Text>
              <View selectable class="rounded-xl bg-muted p-3">
                <Text testID="preview-content" class="font-mono text-sm leading-5 text-foreground">{current()?.text}</Text>
              </View>
            </If>
          </View>
        </Scroll>
        <If when={!!files.error()}>
          <Text class="text-sm text-destructive">{files.error()}</Text>
        </If>
        <If when={!source()?.preview}>
          <Text class={bytes() > selectionLimit ? "text-sm text-destructive" : "text-sm text-muted-foreground"}>
            {selected().length + " / " + entries().length + " · " + bytes() + " / " + selectionLimit + " B"}
          </Text>
        </If>
        <If when={content().length > 1}>
          <View class="flex-row items-center justify-center gap-2">
            <IconButton id="file-prev" label={tr("subagent_previous_page")} icon="back" disabled={page() === 0}
              onPress={() => page.update((n) => n - 1)} />
            <Text class="text-sm text-foreground">{page() + 1 + " / " + content().length}</Text>
            <IconButton id="file-next" label={tr("subagent_next_page")} icon="next" disabled={page() + 1 >= content().length}
              onPress={() => page.update((n) => n + 1)} />
          </View>
        </If>
        <View class="flex-row flex-wrap items-center justify-end gap-2">
          <If when={!!source()?.index && !!source()?.preview}>
            <Button id="file-back" label={tr("objectives_back")} compact onPress={() => { page.set(0); files.back() }} />
          </If>
          <Button id="file-cancel" compact label={tr(source()?.attached ? "close_3fd47edc" : "cancel_2cd0f3be")}
            onPress={files.cancel} />
          <If when={!source()?.preview}>
            <Button id="file-preview" variant="primary" compact label={tr("preview_13d61fea")}
              disabled={!files.current() || !selected().length || bytes() > selectionLimit}
              onPress={() => files.preview(selected())} />
          </If>
          <If when={!!source()?.preview && (!source()?.attached || !files.verified(source()!.preview!))}>
            <Button id="file-confirm" variant="primary" compact
              label={source()?.attached ? l("确认发送目标", "Confirm destination") : tr("analysis_insert")}
              disabled={!files.current()} onPress={files.confirm} />
          </If>
        </View>
      </View>
    </DialogFrame>
  )
}

function InaccessibleFiles(props: { chat: Conversation }) {
  const c = props.chat
  const decision = signal<{ current(): boolean } | null>(null)
  const label = () => l("移除待发文件", "Remove unsent files", "移除待傳檔案", "未送信のファイルを外す",
    "Retirer les fichiers non envoyés", "न भेजी गई फ़ाइलें हटाएँ")
  function ask() {
    if (!c.canDiscardFiles()) return
    const current = c.captureVisit(), items = c.files.items()
    decision.set({ current: () => current() && c.canDiscardFiles() && c.files.items() === items })
  }
  function confirm() {
    if (!decision()?.current()) return
    decision.set(null)
    c.files.replace([])
  }
  return (
    <View class="flex-row flex-wrap px-2 py-1">
      <Button id="forget-disabled-files" compact label={label()} onPress={ask} />
      <If when={!!decision()}>
        <Modal title={label()} action={label()} danger disabled={!decision()?.current()}
          description={l("无法访问此会话。将从当前输入移除所有待发文件，保留文字、图片和已保存的草稿。此操作无法撤销。",
            "This chat is unavailable. Remove all unsent files from this input? Text, images and saved drafts will remain. This cannot be undone.",
            "無法存取此對話。將從目前輸入移除所有待傳檔案，保留文字、圖片和已儲存的草稿。此操作無法復原。",
            "この会話にアクセスできません。入力中の未送信ファイルをすべて外します。テキスト、画像、保存済みの下書きは残ります。この操作は元に戻せません。",
            "Cette discussion est inaccessible. Retirer tous les fichiers non envoyés de la saisie actuelle ? Le texte, les images et les brouillons enregistrés seront conservés. Cette action est irréversible.",
            "यह चैट उपलब्ध नहीं है। मौजूदा इनपुट से सभी न भेजी गई फ़ाइलें हटाएँ? पाठ, चित्र और सहेजे गए ड्राफ़्ट बने रहेंगे। यह कार्रवाई पूर्ववत नहीं की जा सकती।")}
          cancel={() => decision.set(null)} confirm={confirm} />
      </If>
    </View>
  )
}

export function FileStrip(props: { chat: Conversation }) {
  const files = props.chat.files
  return (
    <View>
      <If when={files.loading()}>
        <View class="flex-row items-center gap-1 px-2">
          <Text class="flex-1 text-sm text-muted-foreground">{tr("loading_4927a53b")}</Text>
          <Button compact id="cancel-picker" label={tr("cancel_2cd0f3be")} onPress={files.cancel} />
        </View>
      </If>
      <If when={files.items().length > 0 && (!props.chat.selected() || !!props.chat.info()?.birth)}>
        <If when={!files.items().every(files.verified)}>
          <Text class="px-2 text-xs text-muted-foreground">
            {l("请打开标记的文件，重新核对发送目标。", "Open the marked files to review their destination.")}
          </Text>
        </If>
        <Scroll horizontal class="h-11">
          <View class="flex-row items-center gap-2 px-2">
            <Each of={files.items()} key={(file) => file.name}>
              {(file, index) => (
                <View class="flex-row items-center rounded-lg border border-input pl-2">
                  <View role="button" accessible focusable testID={"file-" + index()}
                    class="h-8 flex-row items-center gap-2 hover:bg-accent"
                    accessibilityLabel={tr("preview_13d61fea") + " " + file().name}
                    disabled={files.locked() || files.pending()} onPress={() => files.view(file())}>
                    <Icon name="page" />
                    <Text class="max-w-[192px] truncate text-sm text-foreground">
                      {(files.verified(file()) ? "" : "! ") + file().name}
                    </Text>
                    <Text class="text-xs text-muted-foreground">{file().parts.length}</Text>
                  </View>
                  <IconButton id={"remove-file-" + index()} icon="close" label={tr("remove_6135d415") + " " + file().name}
                    disabled={files.locked() || files.pending()} onPress={() => files.remove(file())} />
                </View>
              )}
            </Each>
          </View>
        </Scroll>
      </If>
      <If when={props.chat.canDiscardFiles()}><InaccessibleFiles chat={props.chat} /></If>
      <If when={!!files.review()}><Review chat={props.chat} /></If>
    </View>
  )
}
