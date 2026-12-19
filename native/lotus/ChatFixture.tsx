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
      <Text>{c.info()?.title}</Text>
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
      <Transcript chat={c} />
    </View>
  )
}
mount(Fixture)
