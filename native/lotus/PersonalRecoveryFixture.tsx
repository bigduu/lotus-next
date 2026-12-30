import "./SnapshotSocketFixture"
import { mount, signal, Storage, View } from "nsh"
import { Button } from "../lotus-kit"
import { installTheme } from "../lotus-theme"
import { Composer } from "./Composer"
import { createConversation } from "./conversation"
import { createPersonalAssistant, PersonalHome } from "./PersonalAssistant"

function PersonalRecoveryFixture() {
  const held = signal(false)
  let release: (() => void) | undefined
  const read = Storage.getItem
  Storage.getItem = async key => {
    if (key !== "lotus.composer.recovery.v1") return read(key)
    Storage.getItem = read
    const value = await read(key)
    await new Promise<void>(resolve => { release = resolve; held.set(true) })
    return value
  }
  const c = createConversation()
  const personal = createPersonalAssistant(c)
  return (
    <View class="flex-1">
      <Button id="release" label={held() ? "Holding recovery" : "Wait"} onPress={() => release?.()} />
      <PersonalHome state={personal} />
      <Composer chat={c} personal={personal} />
    </View>
  )
}
installTheme()
mount(PersonalRecoveryFixture)
