import { ImageDialog, IconButton, focusRing } from "../lotus-kit"
import { Image, Scroll, Text, View, signal } from "nsh"
import { attachmentSource, imageTypeForName, type Attachment } from "./attachments"
import { ImagePrivacy } from "./ImagePrivacy"
import type { Conversation } from "./conversation"
import { localize as l } from "./preferences"

function mismatch(file: Attachment) {
  const expected = imageTypeForName(file.name)
  return expected && expected !== file.type.toLowerCase().replace(/^image\/jpg$/, "image/jpeg")
}
function label(file: Attachment) {
  return mismatch(file) ? file.name + " (" + file.type + ")" : file.name
}

export function AttachmentStrip(props: { chat: Conversation }) {
  const c = props.chat,
    preview = signal("")
  const active = () => c.images.items().find((file) => file.id === preview())
  return (
    <View>
      <If when={!!(c.workspacePath() || c.projectId()) && !c.selected()}>
        <View class="flex-row items-center gap-1 px-2">
          <Text testID="draft-scope" class="min-w-0 flex-1 truncate text-xs text-muted-foreground">
            {[c.projectId(), c.workspacePath()].filter(Boolean).join("  ·  ")}
          </Text>
          <IconButton
            id="leave-workspace"
            icon="close"
            label="返回普通草稿"
            disabled={c.busy() || c.connecting()}
            onPress={() => c.setWorkspace("", "")}
          />
        </View>
      </If>
      <If when={c.images.loading()}>
        <Text class="p-2 text-xs text-muted-foreground">{l(
          "正在读取图片…", "Reading images…", "正在讀取圖片…", "画像を読み込んでいます…",
          "Lecture des images…", "चित्र पढ़े जा रहे हैं…",
        )}</Text>
      </If>
      <If when={c.images.items().length > 0}>
        <Scroll horizontal class="h-[80px]">
          <View testID="draft-images" class="flex-row gap-2 p-2">
            <Each of={c.images.items()} key={(i) => i.id}>
              {(file, index) => (
                <View class="relative size-16">
                  <View
                    role="button"
                    accessible
                    focusable
                    focusVisibleStyle={focusRing()}
                    accessibilityLabel={label(file())}
                    testID={"photo-" + index()}
                    onPress={() => preview.set(file().id)}
                  >
                    <Image src={attachmentSource(file())} class="size-16 rounded-lg" style={{ objectFit: "contain" }} />
                    <If when={!!mismatch(file())}>
                      <Text class="absolute bottom-0 left-0 rounded bg-background px-1 text-[10px] text-foreground">{file().type}</Text>
                    </If>
                  </View>
                  <View
                    role="button"
                    accessible
                    focusable
                    focusVisibleStyle={focusRing()}
                    accessibilityLabel={l("移除", "Remove", "移除", "削除", "Retirer", "हटाएँ") + " " + label(file())}
                    testID={"remove-photo-" + index()}
                    class="absolute -right-1 -top-1 size-5 items-center justify-center rounded-full bg-foreground"
                    disabled={c.busy() || c.connecting()}
                    onPress={() => c.images.remove(file().id)}
                  >
                    <Text class="text-xs text-background">×</Text>
                  </View>
                </View>
              )}
            </Each>
          </View>
        </Scroll>
        <If when={!!c.imageStatus?.()?.message}>
          <Text testID="image-route" class={c.imageStatus()?.blocked ? "px-2 text-xs text-destructive" : "px-2 text-xs text-muted-foreground"}>
            {c.imageStatus()?.message}
          </Text>
        </If>
      </If>
      <ImagePrivacy chat={c} />
      <If when={!!active()}>
        <ImageDialog
          title={active() ? label(active()!) : "图片预览"}
          src={active() ? attachmentSource(active()!) : ""}
          close={() => preview.set("")}
        />
      </If>
    </View>
  )
}
