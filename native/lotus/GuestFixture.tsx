import { Text, View, mount, signal } from "nsh"
import { GuestDiscussion } from "./GuestDiscussion"
import { installTheme } from "../lotus-theme"
import { signIn } from "./Transport"
function Fixture() {
  const visible = signal(true),
    ready = signal(false)
  return (
    <View class="flex-1 bg-background">
      <If when={visible()} else={<Text>已离开</Text>}>
        <If when={!ready()}>
          <View
            role="button"
            testID="mock-owner"
            onPress={async () => {
              await signIn("https://service.test", { remote: true, method: "device", secret: "mock-owner-device" })
              ready.set(true)
            }}
          >
            <Text>模拟所有者</Text>
          </View>
        </If>
        <GuestDiscussion close={() => visible.set(false)} />
      </If>
    </View>
  )
}
installTheme()
mount(Fixture)
