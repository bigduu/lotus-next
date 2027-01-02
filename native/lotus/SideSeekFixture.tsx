import "./SnapshotSocketFixture"
import { mount, Scroll, Text, View } from "nsh"
import { installTheme } from "../lotus-theme"
import { Button } from "../lotus-kit"
import { createConversation } from "./conversation"
import { Transcript } from "./ChatView"
import { SideChat } from "./SideChat"
import { Composer } from "./Composer"

// Keep the side panel open while refreshing the main history during pagination.
function Fixture() {
  const c = createConversation()
  return (
    <View class="flex-1 flex-row">
      <View class="flex-1">
        <Button id="show-first" label="First" onPress={() =>
          c.searchJump.set({ session: c.selected(), message: c.rows()[0].id })} />
        <Button id="refresh-current" label="Refresh" onPress={c.refreshCurrent} />
        <Text>{c.searchJump() ? "Queued" : "Idle"}</Text>
        <Text>{c.notice() || c.info()?.title}</Text>
        <Transcript chat={c} />
        <Composer chat={c} />
      </View>
      <Scroll class="w-[360px]">
        <Each of={c.sideTarget() ? [c.sideTarget()] : []} key={target => target}>{() => <SideChat chat={c} />}</Each>
      </Scroll>
    </View>
  )
}
installTheme()
mount(Fixture)
