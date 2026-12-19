import { Scroll, Text, View } from "nsh"
import { Input } from "nsh/base"
import type { Conversation } from "./conversation"
import { IconButton } from "./Icons"
import { Button } from "./ui"

export function SidePanel(props: { chat: Conversation; width: number }) {
  const c = props.chat
  const label = () => (c.panel() === "settings" ? "设置" : "会话详情")
  return (
    <View testID="right-panel" class="h-full border-l border-border bg-background" style={{ width: props.width }}>
      <View class="h-14 flex-row items-center justify-between border-b border-border px-4">
        <Text class="text-base font-semibold text-foreground">{label()}</Text>
        <IconButton id="close-panel" label="关闭侧栏" icon="close" onPress={() => c.panel.set(null)} />
      </View>
      <Scroll class="min-h-0 flex-1">
        <View class="gap-4 p-4">
          <If
            when={c.panel() === "settings"}
            else={
              <>
                <Text class="text-sm font-semibold text-foreground">{c.info()?.title || "新会话"}</Text>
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
              </>
            }
          >
            <Text class="text-sm font-semibold text-foreground">后端连接</Text>
            <Text class="text-xs text-muted-foreground">连接本机的 Bamboo 服务（localhost 或 127.0.0.1）</Text>
            <Input
              testID="backend-url"
              accessibilityLabel="Bamboo 服务地址"
              value={c.address()}
              placeholder="http://127.0.0.1:9562"
              onChange={(e) => c.address.set(e.value)}
              class="h-9 rounded-md border border-input px-2 text-sm text-foreground"
            />
            <View class="flex-row">
              <Button
                variant="primary"
                id="connect"
                label={c.connecting() ? "连接中…" : "连接"}
                disabled={c.busy() || c.connecting()}
                onPress={() => void c.connect(c.address())}
              />
            </View>
            <If when={Boolean(c.notice())}>
              <Text class="text-sm text-destructive">{c.notice()}</Text>
            </If>
            <If when={Boolean(c.base())}>
              <Text class="text-xs text-muted-foreground">{c.base()}</Text>
            </If>
            <View class="gap-3 border-t border-border pt-4">
              <Text class="text-sm font-semibold text-foreground">外观</Text>
              <View class="flex-row gap-2">
                <Each
                  of={
                    [
                      { id: "system", label: "系统" },
                      { id: "light", label: "浅色" },
                      { id: "dark", label: "深色" },
                    ] as const
                  }
                  key={(v) => v.id}
                >
                  {(v) => (
                    <Button
                      id={"appearance-" + v().id}
                      label={v().label}
                      variant={c.appearance() === v().id ? "primary" : "outline"}
                      onPress={() => c.theme(v().id)}
                    />
                  )}
                </Each>
              </View>
            </View>
          </If>
        </View>
      </Scroll>
    </View>
  )
}
