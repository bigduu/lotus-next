import { mount, Text, View, signal } from "nsh"
import { Discussions } from "./Discussions"
import { installTheme } from "../lotus-theme"
function Fixture() {
  const visible = signal(true),
    selected = signal("s1")
  const chat = {
    base: () => "http://127.0.0.1:19321",
    owner: () => true,
    localRecovery: () => true,
    selected,
    features: () => [
      "agent_discussions_v1",
      ...["management", "multi_mentions", "participation", "guests", "activity"].map(
        (v) => "agent_discussion_" + v + "_v1",
      ),
    ],
    connecting: () => false,
    busy: () => false,
    select: selected.set,
    panel: { set: () => visible.set(false) },
  }
  return (
    <View class="flex-1 bg-background">
      <If when={visible()} else={<Text>{"chat " + selected()}</Text>}>
        <Discussions chat={chat} />
      </If>
    </View>
  )
}
installTheme()
mount(Fixture)
