// Isolated test entry. The test supplies its own loopback routes and storage.
import { mount, Text, View } from "nsh"
import { createConversation } from "./conversation"
import { Transcript } from "./ChatView"

function Fixture() {
  const c = createConversation()
  return (
    <View class="flex-1">
      <Text>{c.base() || "正在连接"}</Text>
      <Text>{c.permission() ?? "只读"}</Text>
      <Text>{c.notice()}</Text>
      <View testID="look-up-history" onPress={() => c.searchJump.set({ session: c.selected(), message: "a17" })}>
        <Text>{c.info()?.title}</Text>
      </View>
      <View
        testID="submit"
        onPress={() => {
          c.draft.set("只提交一次")
          void c.send()
        }}
      >
        <Text>提交</Text>
      </View>
      <View testID="restore" onPress={() => void c.choosePermission("default")}>
        <Text>恢复默认</Text>
      </View>
      <View
        testID="reference-work"
        disabled={!c.owner() || c.retention.editingBlocked()}
        onPress={() => {
          c.referenceWork({ work_id: "work-1", id: "request-2", title: "核对工单" })
          c.draft.set("回复请求")
        }}
      >
        <Text>{c.workReference()?.title || "未引用工单"}</Text>
      </View>
      <View
        testID="leave-session"
        onPress={() => {
          c.select("")
          void c.refreshList()
        }}
      >
        <Text>{c.selected() ? "退出会话" : c.list()[0]?.title}</Text>
      </View>
      <View testID="return-session" onPress={() => c.select("one")}>
        <Text>返回会话</Text>
      </View>
      <View
        testID="begin-reload"
        onPress={() => {
          c.busy.set(true)
          c.reloadSession(c.selected())
        }}
      >
        <Text>标题更新中</Text>
      </View>
      <View testID="end-reload" onPress={() => c.busy.set(false)}>
        <Text>列表已更新</Text>
      </View>
      <View testID="pin-session" onPress={() => void c.pin(c.selected(), true)}>
        <Text>置顶会话</Text>
      </View>
      <View testID="change-model" onPress={() => c.chooseModel({ provider: "local", model: "beta" })}>
        <Text>更换模型</Text>
      </View>
      <View testID="reload-session" onPress={c.refreshCurrent}>
        <Text>{c.detachedDraft() ? "旧稿已隔离" : "刷新会话"}</Text>
      </View>
      <View testID="owner" onPress={() => c.owner.update((value) => !value)}>
        <Text>{c.owner() ? "有管理权限" : "无管理权限"}</Text>
      </View>
      <View
        testID="submit-work"
        onPress={() => {
          c.online.set(true)
          void c.send()
        }}
      >
        <Text>{c.busy() ? "进行中" : "发送工单回复"}</Text>
      </View>
      <Transcript chat={c} />
    </View>
  )
}
mount(Fixture)
