import { text as tr } from "./preferences"
import { Scroll, Text, View } from "nsh"
import type { Conversation } from "./conversation"
import { IconButton } from "./Icons"

export function SidePanel(props: { chat: Conversation; width: number }) {
  const c = props.chat
  return (
    <View testID="right-panel" class="h-full border-l border-border bg-background" style={{ width: props.width }}>
      <View class="h-14 flex-row items-center justify-between border-b border-border px-4">
        <Text class="text-base font-semibold text-foreground">会话详情</Text>
        <IconButton id="close-panel" label="关闭侧栏" icon="close" onPress={() => c.panel.set(null)} />
      </View>
      <Scroll class="min-h-0 flex-1">
        <View class="gap-4 p-4">
          <Text class="text-sm font-semibold text-foreground">{c.info()?.title || tr("new_session_c57c30bc")}</Text>
          <If when={Boolean(c.info())}>
            <Text class="text-xs text-muted-foreground">工作目录</Text>
            <Text class="text-sm text-foreground">{c.info()?.workspace || "默认工作目录"}</Text>
            <Text class="text-xs text-muted-foreground">模型</Text>
            <Text class="text-sm text-foreground">
              {[c.info()?.provider, c.info()?.model].filter(Boolean).join(" / ")}
            </Text>
          </If>
          <View class="flex-row items-center justify-between border-t border-border pt-3">
            <Text class="text-sm font-semibold text-foreground">会话待办</Text>
            <IconButton
              id="refresh-tasks"
              label="刷新待办"
              icon="refresh"
              disabled={!c.selected()}
              onPress={() => void c.refreshTasks()}
            />
          </View>
          <If when={!c.todo().length}>
            <Text class="text-sm text-muted-foreground">
              {c.todoError() || (c.taskLoading() ? "正在读取…" : "暂无待办")}
            </Text>
          </If>
          <Each of={c.todo()} key={(item) => item.id}>
            {(item) => (
              <View class="gap-1">
                <Text class="text-sm text-foreground">{item().description}</Text>
                <Text class="text-xs text-muted-foreground">{item().status}</Text>
              </View>
            )}
          </Each>
        </View>
      </Scroll>
    </View>
  )
}
