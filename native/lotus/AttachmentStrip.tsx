import { Image, Scroll, Text, View, signal, windowSize } from "nsh"
import { Dialog } from "nsh/base"
import { IconButton } from "./Icons"
import { attachmentSource } from "./attachments"
import type { Conversation } from "./conversation"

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
        <Text class="p-2 text-xs text-muted-foreground">正在读取图片…</Text>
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
                    accessibilityLabel={file().name}
                    testID={"photo-" + index()}
                    onPress={() => preview.set(file().id)}
                  >
                    <Image src={attachmentSource(file())} class="size-16 rounded-lg" style={{ objectFit: "cover" }} />
                  </View>
                  <View
                    role="button"
                    accessible
                    focusable
                    accessibilityLabel={"移除 " + file().name}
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
      </If>
      <If when={!!active()}>
        <Dialog
          accessibilityLabel="图片预览"
          backdropStyle={{ backgroundColor: "#00000099" }}
          onOpenChange={(e) => {
            if (!e.open) preview.set("")
          }}
          style={{ margin: "auto", width: Math.min(windowSize().width - 40, 960) }}
        >
          <View testID="image-preview" class="gap-2 rounded-2xl border border-border bg-background p-3 shadow-lg">
            <View class="flex-row items-center pl-2">
              <Text class="min-w-0 flex-1 truncate text-sm font-semibold text-foreground">{active()?.name}</Text>
              <IconButton icon="close" id="close-preview" label="关闭预览" onPress={() => preview.set("")} />
            </View>
            <Image
              src={active() ? attachmentSource(active()!) : ""}
              class="w-full rounded-xl"
              style={{ height: windowSize().height * 0.68, objectFit: "contain" }}
            />
          </View>
        </Dialog>
      </If>
    </View>
  )
}
